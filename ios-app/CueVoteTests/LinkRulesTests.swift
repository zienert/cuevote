import Foundation
import Testing
@testable import CueVote

private func url(_ string: String) throws -> URL {
    try #require(URL(string: string))
}

@Suite("Bridge senders")
struct BridgeSenderTests {
    @Test("CueVote's main frame may use the bridge")
    func mainFrame() {
        #expect(TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "cuevote.com", port: 0))
        #expect(TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "www.cuevote.com", port: 443))
        #expect(TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "HTTPS", host: "CueVote.com", port: 0))
    }

    @Test("Frames, other origins and other ports may not")
    func refused() {
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: false, scheme: "https", host: "cuevote.com", port: 0))
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "http", host: "cuevote.com", port: 0))
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "www.youtube.com", port: 0))
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "evilcuevote.com", port: 0))
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "cuevote.com.example", port: 0))
        #expect(!TrustedOrigin.isTrustedSender(isMainFrame: true, scheme: "https", host: "cuevote.com", port: 8443))
    }
}

@Suite("Navigation rules")
struct LinkPolicyTests {
    @Test("Only CueVote loads in the main web view")
    func mainFrame() throws {
        #expect(LinkPolicy.mainFrame(try url("https://cuevote.com/room/abc"), fromTrustedFrame: false) == .allow)
        #expect(LinkPolicy.mainFrame(try url("https://www.cuevote.com/legal"), fromTrustedFrame: true) == .allow)
        #expect(LinkPolicy.mainFrame(try url("http://cuevote.com/"), fromTrustedFrame: true) == .openInBrowser)
        #expect(LinkPolicy.mainFrame(try url("https://cuevote.com:8443/"), fromTrustedFrame: true) == .openInBrowser)
        #expect(LinkPolicy.mainFrame(try url("https://example.com/"), fromTrustedFrame: true) == .openInBrowser)
        #expect(LinkPolicy.mainFrame(try url("about:blank"), fromTrustedFrame: true) == .block)
    }

    @Test("A foreign frame cannot send the app anywhere")
    func foreignFrame() throws {
        #expect(LinkPolicy.mainFrame(try url("https://example.com/"), fromTrustedFrame: false) == .block)
        #expect(LinkPolicy.mainFrame(try url("mailto:a@example.com"), fromTrustedFrame: false) == .block)
        #expect(LinkPolicy.newWindow(try url("someapp://callback?code=1"), fromTrustedFrame: false) == .block)
    }

    @Test("YouTube's links, and what its player opens, leave the app")
    func youTube() throws {
        for address in ["https://www.youtube.com/watch?v=x", "https://youtube.com", "https://m.YouTube.com/watch?v=x", "https://youtu.be/x"] {
            #expect(LinkPolicy.newWindow(try url(address), fromTrustedFrame: true) == .openInSystem)
            #expect(LinkPolicy.newWindow(try url(address), fromTrustedFrame: false) == .openInSystem)
            #expect(LinkPolicy.mainFrame(try url(address), fromTrustedFrame: true) == .openInSystem)
            #expect(LinkPolicy.mainFrame(try url(address), fromTrustedFrame: false) == .block)
        }
        #expect(LinkPolicy.newWindow(try url("https://support.google.com/youtube/answer/1"), fromTrustedFrame: false) == .openInSystem)
        for address in ["https://notyoutube.com/", "https://youtube.com.example/", "https://example.com/youtube.com"] {
            #expect(LinkPolicy.newWindow(try url(address), fromTrustedFrame: true) == .openInBrowser)
        }
    }

    @Test("New windows: web links to Safari, other schemes only from CueVote")
    func newWindow() throws {
        #expect(LinkPolicy.newWindow(try url("https://cuevote.com/legal"), fromTrustedFrame: true) == .openInBrowser)
        #expect(LinkPolicy.newWindow(try url("mailto:privacy@cuevote.com"), fromTrustedFrame: true) == .openInSystem)
        #expect(LinkPolicy.newWindow(try url("javascript:alert(1)"), fromTrustedFrame: true) == .block)
        #expect(LinkPolicy.newWindow(try url("data:text/html,x"), fromTrustedFrame: true) == .block)
        #expect(LinkPolicy.newWindow(try url("file:///etc/hosts"), fromTrustedFrame: true) == .block)
    }

