import SafariServices
import SwiftUI
import WebKit

/// Owns the one web view the app shows, its delegates and the bridge.
///
/// The web view is created once and kept: SwiftUI only hosts it. Pages load
/// when this store is told to (start, a universal link, a QR scan, Retry),
/// never because SwiftUI redrew. The web app moves between channels with the
/// History API, so its URL differs from whatever was loaded last; comparing
/// the two on every redraw is what used to reload the lobby after a network
/// drop.
@MainActor
final class WebViewStore: NSObject, ObservableObject {
    @Published private(set) var isLoading = true
    @Published private(set) var isOffline = false
    /// The offline screen is up because the page stopped, not the network.
    @Published private(set) var pageStopped = false
    @Published private(set) var showsScanButton = false
    @Published var isScanning = false

    let webView: WKWebView

    private let activation = UserActivation()
    private let googleSignIn = GoogleSignInFlow()
    private let appleSignIn = AppleSignInFlow()
    private var started = false
    private var startURL: URL?
    /// Whether a page has finished loading at least once since the last
    /// failure: then a reconnect is enough, nothing needs to load again.
    private var pageLoaded = false
    /// What to load on Retry when a page did not load.
    private var failedURL: URL?
    private var crashes = CrashRecovery()
    /// The page's zoom for the system's text size (TextZoom).
    private var textZoom: CGFloat = 1
    #if DEBUG
    /// UI tests only (CUEVOTE_DEBUG_STOP_PAGE=n): stop WebKit's page process
    /// after each of the first n loads; n = 2 reaches the Try again screen.
    /// WebKit offers no public way to stop it, so this uses a private
    /// selector, which a release build never contains.
    private var debugPageStops = Int(ProcessInfo.processInfo.environment["CUEVOTE_DEBUG_STOP_PAGE"] ?? "") ?? 0
    #endif

    override init() {
        let view = SizeReportingWebView(frame: .zero, configuration: Self.makeConfiguration())
        webView = view
        super.init()
        view.sizeChanged = { [weak self] in self?.followTextSize() }

        let controller = webView.configuration.userContentController
        let proxy = ScriptMessageProxy(store: self)
        controller.addScriptMessageHandler(proxy, contentWorld: .page, name: "cuevote")
        // The handlers of app builds before 1.0.0, for a web client that does
        // not know `cuevote` yet.
        controller.add(proxy, name: "nativeGoogleLogin")
        controller.add(proxy, name: "toggleQRButton")

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        let background = UIColor(named: "LaunchBackground") ?? .black
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.isOpaque = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif
        activation.attach(to: webView)

        followTextSize()
        NotificationCenter.default.addObserver(self, selector: #selector(textSizeChanged), name: UIContentSizeCategory.didChangeNotification, object: nil)
    }

    private static func makeConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsInlineMediaPlayback = true
        // Picture in Picture stays off: the YouTube player must not keep
        // playing over other apps.
        config.allowsPictureInPictureMediaPlayback = false
        // WebKit's popup blocker: a page opens a window only right after a
        // tap. Apple Music's sign-in opens in the click, as Safari requires.
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.applicationNameForUserAgent = "CueVoteWrapper/\(AppConfig.version)"

        installUserScripts(in: config.userContentController, textZoom: 1)
        return config
    }

