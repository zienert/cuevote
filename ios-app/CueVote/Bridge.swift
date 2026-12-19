import CryptoKit
import Foundation
import Security
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// A request from the page over `window.webkit.messageHandlers.cuevote`.
///
/// The page sends `{ type, ... }` with postMessage and gets the answer as the
/// promise's value. Old app builds lack this handler; the page then falls back
/// to `nativeGoogleLogin` and `toggleQRButton` (see nativeBridge.js).
enum BridgeRequest: Equatable, Sendable {
    /// `nonce` is the server's one-time value (GET_LOGIN_NONCE). Google puts
    /// it into the ID token, and the server takes the token only with a nonce
    /// it issued and nobody has used yet.
    case googleSignIn(nonce: String)
    case appleSignIn
    case qrButton(show: Bool)
    case share(url: URL, title: String?, anchor: CGRect?)
    case haptic
    case keepAwake(Bool)

    /// What the app answers to, for the page to read before it asks.
    static let features = ["googleIdToken", "appleSignIn", "qrButton", "share", "haptic", "keepAwake"]

    /// Requests that put a sheet over the page need a tap first, as a
    /// browser asks for one before it opens a popup.
    var needsUserActivation: Bool {
        switch self {
        case .googleSignIn, .appleSignIn, .share: return true
        case .qrButton, .haptic, .keepAwake: return false
        }
    }

    /// Why the app does not carry out a message.
    enum Refusal: Error, Equatable {
        /// Not a request this app knows, or not in the form it takes.
        case unknown
        /// A Google sign-in without a nonce from the server, or with one the
        /// server would not have issued. Google's sign-in does not open: the
        /// server refuses an ID token from the app without its nonce.
        case nonceRequired
    }

    init(body: Any) throws(Refusal) {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { throw .unknown }
        switch type {
        case "googleSignIn":
            guard let nonce = (message["nonce"] as? String).flatMap(BridgeRequest.serverNonce) else { throw .nonceRequired }
            self = .googleSignIn(nonce: nonce)
        case "appleSignIn":
            self = .appleSignIn
        case "qrButton":
            self = .qrButton(show: (message["show"] as? Bool) ?? false)
        case "share":
            // Only CueVote links: the sheet shows them as an invitation.
            guard let raw = message["url"] as? String, let url = URL(string: raw), TrustedOrigin.isTrusted(url) else { throw .unknown }
            let title = (message["title"] as? String).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120)) }
            self = .share(url: url, title: title?.isEmpty == false ? title : nil, anchor: BridgeRequest.rect(message["anchor"]))
        case "haptic":
            self = .haptic
        case "keepAwake":
            self = .keepAwake((message["on"] as? Bool) ?? false)
        default:
            throw .unknown
        }
    }

    /// The server's nonces are 32 base64url characters (login-nonce.js);
    /// anything outside 16...128 of those is refused.
    static func serverNonce(_ value: String) -> String? {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        guard (16...128).contains(value.count), value.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
        return value
    }

    /// The button the page asked from, in the web view's points; iPad shows
    /// the share sheet next to it.
    private static func rect(_ value: Any?) -> CGRect? {
        guard let value = value as? [String: Any] else { return nil }
        let numbers = ["x", "y", "width", "height"].compactMap { (value[$0] as? NSNumber)?.doubleValue }
        guard numbers.count == 4, numbers.allSatisfy({ $0.isFinite && abs($0) < 100_000 }), numbers[2] >= 0, numbers[3] >= 0 else { return nil }
        return CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
    }
}

/// Whether the person just tapped, clicked or pressed a key in the page.
///
/// Asked of WebKit itself: `navigator.userActivation.isActive` in the sending
/// frame, read from an isolated script world so the page cannot fake it. It
/// counts taps, keys, VoiceOver and Switch Control alike, for about five
/// seconds. iOS before 16.4 lacks the API; there a touch in the web view in
/// the last five seconds counts, or a running VoiceOver or Switch Control.
@MainActor
final class UserActivation {
    static let window: Duration = .seconds(5)
    private static let script = "return navigator.userActivation ? (navigator.userActivation.isActive ? 1 : 0) : -1;"

    private let touches = TouchRecorder()

    func attach(to view: UIView) {
        view.addGestureRecognizer(touches)
    }

    func isActive(in webView: WKWebView, frame: WKFrameInfo) async -> Bool {
        if let answer = try? await webView.callAsyncJavaScript(Self.script, arguments: [:], in: frame, contentWorld: .defaultClient),
           let state = (answer as? NSNumber)?.intValue, state >= 0 {
            return state == 1
        }
        return touches.touched(within: Self.window) || UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
    }
}

/// Notes when a finger touches the view. Never recognizes anything, so it
/// takes no touch away from the page.
final class TouchRecorder: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private var lastTouch: ContinuousClock.Instant?

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        delegate = self
    }

    func touched(within window: Duration, now: ContinuousClock.Instant = .now) -> Bool {
        guard let lastTouch else { return false }
        return now - lastTouch <= window
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        lastTouch = .now
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        lastTouch = .now
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }
}

/// Random values and hashes for the sign-ins.
enum Randomness {
    struct Failure: Error {}

    /// `byteCount` random bytes from the system's generator, base64url.
    static func token(byteCount: Int = 32) throws -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw Failure() }
        return base64URL(Data(bytes))
    }

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// SHA-256 as lowercase hex: what Sign in with Apple gets as the nonce
    /// and the server compares with the hash of the raw nonce.
    static func sha256Hex(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// The PKCE challenge for a verifier (RFC 7636, S256).
    static func pkceChallenge(_ verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }
}