    @Test("Apple Music's sign-in pages")
    func appleMusic() throws {
        #expect(AppleMusicSignIn.isSignInPage(try url("https://authorize.music.apple.com/woa")))
        #expect(!AppleMusicSignIn.isSignInPage(try url("http://authorize.music.apple.com/woa")))
        #expect(AppleMusicSignIn.isApplePage(try url("https://idmsa.apple.com/x")))
        #expect(!AppleMusicSignIn.isApplePage(try url("https://apple.com.example/x")))
    }
}

@Suite("Scanned codes and universal links")
struct LinkParsingTests {
    @Test("A plain CueVote link is taken and rebuilt", arguments: [
        ("https://cuevote.com/room/party", "https://cuevote.com/room/party"),
        ("  HTTPS://WWW.CueVote.com/room/Party  ", "https://www.cuevote.com/room/Party"),
        ("https://cuevote.com", "https://cuevote.com"),
    ])
    func accepted(scanned: String, expected: String) {
        #expect(QRLink.url(from: scanned)?.absoluteString == expected)
    }

    @Test("Anything else is refused", arguments: [
        "http://cuevote.com/room/x",
        "https://evil.example\\@cuevote.com/",
        "https://evil.example/@cuevote.com",
        "https://cuevote.com@evil.example/",
        "https://cuevote.com:8443/room/x",
        "https://cuevote.com.evil.example/",
        "https://cuevote.com/room/x y",
        "javascript:alert(1)",
        "WIFI:S:party;T:WPA;P:secret;;",
    ])
    func refused(scanned: String) {
        #expect(QRLink.url(from: scanned) == nil)
    }

    @Test("Universal links open channels only")
    func universalLinks() throws {
        #expect(UniversalLink.page(for: try url("https://cuevote.com/room/abc")) != nil)
        #expect(UniversalLink.page(for: try url("https://www.cuevote.com/room/abc?x=1")) != nil)
        #expect(UniversalLink.page(for: try url("https://cuevote.com/legal")) == nil)
        #expect(UniversalLink.page(for: try url("https://cuevote.com/room/")) == nil)
        #expect(UniversalLink.page(for: try url("https://example.com/room/abc")) == nil)
    }
}

@Suite("Bridge requests")
struct BridgeRequestTests {
    private static let nonce = "AbCdEfGhIjKlMnOpQrStUvWxYz012-_4"

    @Test("Requests are read from the page's message")
    func parsing() throws {
        #expect(try BridgeRequest(body: ["type": "googleSignIn", "nonce": Self.nonce]) == .googleSignIn(nonce: Self.nonce))
        #expect(try BridgeRequest(body: ["type": "qrButton", "show": true]) == .qrButton(show: true))
        #expect(try BridgeRequest(body: ["type": "keepAwake", "on": true]) == .keepAwake(true))
        #expect(throws: BridgeRequest.Refusal.unknown) { try BridgeRequest(body: ["type": "nope"]) }
        #expect(throws: BridgeRequest.Refusal.unknown) { try BridgeRequest(body: "googleSignIn") }
    }

    @Test("Google sign-in takes nonces of the server's form, 16 to 128 base64url characters", arguments: [16, 56, 128])
    func googleNonce(length: Int) throws {
        let nonce = String(repeating: "aB3-_", count: 26).prefix(length)
        #expect(try BridgeRequest(body: ["type": "googleSignIn", "nonce": String(nonce)]) == .googleSignIn(nonce: String(nonce)))
    }

    /// The server refuses an ID token from the app without its nonce, so the
    /// app does not open Google's sign-in at all; the page says why.
    @Test("Google sign-in without a valid nonce is refused before it opens", arguments: [
        ["type": "googleSignIn"],
        ["type": "googleSignIn", "nonce": ""],
        ["type": "googleSignIn", "nonce": String(repeating: "y", count: 15)],
        ["type": "googleSignIn", "nonce": String(repeating: "z", count: 129)],
        ["type": "googleSignIn", "nonce": "a&prompt=none&x=" + String(repeating: "y", count: 20)],
        ["type": "googleSignIn", "nonce": "Ab+dEfGhIjKlMnOpQrStUvWxYz012/=4"],
        ["type": "googleSignIn", "nonce": 42],
    ] as [[String: any Sendable]])
    func missingNonce(message: [String: any Sendable]) {
        #expect(throws: BridgeRequest.Refusal.nonceRequired) { try BridgeRequest(body: message) }
    }