    /// The page's scripts from the app, for every page from here on.
    private static func installUserScripts(in controller: WKUserContentController, textZoom: CGFloat) {
        controller.removeAllUserScripts()
        // Main frame only: sub-frames are third parties (the YouTube player).
        let marker = """
        window.CueVoteAndroid = { isNative: function() { return true; } };
        window.CueVoteIOS = Object.freeze({ version: \(Self.jsonString(AppConfig.version)), features: Object.freeze(\(Self.jsonArray(BridgeRequest.features))) });
        """
        controller.addUserScript(WKUserScript(source: marker, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // In the app's own world: the page cannot call it.
        controller.addUserScript(WKUserScript(source: TextZoom.script(zoom: textZoom), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
    }

    // MARK: Loading

    func start() {
        guard !started, !AppConfig.isRunningTests else { return }
        started = true
        load(startURL ?? AppConfig.baseURL)
    }

    /// A page from a universal link or a QR code, already checked.
    func open(_ url: URL) {
        guard started else {
            startURL = url
            return
        }
        load(url)
    }

    private func load(_ url: URL) {
        failedURL = nil
        if !pageLoaded { isLoading = true }
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
    }

    func retry() {
        isOffline = false
        pageStopped = false
        if let failedURL {
            load(failedURL)
        } else if pageLoaded {
            reconnect()
        } else {
            load(startURL ?? AppConfig.baseURL)
        }
    }

    func networkChanged(connected: Bool) {
        switch NetworkRecovery.action(connected: connected, isOffline: isOffline, pageLoaded: pageLoaded, failedLoad: failedURL != nil) {
        case .showOffline: pageStopped = false; isOffline = true
        case .reconnect: isOffline = false; reconnect()
        case .reload: retry()
        case .none: break
        }
    }

    func appBecameActive() {
        if pageLoaded { reconnect() }
    }

    /// The web app's own reconnect: the socket comes back, the channel stays.
    private func reconnect() {
        webView.evaluateJavaScript("window.cuevoteReconnect && window.cuevoteReconnect()", completionHandler: nil)
    }

    // MARK: Text size

    /// The page takes the system's text size as far as the web view leaves
    /// it room, also when either changes while the app is open (Larger Text,
    /// rotation, Split View, Stage Manager).
    private func followTextSize() {
        let zoom = TextZoom.pageZoom(for: UIApplication.shared.preferredContentSizeCategory, in: webView.bounds.size)
        guard zoom != textZoom else { return }
        textZoom = zoom
        Self.installUserScripts(in: webView.configuration.userContentController, textZoom: zoom)
        applyTextZoom()
    }

    /// Gives the open page the current zoom. The script that does it comes
    /// with every page (TextZoom.script); this reaches a page that is open
    /// already, or that started before the zoom changed.
    private func applyTextZoom() {
        webView.evaluateJavaScript("window.cuevoteSetTextZoom?.(\(textZoom))", in: nil, in: .defaultClient)
    }

    @objc private func textSizeChanged() {
        followTextSize()
    }

    // MARK: Scanning

    func handleScanned(_ url: URL) {
        isScanning = false
        load(url)
    }

    private func setScanButton(_ show: Bool) {
        showsScanButton = show && QRScanner.isAvailable
    }

    // MARK: Bridge

    fileprivate func receive(_ message: WKScriptMessage, reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard TrustedOrigin.isTrustedSender(message.frameInfo) else {
            reply(nil, "refused")
            return
        }
        let request: BridgeRequest
        do {
            request = try BridgeRequest(body: message.body)
        } catch BridgeRequest.Refusal.nonceRequired {
            // Google's sign-in stays closed; the page says why.
            reply(["error": "nonce_required"], nil)
            return
        } catch {
            reply(nil, "unknown request")
            return
        }
        let frame = message.frameInfo
        Task {
            if request.needsUserActivation, await !activation.isActive(in: webView, frame: frame) {
                reply(["error": "no-user-activation"], nil)
                return
            }
            reply(await perform(request), nil)
        }
    }

    private func perform(_ request: BridgeRequest) async -> [String: Any] {
        switch request {
        case .googleSignIn(let nonce):
            do {
                let tokens = try await googleSignIn.signIn(nonce: nonce)
                guard let idToken = tokens.idToken else { return failed("failed") }
                return ["idToken": idToken]
            } catch {
                return failed(error)
            }
        case .appleSignIn:
            do {
                let credential = try await appleSignIn.signIn()
                var answer: [String: Any] = ["identityToken": credential.identityToken, "nonce": credential.nonce]
                if let code = credential.authorizationCode { answer["authorizationCode"] = code }
                if let given = credential.givenName { answer["givenName"] = given }
                if let family = credential.familyName { answer["familyName"] = family }
                return answer
            } catch {
                return failed(error)
            }
        case .qrButton(let show):
            setScanButton(show)
            return [:]
        case .share(let url, let title, let anchor):
            return ["completed": await ShareSheet.present(url: url, title: title, anchor: anchor, from: webView)]
        case .haptic:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return [:]
        case .keepAwake(let on):
            // Only while a channel is open, as the page says.
            UIApplication.shared.isIdleTimerDisabled = on
            return [:]
        }
    }

    /// The page gets a code; the person gets a message unless they closed
    /// the sheet themselves.
    private func failed(_ error: Error) -> [String: Any] {
        switch error as? SignInFailure {
        case .canceled: return ["error": "canceled"]
        case .busy: return ["error": "busy"]
        default:
            Presenter.alert(
                title: String(localized: "Sign-in failed"),
                message: String(localized: "Please try again. You can join channels and vote without an account.")
            )
            return ["error": "failed"]
        }
    }

    private func failed(_ code: String) -> [String: Any] {
        failed(SignInFailure.failed)
    }

    /// Messages of the handlers older web clients call (no reply).
    fileprivate func receiveLegacy(_ message: WKScriptMessage) {
        guard TrustedOrigin.isTrustedSender(message.frameInfo) else { return }
        switch message.name {
        case "toggleQRButton":
            setScanButton((message.body as? Bool) ?? ((message.body as? NSNumber)?.boolValue ?? false))
        case "nativeGoogleLogin":
            // The old web client gets an access token, never the ID token,
            // and has no nonce to send.
            let frame = message.frameInfo
            Task {
                guard await activation.isActive(in: webView, frame: frame),
                      let tokens = try? await googleSignIn.signIn(nonce: nil) else { return }
                deliverLegacyToken(tokens.accessToken)
            }
        default:
            break
        }
    }

    /// The old web client takes an access token through a global function.
    /// Only if CueVote is still the page: the sign-in can take minutes.
    private func deliverLegacyToken(_ token: String) {
        guard TrustedOrigin.isTrusted(webView.url) else { return }
        let js = "window.handleNativeGoogleLogin && window.handleNativeGoogleLogin(\(Self.jsonString(token)));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private static func jsonString(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value), let json = String(data: data, encoding: .utf8) else { return "\"\"" }
        return json
    }

    private static func jsonArray(_ values: [String]) -> String {
        guard let data = try? JSONEncoder().encode(values), let json = String(data: data, encoding: .utf8) else { return "[]" }
        return json
    }

    // MARK: Leaving the app's pages

    private func showInBrowser(_ url: URL) {
        guard let presenter = Presenter.top() else { return }
        let safari = SFSafariViewController(url: url)
        safari.dismissButtonStyle = .close
        presenter.present(safari, animated: true)
    }

    private func follow(_ decision: NavigationDecision, to url: URL) {
        switch decision {
        case .openInBrowser: showInBrowser(url)
        case .openInSystem: UIApplication.shared.open(url)
        case .allow, .block: break
        }
    }
}

/// What to do when the network comes or goes, as a rule of its own so a test
/// can hold it down.
enum NetworkRecovery {
    enum Action: Equatable {
        case none, showOffline, reconnect, reload
    }

    static func action(connected: Bool, isOffline: Bool, pageLoaded: Bool, failedLoad: Bool) -> Action {
        if !connected { return isOffline ? .none : .showOffline }
        guard isOffline else { return .none }
        // The page is alive: its socket reconnects and the channel stays.
        return pageLoaded && !failedLoad ? .reconnect : .reload
    }
}

/// How large the page shows for the system's text size. The web client sets
/// its text in pixels, so the Larger Text setting alone changes nothing in
/// it; the page zooms instead, by as much as body text grows against the
/// default size (Large), the way the app's own screens do, as far as the web
/// view leaves the page the room a channel needs.
///
/// The zoom goes through the page's viewport, not WKWebView's pageZoom:
/// pageZoom magnifies a page that still lays out at the web view's full
/// width, so a zoomed page runs off the screen. The viewport makes the page
/// lay out at the web view's width divided by the zoom.
enum TextZoom {
    /// 200 percent, the enlargement Apple asks apps to offer.
    static let maximum: CGFloat = 2

    /// Smaller text sizes keep the page at 100 percent, so that its small
    /// print stays legible.
    static let minimum: CGFloat = 1

    /// The smallest page a channel works in, in CSS pixels: below it the web
    /// client asks for a larger window (RoomBody.jsx). The zoom never takes
    /// the page below it; a web view too small even at 100 percent stays
    /// at 100 percent.
    static let smallestPage = CGSize(width: 280, height: 400)

    /// The zoom for a text size in a web view of `size` points. A web view
    /// that has no size yet gets 100 percent.
    static func pageZoom(for category: UIContentSizeCategory, in size: CGSize) -> CGFloat {
        let standard = bodySize(.large)
        guard standard > 0 else { return minimum }
        // One point to spare, so that WebKit's rounding cannot take the page
        // a pixel below the smallest.
        let room = min((size.width - 1) / smallestPage.width, (size.height - 1) / smallestPage.height)
        return max(min(bodySize(category) / standard, maximum, room), minimum)
    }

    /// The page script that applies `zoom`: it rewrites the page's viewport
    /// to `initial-scale=<zoom>` without a width, so that WebKit lays the
    /// page out at the web view's width divided by the zoom. The page's own
    /// scale limits grow with the zoom; its other settings (viewport-fit,
    /// user-scalable) stay, so pinch zoom works as the page allows. At 100
    /// percent the page keeps its own viewport.
    ///
    /// `cuevoteSetTextZoom(zoom)` changes the zoom of an open page. WebKit
    /// keeps a scale that is still allowed, and after a pinch also keeps
    /// the scale across a rotation, so a page would stay as large as before:
    /// the scale limits are pinned to the new zoom until the screen shows
    /// the page at it (the visible width is the page's width) for two
    /// frames, or for two seconds at most. Then the page hears a resize:
    /// WebKit's own came before the new scale was on the screen, so the
    /// page's size checks (Window too small) saw a size in between.
    static func script(zoom: CGFloat) -> String {
        """
        (() => {
          const own = 'data-cuevote-own-viewport';
          let zoom = \(zoom);
          let changes = 0;
          const viewport = (page, pinned) => {
            if (zoom === 1 && !pinned) return page;
            const parts = ['initial-scale=' + zoom];
            for (const part of page.split(/[,;]/)) {
              const text = part.trim();
              const [key, value = ''] = text.split('=').map((item) => item.trim());
              const name = key.toLowerCase();
              if (!name || name === 'width' || name === 'initial-scale') continue;
              if (name === 'minimum-scale' || name === 'maximum-scale') {
                const scale = parseFloat(value);
                if (!pinned && scale > 0) parts.push(name + '=' + scale * zoom);
                continue;
              }
              parts.push(text);
            }
            if (pinned) parts.push('minimum-scale=' + zoom, 'maximum-scale=' + zoom);
            return parts.join(', ');
          };
          const apply = (pin) => {
            const meta = document.querySelector('meta[name="viewport"]');
            if (!meta) return false;
            if (!meta.hasAttribute(own)) meta.setAttribute(own, meta.getAttribute('content') || '');
            const page = meta.getAttribute(own);
            const change = ++changes;
            const settle = () => {
              if (change !== changes) return;
              const content = viewport(page, false);
              if (meta.getAttribute('content') !== content) meta.setAttribute('content', content);
            };
            if (!pin) {
              settle();
              return true;
            }
            meta.setAttribute('content', viewport(page, true));
            let frames = 0;
            let shown = 0;
            const wait = () => {
              if (change !== changes) return;
              frames += 1;
              shown = Math.abs(visualViewport.width - document.documentElement.clientWidth) < 1 ? shown + 1 : 0;
              if (shown >= 2 || frames >= 120) {
                settle();
                window.dispatchEvent(new Event('resize'));
              } else {
                requestAnimationFrame(wait);
              }
            };
            requestAnimationFrame(wait);
            return true;
          };
          window.cuevoteSetTextZoom = (value) => {
            if (value === zoom) return;
            zoom = value;
            apply(true);
          };
          if (apply(false)) return;
          // The page's viewport is parsed after this script: catch it as it comes.
          const observer = new MutationObserver(() => { if (apply(false)) observer.disconnect(); });
          observer.observe(document, { childList: true, subtree: true });
          document.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true });
        })();
        """
    }

    private static func bodySize(_ category: UIContentSizeCategory) -> CGFloat {
        UIFont.preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: category)).pointSize
    }
}

/// What to do when WebKit's page process stops: load the page again once,
/// and when it stops again within a minute, show Try again.
struct CrashRecovery {
    enum Action: Equatable {
        case reload, showRetry
    }

