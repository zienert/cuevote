import Network
import SwiftUI

/// Whether the device has a network path. Drives the offline screen.
@MainActor
final class NetworkMonitor: ObservableObject {
    @Published private(set) var isConnected = true
    private let monitor = NWPathMonitor()

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let connected = path.status == .satisfied
            Task { @MainActor in self?.isConnected = connected }
        }
        monitor.start(queue: DispatchQueue(label: "com.cuevote.network"))
    }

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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            WebViewHost(webView: store.webView)
                .ignoresSafeArea()

            if store.isLoading && !store.isOffline {
                LoadingView()
                    .transition(.opacity)
            }

            if store.isOffline {
                OfflineView(pageStopped: store.pageStopped, retry: store.retry)
                    .transition(.opacity)
            }

            if store.showsScanButton && !store.isOffline && !store.isLoading {
                ScanButton { store.isScanning = true }
                    .padding(.trailing, 20)
                    .padding(.bottom, 24)
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.9).combined(with: .opacity))
            }
        }
        .animation(Motion.easeOut(0.2), value: store.isLoading)
        .animation(Motion.easeOut(0.2), value: store.isOffline)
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
        }
        .task { store.start() }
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

/// No network, or the page stopped twice in a row: what happened, and Try
/// again.
private struct OfflineView: View {
    let pageStopped: Bool
    let retry: () -> Void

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
            Image(systemName: pageStopped ? "exclamationmark.triangle" : "wifi.slash")
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(.secondary)
                .padding(.bottom, 4)
                .accessibilityHidden(true)
            Text(pageStopped ? "The page stopped" : "You're offline")
                .font(.title3.weight(.semibold))
            Text(pageStopped
                 ? "CueVote couldn't keep the page open. Try again to load it."
                 : "CueVote picks up where you left off once the connection is back.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)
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
