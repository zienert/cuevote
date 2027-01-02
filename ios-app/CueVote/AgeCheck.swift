import DeclaredAgeRange
import UIKit

/// What the system says about a person's age, held against the minimum age.
enum AgeAnswer: Equatable, Sendable {
    case oldEnough, tooYoung
    /// They keep it to themselves, or the range lies across the minimum age.
    case unknown

    /// `upper` is the last age in the range or the next age gate; Apple's
    /// documents say both. A law can set steps of its own, so a range may lie
    /// across the minimum age (13 to 17) and tell nothing.
    init(lower: Int?, upper: Int?, minimum: Int) {
        if let lower, lower >= minimum {
            self = .oldEnough
        } else if let upper, upper <= minimum {
            self = .tooYoung
        } else {
            self = .unknown
        }
    }
}

/// Where the age comes from: the system, or a stand-in under test. Both say
/// nil when the system cannot tell, without a network for example.
@MainActor
protocol AgeSource {
    /// Whether a law makes the app ask this person.
    func mustAsk() async -> Bool?
    func ask(minimum: Int, over screen: UIViewController) async -> AgeAnswer?
}

/// Apple's Declared Age Range. The system knows where a law asks for the age
/// (Texas, California, Brazil), so the app keeps no list of places. It also
/// remembers what a person answered and does not ask them at every start.
struct SystemAgeSource: AgeSource {
    func mustAsk() async -> Bool? { await Self.isRequired() }

    /// Away from the main actor, because the service is not `Sendable`.
    @concurrent private nonisolated static func isRequired() async -> Bool? {
        guard #available(iOS 26.2, *) else { return false }
        if #available(iOS 26.4, *),
           let required = try? await AgeRangeService.shared.requiredRegulatoryFeatures,
           required.contains(.declaredAgeRangeRequired) { return true }
        return try? await AgeRangeService.shared.isEligibleForAgeFeatures
    }

    func ask(minimum: Int, over screen: UIViewController) async -> AgeAnswer? {
        guard #available(iOS 26.0, *),
              let response = try? await AgeRangeService.shared.requestAgeRange(ageGates: minimum, in: screen)
        else { return nil }
        guard case let .sharing(range) = response else { return .unknown }
        return AgeAnswer(lower: range.lowerBound, upper: range.upperBound, minimum: minimum)
    }
}

/// Keeps people under 16 out where the system can tell. The Terms let people
/// in from 16 on, and without a clear answer their word counts, as on the
/// website.
///
/// The age range never leaves the device: neither the page nor the server
/// gets it. The app keeps the outcome alone. Thanks to it, later starts do not
/// wait for the system, and a young person stays out without a connection.
@MainActor
final class AgeCheck: ObservableObject {
    static let minimumAge = 16

    enum Status {
        case checking, allowed, tooYoung
        /// The system could not tell and there is no network. The page would
        /// not come either, so the check waits for the connection.
        case offline
    }

    /// How long the system gets before the app goes on without it: a service
    /// that hangs must not keep people out.
    struct Limits {
        /// To say whether a law asks.
        var law: Duration = .seconds(3)
        /// To show its question, or to answer without one.
        var question: Duration = .seconds(10)
    }

    @Published private(set) var status = Status.checking
    private let source: any AgeSource
    private let file: AgeOutcomeFile
    private let limits: Limits
    private var isRunning = false

    init(source: any AgeSource, file: AgeOutcomeFile, limits: Limits = Limits()) {
        self.source = source
        self.file = file
        self.limits = limits
    }

    /// Settles whether the person may come in. `screen` is what the system's
    /// question goes over; only a place with such a law needs it.
    func run(
        over screen: @MainActor () async -> UIViewController?,
        isOnline: @MainActor () async -> Bool
    ) async {
        guard !isRunning else { return }
        isRunning = true
        defer { isRunning = false }

        switch file.outcome {
        case .passed:
            status = .allowed
            return
        case .notRequired:
            // They come in at once. A law that has come to apply to them
            // since counts from the next start on.
            status = .allowed
            if await source.mustAsk() == true { file.outcome = nil }
            return
        case .tooYoung:
            status = .tooYoung
            await settle(over: screen)
            return
        case nil:
            status = .checking
        }

        while true {
            let wasOnline = await isOnline()
            if await settle(over: screen) { return }
            guard await isOnline() else {
                status = .offline
                return
            }
            // Nothing is kept, so the next start asks again.
            if wasOnline {
                status = .allowed
                return
            }
            // The connection came back in the meantime: once more.
        }
    }