    static let window: Duration = .seconds(60)
    private var lastStop: ContinuousClock.Instant?

    mutating func pageStopped(at now: ContinuousClock.Instant = .now) -> Action {
        defer { lastStop = now }
        if let lastStop, now - lastStop < Self.window { return .showRetry }
        return .reload
    }
}

extension WebViewStore: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        // Sub-frames are the page's own business (the YouTube player); the
        // server's CSP restricts them. Only the main frame is gated here.
        if let target = navigationAction.targetFrame, !target.isMainFrame {
            decisionHandler(.allow)
            return
        }
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let source: WKFrameInfo? = navigationAction.sourceFrame
        let fromTrustedFrame = TrustedOrigin.isTrustedSender(source)

        // A new window (target="_blank"). Apple Music's sign-in has to stay a
        // popup of this web view (see createWebViewWith); everything else
        // goes to Safari or the system.
        if navigationAction.targetFrame == nil {
            if AppleMusicSignIn.isSignInPage(url), fromTrustedFrame {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            follow(LinkPolicy.newWindow(url, fromTrustedFrame: fromTrustedFrame), to: url)
            return
        }

        let decision = LinkPolicy.mainFrame(url, fromTrustedFrame: fromTrustedFrame)
        decisionHandler(decision == .allow ? .allow : .cancel)
        follow(decision, to: url)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        // A new document: the screen may sleep again until it says otherwise.
        UIApplication.shared.isIdleTimerDisabled = false
        showsScanButton = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageLoaded = true
        failedURL = nil
        isLoading = false
        isOffline = false
        pageStopped = false
        applyTextZoom()
        #if DEBUG
        let stop = NSSelectorFromString("_killWebContentProcess")
        if debugPageStops > 0, webView.responds(to: stop) {
            debugPageStops -= 1
            webView.perform(stop)
        }
        #endif
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    private func loadFailed(_ error: Error) {
        let error = error as NSError
        // Not failures: a load replaced by the next one, or one the policy
        // above sent elsewhere.
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
        isLoading = false
        failedURL = (error.userInfo[NSURLErrorFailingURLErrorKey] as? URL).flatMap { TrustedOrigin.isTrusted($0) ? $0 : nil }
            ?? webView.url.flatMap { TrustedOrigin.isTrusted($0) ? $0 : nil }
            ?? AppConfig.baseURL
        pageLoaded = false
        pageStopped = false
        isOffline = true
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // WebKit's page process stopped (memory, a crash). Load the same page
        // again once; stopped again soon after, it waits for Try again
        // instead of loading in a loop.
        UIApplication.shared.isIdleTimerDisabled = false
        let current = webView.url.flatMap { TrustedOrigin.isTrusted($0) ? $0 : nil } ?? AppConfig.baseURL
        pageLoaded = false
        switch crashes.pageStopped() {
        case .reload:
            load(current)
        case .showRetry:
            failedURL = current
            isLoading = false
            pageStopped = true
            isOffline = true
        }
    }
}

extension WebViewStore: WKUIDelegate {
    /// New windows. Only Apple Music's sign-in gets one: MusicKit opens it
    /// with window.open and waits for the answer through window.opener, so it
    /// must be a real popup of this web view.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        let source: WKFrameInfo? = navigationAction.sourceFrame
        let fromTrustedFrame = TrustedOrigin.isTrustedSender(source)
        if AppleMusicSignIn.isSignInPage(url), fromTrustedFrame, let presenter = Presenter.top() {
            // CueVote's bridge and marker stay with CueVote.
            configuration.userContentController = WKUserContentController()
            let controller = AppleMusicSignInController(configuration: configuration)
            presenter.present(controller, animated: true)
            return controller.webView
        }
        follow(LinkPolicy.newWindow(url, fromTrustedFrame: fromTrustedFrame), to: url)
        return nil
    }

