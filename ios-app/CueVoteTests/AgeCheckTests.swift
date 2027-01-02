import Foundation
import Testing
import UIKit
@testable import CueVote

@Suite("Age check")
@MainActor
struct AgeCheckTests {
    /// Answers as told and counts the questions.
    private final class Source: AgeSource {
        var required: Bool?
        var answer: AgeAnswer?
        /// Before it says whether a law asks.
        var delay: Duration?
        /// Before the answer of the person.
        var thinking: Duration?
        /// What happens while it is asked.
        var meanwhile: (() -> Void)?
        weak var check: AgeCheck?
        private(set) var asked = 0
        /// Whether the person was still waiting when the system was asked.
        private(set) var waited: Bool?

        init(required: Bool? = true, _ answer: AgeAnswer?) {
            self.required = required
            self.answer = answer
        }

        func mustAsk() async -> Bool? {
            waited = check?.status == .checking
            if let delay { try? await Task.sleep(for: delay) }
            return required
        }

        func ask(minimum: Int, over screen: UIViewController) async -> AgeAnswer? {
            #expect(minimum == 16)
            asked += 1
            let answer = answer
            meanwhile?()
            if let thinking { try? await Task.sleep(for: thinking) }
            return answer
        }
    }

    /// A screen with the system's question over it.
    private final class CoveredScreen: UIViewController {
        private let question = UIViewController()
        override var presentedViewController: UIViewController? { question }
    }

    private let file: AgeOutcomeFile
    private let screen = UIViewController()

    init() {
        file = AgeOutcomeFile(url: .temporaryDirectory.appending(path: "AgeCheckTests-\(UUID().uuidString)"))
    }

    /// The app as it starts: a new check over what the last one kept.
    private func newCheck(_ source: Source, law: Duration = .seconds(3), question: Duration = .seconds(10)) -> AgeCheck {
        let age = AgeCheck(source: source, file: file, limits: .init(law: law, question: question))
        source.check = age
        #expect(age.status == .checking)
        return age
    }

    private func start(_ source: Source, law: Duration = .seconds(3), question: Duration = .seconds(10)) async -> AgeCheck.Status {
        let age = newCheck(source, law: law, question: question)
        await age.run(over: { screen }, isOnline: { true })
        return age.status
    }

    /// Apple gives the upper end as the last age in the range or as the next
    /// age gate: both count.
    @Test("A range from 16 on is old enough, one that ends at 16 or below is too young", arguments: [
        (16, nil, .oldEnough), (16, 17, .oldEnough), (16, 18, .oldEnough), (18, nil, .oldEnough),
        (nil, 12, .tooYoung), (13, 15, .tooYoung), (nil, 16, .tooYoung), (13, 16, .tooYoung),
    ] as [(Int?, Int?, AgeAnswer)])
    func range(lower: Int?, upper: Int?, answer: AgeAnswer) {
        #expect(AgeAnswer(lower: lower, upper: upper, minimum: 16) == answer)
    }

    @Test("A range across 16, or without an end, tells nothing", arguments: [
        (13, 18), (nil, 18), (13, nil), (nil, nil),
    ] as [(Int?, Int?)])
    func openRange(lower: Int?, upper: Int?) {
        #expect(AgeAnswer(lower: lower, upper: upper, minimum: 16) == .unknown)
    }

    @Test("Where no law asks, nobody is asked, and only the first start waits for the system")
    func notRequired() async {
        let source = Source(required: false, .tooYoung)
        #expect(await start(source) == .allowed)
        #expect(source.waited == true)
        #expect(await start(source) == .allowed)
        #expect(source.waited == false)
        #expect(source.asked == 0)
    }

    @Test("A law that comes to apply later counts from the next start on, however long the system takes to say so")
    func newLaw() async {
        let source = Source(required: false, .tooYoung)
        #expect(await start(source) == .allowed)
        source.required = true
        source.delay = .milliseconds(200)
        #expect(await start(source, law: .milliseconds(20)) == .allowed)
        #expect(source.asked == 0)
        source.delay = nil
        #expect(await start(source) == .tooYoung)
    }

    @Test("Who is old enough comes in and is not asked again")
    func oldEnough() async {
        let source = Source(.oldEnough)
        #expect(await start(source) == .allowed)
        #expect(await start(source) == .allowed)
        #expect(source.asked == 1)
    }

    @Test("Without a clear answer the person's own word counts, and the next start asks again", arguments: [.unknown, nil] as [AgeAnswer?])
    func unknown(answer: AgeAnswer?) async {
        let source = Source(answer)
        #expect(await start(source) == .allowed)
        #expect(await start(source) == .allowed)
        #expect(source.asked == 2)
        source.answer = .tooYoung
        #expect(await start(source) == .tooYoung)
    }

    @Test("A young person stays out, without a connection and in any country, until the system says otherwise")
    func tooYoung() async {
        let source = Source(.tooYoung)
        #expect(await start(source) == .tooYoung)

        source.required = false
        for answer in [.unknown, nil] as [AgeAnswer?] {
            source.answer = answer
            let age = newCheck(source)
            await age.run(over: { screen }, isOnline: { false })
            #expect(age.status == .tooYoung)
        }

        source.answer = .oldEnough
        #expect(await start(source) == .allowed)
        #expect(await start(source) == .allowed)
        #expect(source.asked == 4)
    }

