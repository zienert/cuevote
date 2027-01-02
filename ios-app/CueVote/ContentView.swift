import Network
import SwiftUI

/// Whether the device has a network path. Drives the offline screen.
@MainActor
final class NetworkMonitor: ObservableObject {
    @Published private(set) var isConnected = true
    private let monitor = NWPathMonitor()
    /// What the system said last; nil right after the launch.
    private var status: NWPath.Status?

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let status = path.status
            Task { @MainActor in self?.heard(status) }
        }
        monitor.start(queue: DispatchQueue(label: "com.cuevote.network"))
        #if DEBUG
        endDebugOfflineOnReturn()
        #endif
    }

    /// Whether anything can be reached, also over a VPN that connects only
    /// when it is needed. The system's first word comes moments after the
    /// launch.
    func isOnline() async -> Bool {
        for _ in 0..<20 where status == nil { try? await Task.sleep(for: .milliseconds(50)) }
        return status != .unsatisfied
    }

    private func heard(_ said: NWPath.Status) {
        #if DEBUG
        let said = Self.isDebugOffline ? .unsatisfied : said
        #endif
        status = said
        isConnected = said == .satisfied
    }

    #if DEBUG
    /// UI tests only (CUEVOTE_DEBUG_OFFLINE=1): no network until the person
    /// comes back to the app, as after a visit to Settings.
    private(set) static var isDebugOffline = ProcessInfo.processInfo.environment["CUEVOTE_DEBUG_OFFLINE"] != nil
    private static var hasLeft = false

    private func endDebugOfflineOnReturn() {
        guard Self.isDebugOffline else { return }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Self.hasLeft = true }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                // The launch counts as coming to the foreground, too.
                guard Self.hasLeft else { return }
                Self.isDebugOffline = false
                self?.heard(.satisfied)
            }
        }
    }
    #endif

    deinit {
        monitor.cancel()
    }
}

/// The web client's motion tokens (index.css), so the shell moves like the page.
enum Motion {
    /// `--ease-out`: what enters or answers a press.
    static func easeOut(_ duration: Double) -> Animation {
        .timingCurve(0.23, 1, 0.32, 1, duration: duration)
    }
}

struct ContentView: View {
    @StateObject private var store = WebViewStore()
    @StateObject private var network = NetworkMonitor()
    @StateObject private var age = AgeCheck.forApp()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            WebViewHost(webView: store.webView)
                .ignoresSafeArea()

            if isLoading {
                LoadingView()
                    .transition(.opacity)
            }

            if let problem = store.problem {
                ProblemView(problem: problem, retry: store.retry)
                    .transition(.opacity)
            }

            if store.showsScanButton && store.problem == nil && !store.isLoading {
                ScanButton { store.isScanning = true }
                    .padding(.trailing, 20)
                    .padding(.bottom, 24)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.9).combined(with: .opacity))
            }

            if age.status == .offline {
                ProblemView(problem: .offline) { Task { await checkAge() } }
                    .transition(.opacity)
            }

            if age.status == .tooYoung {
                TooYoungView()
                    .transition(.opacity)
            }
        }
        .animation(Motion.easeOut(0.2), value: age.status)
        .animation(Motion.easeOut(0.2), value: store.isLoading)
        .animation(Motion.easeOut(0.2), value: store.problem)
        .animation(Motion.easeOut(0.2), value: store.showsScanButton)
        .sheet(isPresented: $store.isScanning) {
            QRScannerSheet(onLink: store.handleScanned)
        }
        .onOpenURL { url in
            if let page = UniversalLink.page(for: url) { store.open(page) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            store.appBecameActive()
        }
        .onReceive(network.$isConnected.removeDuplicates().dropFirst()) { connected in
            store.networkChanged(connected: connected)
            if connected, age.status == .offline { Task { await checkAge() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
            // An age put right in Settings, or the day on which Apple works
            // the range out anew (README, "Age check").
            if age.status == .tooYoung { Task { await checkAge() } }
        }
        .onReceive(age.$status) { status in
            // The page loads only once the person may come in.
            if status == .allowed { store.start() }
        }
        .task { await checkAge() }
    }

    private func checkAge() async {
        await age.run(over: Presenter.ready, isOnline: network.isOnline)
    }

    private var isLoading: Bool {
        switch age.status {
        case .checking: true
        case .allowed: store.isLoading && store.problem == nil
        case .tooYoung, .offline: false
        }
    }
}

/// While the first page loads: the launch color, and a spinner.
private struct LoadingView: View {
    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            ProgressView()
                .controlSize(.large)
                .tint(.secondary)
                .accessibilityLabel(Text("Loading"))
        }
    }
}

/// No page to show: what happened, and Try again.
private struct ProblemView: View {
    let problem: PageProblem
    let retry: () -> Void

    var body: some View {
        MessageView(
            symbol: problem == .offline ? "wifi.slash" : "exclamationmark.triangle",
            title: title,
            text: explanation,
            retry: retry
        )
    }

    private var title: LocalizedStringKey {
        switch problem {
        case .offline: "You're offline"
        case .stopped: "The page stopped"
        case .serverDown: "CueVote can't be reached"
        }
    }

    private var explanation: LocalizedStringKey {
        switch problem {
        case .offline: "CueVote picks up where you left off once the connection is back."
        case .stopped: "CueVote couldn't keep the page open. Try again to load it."
        case .serverDown: "The server has a problem right now. Try again in a moment."
        }
    }
}

/// The system says the person is under 16. The screen says no more than
/// that: California's law forbids asking them to change their age.
private struct TooYoungView: View {
    var body: some View {
        MessageView(
            title: "CueVote is for people aged 16 and over",
            text: "Your Apple Account says you are under 16, so you can't use CueVote yet."
        )
    }
}

/// A message instead of the page.
private struct MessageView: View {
    var symbol: String?
    let title: LocalizedStringKey
    let text: LocalizedStringKey
    var retry: (() -> Void)?

    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            // At the largest text sizes in landscape the message does not
            // fit; it scrolls then instead of being cut short.
            ViewThatFits(in: .vertical) {
                message
                ScrollView { message }
            }
        }
    }

    private var message: some View {
        VStack(spacing: 12) {
            if let symbol {
                Image(systemName: symbol)
                    .font(.system(size: 34, weight: .regular))
                    .foregroundStyle(.secondary)
                    .padding(.bottom, 4)
                    .accessibilityHidden(true)
            }
            Text(title)
                .font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)
            if let retry {
                Button(action: retry) {
                    Text("Try again")
                        .font(.body.weight(.semibold))
                        .frame(minWidth: 160, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 249 / 255, green: 115 / 255, blue: 22 / 255))
                .foregroundStyle(Color(red: 26 / 255, green: 13 / 255, blue: 3 / 255))
                .padding(.top, 12)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}

/// Opens the QR scanner. Shown in the lobby only, when the page asks.
private struct ScanButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "qrcode.viewfinder")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Color(red: 26 / 255, green: 13 / 255, blue: 3 / 255))
                .frame(width: 56, height: 56)
                .background(Circle().fill(Color(red: 249 / 255, green: 115 / 255, blue: 22 / 255)))
                .shadow(color: .black.opacity(0.35), radius: 10, y: 4)
        }
        .buttonStyle(PressScale())
        .accessibilityLabel(Text("Scan QR code"))
    }
}

/// A press that answers at once and lets go as quickly; with Reduce Motion
/// the button dims instead of shrinking.
private struct PressScale: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.95 : 1)
            .opacity(configuration.isPressed && reduceMotion ? 0.7 : 1)
            .animation(Motion.easeOut(0.12), value: configuration.isPressed)
    }
}