    // The page's alert(), confirm() and prompt(), as system alerts. WebKit
    // shows nothing by itself: an alert vanished and a confirm said no.

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
        showPanel(.alert, message: message, from: frame) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        showPanel(.confirm, message: message, from: frame) { completionHandler($0 != nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
        showPanel(.prompt(defaultText: defaultText), message: prompt, from: frame, finish: completionHandler)
    }

    /// Only CueVote's own page gets a panel. Another frame (the YouTube
    /// player), or a call while something else is on screen, gets the answer
    /// of a closed panel at once: WebKit needs one, exactly once.
    private func showPanel(_ kind: PagePanel.Kind, message: String, from frame: WKFrameInfo, finish: @escaping @MainActor (String?) -> Void) {
        guard TrustedOrigin.isTrustedSender(frame), webView.window != nil,
              let presenter = Presenter.top(), !(presenter is UIAlertController), !presenter.isBeingDismissed else {
            finish(nil)
            return
        }
        presenter.present(PagePanel.controller(kind, message: message, finish: finish), animated: true)
    }
}

/// A system alert for the page's alert(), confirm() or prompt().
@MainActor
enum PagePanel {
    enum Kind: Equatable {
        case alert
        case confirm
        case prompt(defaultText: String?)
    }

    /// `finish` gets what the page's call returns: nil for Cancel, the text
    /// for OK on a prompt, "" for OK otherwise.
    static func controller(_ kind: Kind, message: String, finish: @escaping @MainActor (String?) -> Void) -> UIAlertController {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        if case .prompt(let defaultText) = kind {
            alert.addTextField { field in field.text = defaultText }
        }
        if kind != .alert {
            alert.addAction(UIAlertAction(title: String(localized: "Cancel"), style: .cancel) { _ in finish(nil) })
        }
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [weak alert] _ in
            finish(alert?.textFields?.first?.text ?? "")
        })
        return alert
    }
}