    @Test("The same check lets them in once their range has changed")
    func newRange() async {
        let source = Source(.tooYoung)
        let age = newCheck(source)
        await age.run(over: { screen }, isOnline: { true })
        #expect(age.status == .tooYoung)
        source.answer = .oldEnough
        await age.run(over: { screen }, isOnline: { true })
        #expect(age.status == .allowed)
    }

    @Test("Without a screen for the question, the next start asks")
    func noScreen() async {
        let source = Source(.tooYoung)
        let age = newCheck(source)
        await age.run(over: { nil }, isOnline: { true })
        #expect(age.status == .allowed)
        #expect(source.asked == 0)
        #expect(await start(source) == .tooYoung)
    }

    // MARK: A system that cannot tell

    /// No word is not a no: kept as one, it would let the next start in too.
    @Test("No word on whether a law asks is not kept as a no", arguments: [true, false])
    func noWord(hangs: Bool) async {
        let source = Source(required: hangs ? true : nil, .tooYoung)
        if hangs { source.delay = .seconds(60) }
        #expect(await start(source, law: .milliseconds(50)) == .allowed)
        #expect(source.asked == 0)
        source.required = true
        source.delay = nil
        #expect(await start(source) == .tooYoung)
    }

    @Test("Without a network the check waits for the connection", arguments: [nil, true] as [Bool?])
    func offline(required: Bool?) async {
        let source = Source(required: required, nil)
        let age = newCheck(source)
        await age.run(over: { screen }, isOnline: { false })
        #expect(age.status == .offline)
        #expect(file.outcome == nil)
        await age.run(over: { screen }, isOnline: { false })
        #expect(age.status == .offline, "Try again, still without a network")

        source.required = true
        source.answer = .tooYoung
        await age.run(over: { screen }, isOnline: { true })
        #expect(age.status == .tooYoung)
    }

    @Test("What the system knows without a network counts")
    func offlineAnswer() async {
        for (required, answer, status) in [(false, nil, .allowed), (true, .tooYoung, .tooYoung)] as [(Bool, AgeAnswer?, AgeCheck.Status)] {
            file.outcome = nil
            let age = newCheck(Source(required: required, answer))
            await age.run(over: { screen }, isOnline: { false })
            #expect(age.status == status)
        }
    }

    @Test("A network that comes back during the question, or goes, does not let anybody in")
    func networkChanges() async {
        for comesBack in [true, false] {
            file.outcome = nil
            var isOnline = !comesBack
            let source = Source(nil)
            source.meanwhile = {
                isOnline = comesBack
                source.answer = .tooYoung
            }
            let age = newCheck(source)
            await age.run(over: { screen }, isOnline: { isOnline })
            #expect(age.status == (comesBack ? .tooYoung : .offline))
            #expect(source.asked == (comesBack ? 2 : 1))
        }
    }

    @Test("A question that never shows keeps nobody waiting, and a late answer counts from the next start on")
    func hangingQuestion() async throws {
        let source = Source(.tooYoung)
        source.thinking = .milliseconds(300)
        #expect(await start(source, question: .milliseconds(50)) == .allowed)
        #expect(file.outcome == nil)
        try await Task.sleep(for: .milliseconds(600))
        #expect(file.outcome == .tooYoung)
        source.answer = nil
        #expect(await start(source, question: .milliseconds(50)) == .tooYoung)
    }

    @Test("People may take their time over the question")
    func openQuestion() async {
        let source = Source(.tooYoung)
        source.thinking = .milliseconds(400)
        let age = newCheck(source, question: .milliseconds(50))
        let covered = CoveredScreen()
        await age.run(over: { covered }, isOnline: { true })
        #expect(age.status == .tooYoung)
    }

    @Test("The outcome stays out of backups")
    func backup() throws {
        for outcome in [.notRequired, .passed, .tooYoung] as [AgeOutcomeFile.Outcome] {
            file.outcome = outcome
            #expect(AgeOutcomeFile(url: file.url).outcome == outcome)
            // A new URL: an old one remembers the values it has read.
            #expect(try URL(filePath: file.url.path()).resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        }
        file.outcome = nil
        #expect(!FileManager.default.fileExists(atPath: file.url.path()))
        #expect(AgeOutcomeFile().url.path().contains("Application%20Support") || AgeOutcomeFile().url.path().contains("Application Support"))
    }

    /// The network coming back is what loads a page that did not come.
    @Test("Before the start, neither a link nor the network loads the page")
    func nothingLoads() throws {
        let store = WebViewStore()
        store.open(try #require(URL(string: "https://cuevote.com/late-night")))
        store.networkChanged(connected: false)
        #expect(store.problem == nil)
        store.networkChanged(connected: true)
        #expect(store.webView.url == nil)
        #expect(!store.webView.isLoading)
    }
}
