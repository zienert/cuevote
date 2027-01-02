import Foundation
import WebKit

/// Where the app's pages come from.
enum AppConfig {
    static let productionURL: URL = {
        guard let url = URL(string: "https://cuevote.com") else { preconditionFailure("Invalid production URL") }
        return url
    }()

    /// The page the app opens. Debug builds can point it at a local server
    /// with the environment variable CUEVOTE_BASE_URL (for example
    /// http://localhost:5173); release builds have no way to change it.
    static let baseURL: URL = debugOverride ?? productionURL

    static let debugOverride: URL? = {
        #if DEBUG
        guard let raw = ProcessInfo.processInfo.environment["CUEVOTE_BASE_URL"],
              let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              url.host != nil else { return nil }
        return url
        #else
        return nil
        #endif
    }()

    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"

    /// Unit tests run inside the app; it must not open the site then.
    static let isRunningTests: Bool = {
        #if DEBUG
        return ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        #else
        return false
        #endif
    }()
}

/// One web origin: scheme, host and port. A nil port is the scheme's default.
struct WebOrigin: Equatable, Sendable {
    let scheme: String
    let host: String
    let port: Int?

    init(scheme: String, host: String, port: Int? = nil) {
        self.scheme = scheme.lowercased()
        self.host = host.lowercased()
        self.port = WebOrigin.explicitPort(port, scheme: self.scheme)
    }

    init?(url: URL) {
        guard let scheme = url.scheme, let host = url.host, !host.isEmpty else { return nil }
        self.init(scheme: scheme, host: host, port: url.port)
    }

    /// 0 (how WebKit says "default") and the scheme's own port both mean none.
    private static func explicitPort(_ port: Int?, scheme: String) -> Int? {
        guard let port, port != 0 else { return nil }
        if scheme == "https" && port == 443 { return nil }
        if scheme == "http" && port == 80 { return nil }
        return port
    }
}

/// The origins this app trusts.
///
/// Two jobs hang off this list: only these load in the main web view, and
/// only these may talk to the native bridge. The bridge starts sign-ins and
/// hands back tokens that become a CueVote login, so a page that reached it
/// could take over an account.
enum TrustedOrigin {
    static let production: [WebOrigin] = [
        WebOrigin(scheme: "https", host: "cuevote.com"),
        WebOrigin(scheme: "https", host: "www.cuevote.com"),
    ]

    /// Production, plus the local server of a debug build.
    static let all: [WebOrigin] = production + (AppConfig.debugOverride.flatMap(WebOrigin.init(url:)).map { [$0] } ?? [])

    static func isTrusted(_ origin: WebOrigin) -> Bool {
        all.contains(origin)
    }

    static func isTrusted(_ url: URL?) -> Bool {
        guard let url, let origin = WebOrigin(url: url) else { return false }
        return isTrusted(origin)
    }

    /// Whether a frame may use the bridge: the main frame, showing a trusted
    /// origin. `securityOrigin` is the frame's own origin and cannot be set
    /// from JavaScript; the main frame's URL would let the YouTube player's
    /// iframe speak with CueVote's authority.
    static func isTrustedSender(isMainFrame: Bool, scheme: String, host: String, port: Int) -> Bool {
        isMainFrame && isTrusted(WebOrigin(scheme: scheme, host: host, port: port))
    }

    @MainActor
    static func isTrustedSender(_ frame: WKFrameInfo?) -> Bool {
        guard let frame else { return false }
        let origin = frame.securityOrigin
        return isTrustedSender(isMainFrame: frame.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port)
    }
}

/// What happens to a navigation the page starts.
enum NavigationDecision: Equatable, Sendable {
    /// Load it in the app's web view.
    case allow
    /// Show it in Safari, over the app.
    case openInBrowser
    /// Hand it to the system: YouTube, mail, phone, another app's redirect
    /// address.
    case openInSystem
    /// Drop it.
    case block
}

enum LinkPolicy {
    /// Schemes that never leave the app: they would run code or show data in
    /// whatever opens them.
    static let blockedSchemes: Set<String> = ["about", "data", "blob", "file", "javascript"]

    /// A navigation of the main web view. Only CueVote stays in the app;
    /// a page of ours may send people elsewhere, a foreign frame may not.
    static func mainFrame(_ url: URL, fromTrustedFrame: Bool) -> NavigationDecision {
        if TrustedOrigin.isTrusted(url) { return .allow }
        guard fromTrustedFrame else { return .block }
        return outside(url, fromTrustedFrame: true)
    }

    /// A new window (target="_blank", window.open). WebKit opens one only
    /// after a tap, so web links may open from any frame, the YouTube
    /// player's own links included; other schemes only from ours.
    static func newWindow(_ url: URL, fromTrustedFrame: Bool) -> NavigationDecision {
        outside(url, fromTrustedFrame: fromTrustedFrame)
    }

    private static func outside(_ url: URL, fromTrustedFrame: Bool) -> NavigationDecision {
        guard let scheme = url.scheme?.lowercased() else { return .block }
        if scheme == "https" || scheme == "http" {
            guard url.host != nil else { return .block }
            // YouTube wants its links to open in its app or in the device's
            // own browser, not in a window of this app: those next to a song,
            // and whatever its player opens (the one foreign frame here).
            return !fromTrustedFrame || YouTubePage.matches(url) ? .openInSystem : .openInBrowser
        }
        if blockedSchemes.contains(scheme) || !fromTrustedFrame { return .block }
        return .openInSystem
    }
}

/// YouTube's own pages. Its app takes them where it is installed, the
/// device's browser everywhere else.
enum YouTubePage {
    static func matches(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        return host == "youtu.be" || host == "youtube.com" || host.hasSuffix(".youtube.com")
    }
}

/// Apple Music's sign-in pages, which MusicKit opens as a popup.
enum AppleMusicSignIn {
    static func isSignInPage(_ url: URL?) -> Bool {
        guard let url, url.scheme?.lowercased() == "https" else { return false }
        return url.host?.lowercased() == "authorize.music.apple.com"
    }

    /// The pages the sign-in moves through: Apple ID, two-factor, password reset.
    static func isApplePage(_ url: URL?) -> Bool {
        guard let url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return false }
        return host == "apple.com" || host.hasSuffix(".apple.com")
    }
}

/// QR codes are input anyone can print and stick on a table. A scan is
/// accepted only as a plain CueVote address, and the URL is built again from
/// the checked parts instead of loading the raw text.
enum QRLink {
    static func url(from text: String) -> URL? {
        let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix = "https://"
        guard raw.lowercased().hasPrefix(prefix) else { return nil }
        let rest = raw.dropFirst(prefix.count)
        let hostEnd = rest.firstIndex(of: "/") ?? rest.endIndex
        let host = rest[..<hostEnd].lowercased()
        let tail = rest[hostEnd...]
        guard host == "cuevote.com" || host == "www.cuevote.com" else { return nil }
        guard !tail.contains(where: { $0.isWhitespace || $0 == "\\" || $0 == "@" }) else { return nil }
        guard let url = URL(string: "https://\(host)\(tail)"),
              url.host?.lowercased() == host,
              url.port == nil, url.user == nil, url.password == nil else { return nil }
        return url
    }
}

/// Links the system opens the app with (universal links): a channel's page
/// on cuevote.com.
enum UniversalLink {
    static func page(for url: URL) -> URL? {
        guard url.scheme?.lowercased() == "https",
              let origin = WebOrigin(url: url), TrustedOrigin.production.contains(origin) else { return nil }
        let parts = url.path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 2, parts[0] == "room", !parts[1].isEmpty else { return nil }
        return url
    }
}