    /// Asks the system. False when it could not tell.
    @discardableResult
    private func settle(over screen: @MainActor () async -> UIViewController?) async -> Bool {
        if file.outcome == nil {
            switch await mustAsk() {
            case true?: break
            case false?:
                file.outcome = .notRequired
                status = .allowed
                return true
            case nil: return false
            }
        }
        guard let screen = await screen(), let answer = await ask(over: screen) else { return false }
        switch answer {
        case .oldEnough: status = .allowed
        case .tooYoung: status = .tooYoung
        case .unknown: if file.outcome == nil { status = .allowed }
        }
        return true
    }

    private func mustAsk() async -> Bool? {
        let source = source
        return await answer(within: limits.law) { await source.mustAsk() }
    }

    /// An answer that comes after the limit is kept as well: it counts from
    /// the next start on.
    private func ask(over screen: UIViewController) async -> AgeAnswer? {
        let source = source
        let file = file
        return await answer(within: limits.question, isPaused: { Self.isCovered(screen) }) {
            let answer = await source.ask(minimum: Self.minimumAge, over: screen)
            switch answer {
            case .oldEnough: file.outcome = .passed
            case .tooYoung: file.outcome = .tooYoung
            case .unknown, nil: break
            }
            return answer
        }
    }

    /// Whether something of the system lies over the app: its question, for
    /// which people may take their time, or Control Center.
    private static func isCovered(_ screen: UIViewController) -> Bool {
        if screen.presentedViewController != nil { return true }
        guard let scene = screen.viewIfLoaded?.window?.windowScene else { return false }
        return scene.activationState != .foregroundActive
    }

    /// The system's answer, or nil once the limit is over. A task group would
    /// wait for a service that hangs all the same.
    private func answer<Answer: Sendable>(
        within limit: Duration,
        isPaused: @escaping @MainActor () -> Bool = { false },
        to question: @escaping @MainActor () async -> Answer?
    ) async -> Answer? {
        let (answers, first) = AsyncStream.makeStream(of: Answer?.self)
        Task { first.yield(await question()) }
        let timer = Task {
            let step = min(limit, .milliseconds(100))
            var left = limit
            while left > .zero {
                try await Task.sleep(for: step)
                if !isPaused() { left -= step }
            }
            first.yield(nil)
        }
        defer { timer.cancel() }
        for await answer in answers { return answer }
        return nil
    }
}

/// The outcome of the check, in a file that stays out of backups: a phone set
/// up from somebody else's backup asks anew.
struct AgeOutcomeFile: Sendable {
    enum Outcome: String, Sendable { case notRequired, passed, tooYoung }

    var url = URL.applicationSupportDirectory.appending(path: "ageCheck")

    var outcome: Outcome? {
        get { (try? String(contentsOf: url, encoding: .utf8)).flatMap(Outcome.init) }
        nonmutating set {
            guard let newValue else {
                try? FileManager.default.removeItem(at: url)
                return
            }
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? Data(newValue.rawValue.utf8).write(to: url, options: .atomic)
            var file = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? file.setResourceValues(values)
        }
    }
}

extension AgeCheck {
    /// The check of the running app.
    static func forApp() -> AgeCheck {
        #if DEBUG
        if let raw = ProcessInfo.processInfo.environment["CUEVOTE_DEBUG_AGE"] {
            let file = AgeOutcomeFile(url: .temporaryDirectory.appending(path: "debugAge"))
            file.outcome = nil
            return AgeCheck(source: DebugAgeSource(answer: raw), file: file)
        }
        #endif
        return AgeCheck(source: SystemAgeSource(), file: AgeOutcomeFile())
    }
}

#if DEBUG
/// For trying it out and for the UI tests, as no law asks on a simulator:
/// CUEVOTE_DEBUG_AGE=under16, over16 or unknown gives that answer, `system`
/// asks the system's own question.
private struct DebugAgeSource: AgeSource {
    let answer: String

    func mustAsk() async -> Bool? { true }

    func ask(minimum: Int, over screen: UIViewController) async -> AgeAnswer? {
        if NetworkMonitor.isDebugOffline { return nil }
        switch answer {
        case "under16": return .tooYoung
        case "over16": return .oldEnough
        case "system": return await SystemAgeSource().ask(minimum: minimum, over: screen)
        default: return .unknown
        }
    }
}
#endif