/// Passes messages on without keeping the store alive: the content
/// controller holds its handlers strongly.
@MainActor
private final class ScriptMessageProxy: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var store: WebViewStore?

    init(store: WebViewStore) {
        self.store = store
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        store?.receiveLegacy(message)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let store else {
            replyHandler(nil, "unavailable")
            return
        }
        store.receive(message, reply: replyHandler)
    }
}

/// The store's web view. It says when its size changes, because the page
/// zoom depends on it (TextZoom).
final class SizeReportingWebView: WKWebView {
    var sizeChanged: (@MainActor () -> Void)?
    private var reportedSize = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != reportedSize else { return }
        reportedSize = bounds.size
        sizeChanged?()
    }
}

/// Hosts the store's web view in SwiftUI.
struct WebViewHost: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// Apple Music's sign-in, shown over CueVote as a sheet: a bar with the page's
/// address and a close button, Apple's page underneath. The page is a popup of
/// CueVote's web view, so MusicKit gets its answer the regular way. Closing the
/// sheet cancels the sign-in: the popup goes away, MusicKit sees its window
/// closed and stops waiting.
final class AppleMusicSignInController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    private let address = UILabel()

    /// The web view must exist before createWebViewWith returns it, so it is
    /// built here rather than in viewDidLoad.
    init(configuration: WKWebViewConfiguration) {
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
        webView.navigationDelegate = self
        webView.uiDelegate = self
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let close = UIButton(type: .close)
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        close.accessibilityLabel = String(localized: "Close")

        address.textColor = .secondaryLabel
        address.font = .preferredFont(forTextStyle: .subheadline)
        address.adjustsFontForContentSizeCategory = true
        address.lineBreakMode = .byTruncatingMiddle

        let bar = UIView()
        bar.backgroundColor = .secondarySystemBackground
        [address, close].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            bar.addSubview($0)
        }
        [bar, webView].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview($0)
        }
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 52),
            address.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 16),
            address.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            address.trailingAnchor.constraint(lessThanOrEqualTo: close.leadingAnchor, constant: -8),
            close.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -12),
            close.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            close.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
            close.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // However the sheet went (close button, swipe, the page closing
        // itself), the popup goes with it.
        guard isBeingDismissed || presentingViewController == nil else { return }
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }

    // Inside the sign-in, Apple's own pages only; web links go to Safari.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if let target = navigationAction.targetFrame, !target.isMainFrame {
            decisionHandler(.allow)
            return
        }
        let url = navigationAction.request.url
        if AppleMusicSignIn.isApplePage(url) || url?.scheme?.lowercased() == "about" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if let url, url.scheme?.lowercased() == "https" {
            UIApplication.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        address.text = webView.url?.host
    }

    // Apple's page closes itself once MusicKit has the result.
    func webViewDidClose(_ webView: WKWebView) {
        dismiss(animated: true)
    }

    // Further windows from Apple's page (help links) go to Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme?.lowercased() == "https" {
            UIApplication.shared.open(url)
        }
        return nil
    }
}
