import AuthenticationServices
import Foundation
import UIKit

enum SignInFailure: Error, Equatable {
    /// The person closed the sheet. Nothing to explain.
    case canceled
    /// Another sign-in is still open.
    case busy
    case failed
}

/// Sign in with Google in the system browser (ASWebAuthenticationSession)
/// with PKCE, for the iOS OAuth client. Google does not allow its sign-in in
/// a WebView. The page gets an ID token for the server (LOGIN with idToken)
/// that carries the server's one-time nonce; without a nonce the bridge does
/// not start the sign-in (BridgeRequest).
@MainActor
final class GoogleSignInFlow: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// Public by design: an iOS client has no secret.
    static let clientID = "296553515986-asvbr086mtb3e266srp1ccett5egjlh0.apps.googleusercontent.com"

    private var session: ASWebAuthenticationSession?
    /// The sign-in that waits for the sheet's answer.
    private var waiting: ResumeOnce<URL>?

    /// Resolves with the ID token.
    func signIn(nonce: String) async throws -> String {
        guard session == nil else { throw SignInFailure.busy }
        defer {
            session = nil
            waiting = nil
        }

        let scheme = "com.googleusercontent.apps." + Self.clientID.replacingOccurrences(of: ".apps.googleusercontent.com", with: "")
        let redirect = scheme + ":/oauth2callback"
        let verifier = try Randomness.token()
        guard let authURL = Self.authorizationURL(
            clientID: Self.clientID,
            redirect: redirect,
            challenge: Randomness.pkceChallenge(verifier),
            nonce: nonce
        ) else { throw SignInFailure.failed }

        let callback: URL = try await withCheckedThrowingContinuation { continuation in
            let once = ResumeOnce(continuation)
            let session = ASWebAuthenticationSession(url: authURL, callbackURLScheme: scheme) { @Sendable url, error in
                if let url {
                    once.resume(returning: url)
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    once.resume(throwing: SignInFailure.canceled)
                } else {
                    once.resume(throwing: SignInFailure.failed)
                }
            }
            session.presentationContextProvider = self
            self.session = session
            waiting = once
            if !session.start() { once.resume(throwing: SignInFailure.failed) }
        }

        guard let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "code" })?.value else { throw SignInFailure.failed }
        return try await exchange(code: code, verifier: verifier, redirect: redirect)
    }

    /// Closes the sheet when the page that asked for it is about to go. A
    /// session that the app ends itself calls nobody back; without an answer
    /// the sign-in would stay open and refuse every later one.
    func cancel() {
        session?.cancel()
        waiting?.resume(throwing: SignInFailure.canceled)
    }

    /// Google's sign-in page for this client: the authorization code flow
    /// with PKCE, and the server's nonce. The sign-in shares Safari's
    /// cookies, so Google always asks which account to use: without that, it
    /// would sign in with the last one and no other could be chosen.
    nonisolated static func authorizationURL(clientID: String, redirect: String, challenge: String, nonce: String) -> URL? {
        var components = URLComponents()
        components.scheme = "https"
        components.host = "accounts.google.com"
        components.path = "/o/oauth2/v2/auth"
        components.queryItems = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: "openid email profile"),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "prompt", value: "select_account"),
            URLQueryItem(name: "nonce", value: nonce),
        ]
        return components.url
    }

    /// The ID token for the code Google sent back.
    private func exchange(code: String, verifier: String, redirect: String) async throws -> String {
        guard let endpoint = URL(string: "https://oauth2.googleapis.com/token") else { throw SignInFailure.failed }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Self.formBody([
            "client_id": Self.clientID,
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect,
            "code_verifier": verifier,
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw SignInFailure.failed }
        struct Answer: Decodable {
            let id_token: String
        }
        return try JSONDecoder().decode(Answer.self, from: data).id_token
    }

    nonisolated static func formBody(_ fields: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let pairs = fields.sorted { $0.key < $1.key }.map { key, value in
            "\(key)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
        }
        return Data(pairs.joined(separator: "&").utf8)
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        Presenter.keyWindow() ?? ASPresentationAnchor()
    }
}

/// Sign in with Apple, native. Apple gets the SHA-256 of a random nonce, the
/// page the raw nonce: the server checks that the identity token carries its
/// hash, so a token copied from elsewhere does not sign anyone in.
@MainActor
final class AppleSignInFlow: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    struct Credential: Sendable {
        let identityToken: String
        let authorizationCode: String?
        let nonce: String
        /// Apple sends the name only the first time someone signs in to the app.
        let givenName: String?
        let familyName: String?
    }

    private var continuation: CheckedContinuation<Credential, Error>?
    private var controller: ASAuthorizationController?
    private var nonce = ""

    func signIn() async throws -> Credential {
        guard continuation == nil else { throw SignInFailure.busy }
        nonce = try Randomness.token()
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.fullName, .email]
        request.nonce = Randomness.sha256Hex(nonce)
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            controller.performRequests()
        }
    }

    private func finish(_ result: Result<Credential, Error>) {
        controller = nil
        let continuation = self.continuation
        self.continuation = nil
        continuation?.resume(with: result)
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let identityToken = String(data: tokenData, encoding: .utf8) else {
            finish(.failure(SignInFailure.failed))
            return
        }
        let code = credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }
        finish(.success(Credential(
            identityToken: identityToken,
            authorizationCode: code,
            nonce: nonce,
            givenName: credential.fullName?.givenName,
            familyName: credential.fullName?.familyName
        )))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        finish(.failure(canceled ? SignInFailure.canceled : SignInFailure.failed))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        Presenter.keyWindow() ?? ASPresentationAnchor()
    }
}

/// Resumes a continuation once, whatever calls it how often.
final class ResumeOnce<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Error>?

    init(_ continuation: CheckedContinuation<T, Error>) {
        self.continuation = continuation
    }

    func resume(returning value: T) {
        take()?.resume(returning: value)
    }

    func resume(throwing error: Error) {
        take()?.resume(throwing: error)
    }

    private func take() -> CheckedContinuation<T, Error>? {
        lock.lock()
        defer { lock.unlock() }
        let taken = continuation
        continuation = nil
        return taken
    }
}

/// Where sheets go.
@MainActor
enum Presenter {
    static func keyWindow() -> UIWindow? {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
    }

    static func top() -> UIViewController? {
        var top = keyWindow()?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }

    /// The top screen once it can show something over itself. Right after the
    /// launch its window is not there yet, which takes five seconds at the
    /// very most. Under Control Center or a call it takes as long as they do.
    static func ready() async -> UIViewController? {
        var tries = 100
        while tries > 0, !Task.isCancelled {
            if let top = top(), let window = top.viewIfLoaded?.window,
               window.windowScene?.activationState == .foregroundActive { return top }
            if UIApplication.shared.applicationState == .active { tries -= 1 }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return top()
    }

    static func alert(title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default))
        top()?.present(alert, animated: true)
    }
}