    @Test("Only CueVote links can be shared")
    func share() throws {
        #expect(throws: BridgeRequest.Refusal.unknown) { try BridgeRequest(body: ["type": "share", "url": "https://example.com/"]) }
        let request = try BridgeRequest(body: ["type": "share", "url": "https://cuevote.com/room/a", "title": " Late Night ", "anchor": ["x": 10, "y": 20, "width": 30, "height": 40]])
        #expect(request == .share(url: try url("https://cuevote.com/room/a"), title: "Late Night", anchor: CGRect(x: 10, y: 20, width: 30, height: 40)))
    }

    @Test("Sheets need a tap, the rest does not")
    func activation() {
        #expect(BridgeRequest.googleSignIn(nonce: Self.nonce).needsUserActivation)
        #expect(BridgeRequest.appleSignIn.needsUserActivation)
        #expect(!BridgeRequest.haptic.needsUserActivation)
        #expect(!BridgeRequest.keepAwake(true).needsUserActivation)
    }
}

@Suite("Google sign-in page")
struct GoogleSignInURLTests {
    private func query(_ url: URL?) throws -> [String: String] {
        let url = try #require(url)
        let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        let items = try #require(components.queryItems)
        return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
    }

    @Test("The server's nonce goes to Google with PKCE")
    func withNonce() throws {
        let url = GoogleSignInFlow.authorizationURL(clientID: "client", redirect: "scheme:/oauth2callback", challenge: "challenge", nonce: "AbCdEfGhIjKlMnOp")
        let fields = try query(url)
        #expect(url?.host == "accounts.google.com")
        #expect(fields["nonce"] == "AbCdEfGhIjKlMnOp")
        #expect(fields["code_challenge"] == "challenge")
        #expect(fields["code_challenge_method"] == "S256")
        #expect(fields["response_type"] == "code")
        #expect(fields["client_id"] == "client")
        #expect(fields["prompt"] == "select_account")
    }
}

@Suite("Google sign-in")
@MainActor
struct GoogleSignInFlowTests {
    /// Nobody hears of a session that the app ends itself. A sign-in that went
    /// on waiting would refuse every later one.
    @Test("A sign-in that the app ends is over at once, and the next one opens", .timeLimit(.minutes(1)))
    func canceledByTheApp() async throws {
        let flow = GoogleSignInFlow()
        let nonce = String(repeating: "a", count: 56)
        for _ in 1...2 {
            let signIn = Task { try await flow.signIn(nonce: nonce) }
            try await Task.sleep(for: .milliseconds(300))
            await #expect(throws: SignInFailure.busy) { try await flow.signIn(nonce: nonce) }
            flow.cancel()
            await #expect(throws: SignInFailure.canceled) { try await signIn.value }
        }
        flow.cancel()
    }
}

@Suite("Nonce and PKCE")
struct RandomnessTests {
    @Test("SHA-256 as hex, as the server compares it")
    func sha256() {
        #expect(Randomness.sha256Hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    @Test("PKCE challenge of RFC 7636, appendix B")
    func pkce() {
        #expect(Randomness.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test("Random tokens are long, URL-safe and differ")
    func tokens() throws {
        let first = try Randomness.token()
        let second = try Randomness.token()
        #expect(first.count == 43)
        #expect(first != second)
        #expect(first.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
    }

    @Test("Form bodies are percent-encoded")
    func formBody() {
        let body = String(decoding: GoogleSignInFlow.formBody(["code": "4/0A b+c", "a": "x"]), as: UTF8.self)
        #expect(body == "a=x&code=4%2F0A%20b%2Bc")
    }
}

@Suite("Network drops")
struct NetworkRecoveryTests {
    @Test("A loaded channel reconnects instead of loading the lobby again")
    func reconnect() {
        #expect(NetworkRecovery.action(connected: false, isOffline: false, pageLoaded: true, failedLoad: false) == .showOffline)
        #expect(NetworkRecovery.action(connected: true, isOffline: true, pageLoaded: true, failedLoad: false) == .reconnect)
        #expect(NetworkRecovery.action(connected: true, isOffline: true, pageLoaded: false, failedLoad: true) == .reload)
        #expect(NetworkRecovery.action(connected: true, isOffline: false, pageLoaded: true, failedLoad: false) == .none)
    }
}
