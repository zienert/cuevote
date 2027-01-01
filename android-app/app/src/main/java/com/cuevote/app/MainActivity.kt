package com.cuevote.app

import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentDialog
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import android.content.Context
import android.widget.FrameLayout
import android.view.Gravity
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.app.UiModeManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network

import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONException
import org.json.JSONObject

import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import com.google.android.material.floatingactionbutton.FloatingActionButton

// The origins this wrapper will load. Everything else belongs in the system
// browser: the app has no address bar, so a foreign page here is
// indistinguishable from CueVote.
private val CUEVOTE_HOSTS = setOf("cuevote.com", "www.cuevote.com")

// The page's bridge to the app, window.CueVoteAndroid. WebView injects it only
// into frames of these origins, so the YouTube player and whatever it loads
// never see it, and the app answers CueVote's top-level page only (APP-03).
// Versions before 1.1.0 used addJavascriptInterface, which reaches every frame;
// cuevote-client/src/utils/nativeBridge.js speaks both.
private val BRIDGE_ORIGINS = setOf("https://cuevote.com", "https://www.cuevote.com")
internal const val START_URL = "https://cuevote.com"
// The CueVote page on screen, kept across a recreated activity.
private const val STATE_URL = "cuevote.url"
// The WebView's history, kept the same way, so Back still walks it. A long
// one is dropped instead: the saved state has to fit in one binder call.
private const val STATE_HISTORY = "cuevote.history"
private const val MAX_HISTORY_BYTES = 100_000

// Debug builds only: the origin of a web client on the development machine
// that this run loads instead of cuevote.com, from the intent extra below
// (DevServer.kt). Its pages count as CueVote's, for navigation and the
// bridge. Release builds never set it.
internal const val EXTRA_DEV_URL = "devUrl"
private var devOrigin: String? = null

// Where the app starts: CueVote's lobby, or the development web client.
private fun startUrl(): String = devOrigin?.let { "$it/" } ?: START_URL

// For the whole app process, so a recreated activity still knows that the page
// was lost before.
private val recovery = PageRecovery()

// CueVote's page without the web app in it: its script did not come, on a
// connection that broke off in between. The WebView reports it as finished all
// the same. The web app draws into #root (index.html, main.jsx) as soon as it
// runs; it gets this many seconds for that. null: no page of CueVote's.
private const val EMPTY_PAGE = "(function(){var root=document.getElementById('root');return root?!root.childElementCount:null})()"
private const val EMPTY_PAGE_CHECKS = 10
private const val EMPTY_PAGE_INTERVAL_MS = 1000L

private fun isCueVoteUrl(uri: android.net.Uri?): Boolean {
    if (uri == null) return false
    if (uri.scheme?.lowercase() == "https" && uri.host?.lowercase() in CUEVOTE_HOSTS) return true
    val dev = devOrigin ?: return false
    val port = if (uri.port == -1) "" else ":${uri.port}"
    return "${uri.scheme?.lowercase()}://${uri.host?.lowercase()}$port" == dev
}

private fun isCueVoteUrl(url: String?): Boolean =
    if (url.isNullOrBlank()) false
    else try { isCueVoteUrl(android.net.Uri.parse(url)) } catch (_: Exception) { false }

// CueVote's lobby, the start page.
private fun isLobbyUrl(url: String?): Boolean {
    if (!isCueVoteUrl(url)) return false
    val path = try { android.net.Uri.parse(url).path } catch (_: Exception) { null }
    return path.isNullOrEmpty() || path == "/"
}

// Apple Music's sign-in. MusicKit JS opens it with window.open and waits for the
// popup to post the result back to window.opener, so it has to run as a real
// popup of this WebView: handed to the system browser, it can never report back
// and the host stays signed out.
private fun isAppleSignInUrl(uri: android.net.Uri?): Boolean =
    uri != null && uri.scheme?.lowercase() == "https" &&
        uri.host?.lowercase() == "authorize.music.apple.com"

// The pages that sign-in moves through: Apple ID, two-factor, password reset.
private fun isApplePage(uri: android.net.Uri?): Boolean {
    if (uri == null || uri.scheme?.lowercase() != "https") return false
    val host = uri.host?.lowercase() ?: return false
    return host == "apple.com" || host.endsWith(".apple.com")
}

// The app's windows draw edge to edge, which Android 15 enforces for apps
// targeting API 35 and up; older versions get the same layout. The root view
// keeps its content clear of the status bar, the navigation bar, a display
// cutout and the keyboard by padding itself, and its padding shows CueVote's
// page color. The children get these insets removed, so a WebView reports
// env(safe-area-inset-*) as 0 and the page does not pad a second time, whatever
// the WebView version.
private val BAR_INSETS = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()

internal fun keepClearOfSystemBars(root: View) {
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
        val bars = insets.getInsets(BAR_INSETS)
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
        view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
        WindowInsetsCompat.Builder(insets)
            .setInsets(BAR_INSETS or WindowInsetsCompat.Type.ime(), Insets.NONE)
            .setDisplayCutout(null)
            .build()
    }
}

class MainActivity : AppCompatActivity(), QRScannerBottomSheet.QRScanListener {

    private lateinit var webView: WebView
    private lateinit var offlineView: View
    private lateinit var loadingView: View
    private lateinit var fab: FloatingActionButton
    // Whether the page asks for the QR button.
    private var qrWanted = false
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var wasOffline = false
    // The page itself failed to load, or the server answered with an error, so
    // the WebView holds no CueVote page. Retry loads it again.
    private var pageFailed = false
    // The page that came with a certificate nobody vouches for. The WebView
    // has taken nothing of it over, so a reload would do nothing.
    private var refusedUrl: String? = null
    // The WebView's renderer is gone and the WebView destroyed. Only Retry,
    // which recreates the activity, brings the page back.
    private var rendererGone = false
    private var reconnectHandler: android.os.Handler? = null
    private var reconnectRunnable: Runnable? = null

    private val pageHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var emptyPageChecks = 0
    private val emptyPageCheck = object : Runnable {
        override fun run() {
            if (rendererGone || pageFailed) return
            webView.evaluateJavascript(EMPTY_PAGE) { empty ->
                if (empty == "false") recovery.pageDrew()
                // Still loading: the check that counts comes with onPageFinished.
                if (empty != "true" || rendererGone || pageFailed || isDestroyed || webView.progress < 100) return@evaluateJavascript
                emptyPageChecks += 1
                if (emptyPageChecks < EMPTY_PAGE_CHECKS) pageHandler.postDelayed(this, EMPTY_PAGE_INTERVAL_MS) else pageStaysEmpty()
            }
        }
    }

    // The last CueVote page the main frame showed. A change of font size,
    // language, display density or keyboard recreates the activity; it then
    // opens this page again instead of the lobby.
    private var currentUrl: String? = null

    // The Apple Music sign-in currently on screen, if any.
    internal var appleSignIn: AppleSignInWindow? = null

    // Popups whose first page has not yet decided what they become (see
    // onCreateWindow), so they go with the activity too.
    private val openingPopups = mutableSetOf<WebView>()

    // Back walks the page's history first. On a page without history other
    // than the lobby, such as a channel after a lost renderer, it opens the
    // lobby. The callback is enabled only while Back has one of these to do,
    // so in the lobby the system's predictive back gesture shows its
    // back-to-home preview and leaves the app.
    private val historyBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            when {
                webView.canGoBack() -> webView.goBack()
                isCueVoteUrl(webView.url) && !isLobbyUrl(webView.url) -> {
                    lobbyReplacesHistory = true
                    webView.loadUrl(startUrl())
                }
                else -> isEnabled = false
            }
        }
    }

    // The lobby that Back opened replaces the history once it is shown, so
    // the next Back leaves the app instead of returning to the channel.
    private var lobbyReplacesHistory = false

    private fun canGoBackInApp(): Boolean =
        webView.canGoBack() || (isCueVoteUrl(webView.url) && !isLobbyUrl(webView.url))

    private val googleSignIn = GoogleSignIn(this)

    // What the share target needs from the page, and the other way round.
    private val shares by lazy { ShareStore(this) }

    // Whether this device has any camera (front, back, or external/USB). Since the TV
    // change relaxed the camera uses-features to required="false", the app also installs
    // on camera-less devices (Android TV, some Wi-Fi tablets). The QR scanner needs a live
    // camera, so it must be suppressed on these devices rather than opening a dead preview.
    // Evaluated once — camera hardware does not change at runtime.
    private val hasCamera: Boolean by lazy {
        packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Transparent system bars with light icons over CueVote's dark page.
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        // The screen stays on only while the page asks for it: while a
        // channel is open (keepAwake from the bridge).

        // A debug run against the development machine (DevServer.kt).
        devOrigin = if (BuildConfig.DEBUG) devOriginOf(intent?.getStringExtra(EXTRA_DEV_URL)) else null
        shares.devOrigin = devOrigin

        // 1. Setup Layout Container (FrameLayout)
        val container = FrameLayout(this)
        container.layoutParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        )
        container.setBackgroundColor(ContextCompat.getColor(this, R.color.cuevote_background))
        keepClearOfSystemBars(container)

        // 2. Create WebView programmatically
        webView = WebView(this)
        // Enable Debugging only in Debug builds
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        webView.layoutParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        )
        
        // Configure Settings
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // CRITICAL: Allow autoplay without user gesture
            mediaPlaybackRequiresUserGesture = false 
            
            // Layout settings
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            
            // Popups: window.open works only after a tap (the WebView's
            // default), and every popup goes through onCreateWindow below.
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(true)
            
            cacheMode = WebSettings.LOAD_DEFAULT

            // The WebView's own user agent, its "; wv" marker included: pages
            // see what they run in, and Google's sign-in, which refuses
            // embedded WebViews on purpose, is done natively by this app.
            // CueVoteWrapper/<version> tells the web app that it runs in this
            // app, and in which version.
            val uiModeManager = getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
            val isTelevision = uiModeManager.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
            val tvSuffix = if (isTelevision) " AndroidTV" else ""
            userAgentString = "$userAgentString CueVoteWrapper/${BuildConfig.VERSION_NAME}$tvSuffix"
        }

        // 3. Inject Offline Layout
        val inflater = android.view.LayoutInflater.from(this)
        offlineView = inflater.inflate(R.layout.layout_offline, container, false)
        offlineView.visibility = android.view.View.GONE
        container.addView(offlineView)
        
        // 4. Inject Loading Layout
        loadingView = inflater.inflate(R.layout.layout_loading, container, false)
        loadingView.visibility = android.view.View.VISIBLE // Show initially
        container.addView(loadingView)
        
        // Retry Button Logic
        fun retryLoad() {
            if (rendererGone) {
                recreate()
                return
            }
            pageFailed = false
            hideProblem()
            loadingView.visibility = android.view.View.VISIBLE // Show loader
            webView.visibility = android.view.View.VISIBLE
            val refused = refusedUrl
            refusedUrl = null
            if (refused != null) webView.loadUrl(refused) else webView.reload()
        }
        val btnRetry = offlineView.findViewById<android.widget.Button>(R.id.btn_retry)
        btnRetry.setOnClickListener { retryLoad() }

        // Web Client to keep links internal & Handle Errors
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                // Sub-frames (the YouTube player) are the page's own business and
                // are governed by the server's CSP; only main-frame navigation is
                // gated here.
                if (request?.isForMainFrame != true) return false
                if (isCueVoteUrl(request.url)) return false

                // Same routing as onCreateWindow below, which already did this for
                // popups: hand it to the system browser, where the user can see
                // the real origin and the JS interface does not exist.
                this@MainActivity.openExternally(request.url)
                return true
            }
            
            // shouldOverrideUrlLoading does not see POST navigations or loads
            // the app starts itself, so this second gate checks every page the
            // main frame starts. A foreign page is stopped, handed to the
            // system browser and replaced by the last CueVote page (APP-04).
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                // A new document: the screen may sleep again until it asks.
                keepScreenOn(false)
                pageHandler.removeCallbacks(emptyPageCheck)
                // The page before this one cannot take its QR button back any
                // more, and in a channel it would cover the page's own Send
                // button. The lobby asks for it again when it opens.
                showQrButton(false)
                if (isCueVoteUrl(url)) return
                webView.stopLoading()
                this@MainActivity.openExternally(
                    try { android.net.Uri.parse(url) } catch (_: Exception) { null }
                )
                if (webView.canGoBack()) webView.goBack() else webView.loadUrl(startUrl())
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (isCueVoteUrl(url)) currentUrl = url
                // Hide Loader when done
                loadingView.visibility = android.view.View.GONE
                if (lobbyReplacesHistory && isLobbyUrl(url)) {
                    lobbyReplacesHistory = false
                    webView.clearHistory()
                }
                historyBack.isEnabled = canGoBackInApp()
                checkForEmptyPage()
                offerSharedLink()
            }

            // Also called for the page's own pushState navigations.
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (isCueVoteUrl(url)) currentUrl = url
                historyBack.isEnabled = canGoBackInApp()
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: android.webkit.WebResourceError?) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame != true) return
                runOnUiThread { pageDidNotLoad(R.string.offline_title) }
            }

            // An error page of the server, or of what stands in front of it
            // while it restarts, is no CueVote.
            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame != true || (errorResponse?.statusCode ?: 0) < 500) return
                runOnUiThread { pageDidNotLoad(R.string.server_down) }
            }

            // A network that shows a certificate of its own, such as a hotel's
            // before the sign-in: nothing goes there, and WebView's own page
            // about it stays hidden. Of what a page loads, only the page
            // itself counts.
            override fun onReceivedSslError(view: WebView?, handler: android.webkit.SslErrorHandler?, error: android.net.http.SslError?) {
                handler?.cancel()
                val url = error?.url
                if (url == null || url != view?.url) return
                runOnUiThread {
                    refusedUrl = url
                    pageDidNotLoad(R.string.offline_title)
                }
            }

            // The page's renderer crashed, or Android ended it to free memory.
            // Unhandled, Android would end the whole app with it. Start the
            // screen afresh once instead; the page restores its session itself.
            // Lost again soon after, the offline view stays until Retry.
            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                appleSignIn?.close()
                container.removeView(webView)
                webView.destroy()
                rendererGone = true
                historyBack.isEnabled = false
                if (recovery.rendererGone()) {
                    android.util.Log.w("CueVote", "WebView renderer gone; starting the page again")
                    recreate()
                } else {
                    android.util.Log.w("CueVote", "WebView renderer gone again; showing the offline view")
                    keepScreenOn(false)
                    pageFailed = true
                    // Retry starts the screen afresh.
                    showProblem(R.string.page_stopped)
                }
                return true
            }
        }

        // Web Chrome Client for Popups
        //
        // Popups are intercepted: everything (legal links, YouTube, Google
        // docs) is handed to the system browser, except Apple Music's sign-in,
        // which opens in a window of its own (see AppleSignInWindow). Previously
        // every popup landed in a full-screen dialog WebView that would happily
        // load any URL — a compromised first-party page could have used it to
        // load an attacker-controlled origin with the CueVoteWrapper user-agent
        // in front of the user.
        webView.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean {
                // Like a browser's popup blocker: without a tap, no window. Any
                // frame can ask for one, an ad in the YouTube player included.
                if (!isUserGesture) return false
                val message = resultMsg ?: return false
                val transport = message.obj as? WebView.WebViewTransport ?: return false
                // The popup's first navigation decides what it becomes. Until
                // then it is never attached to the view hierarchy; anything but
                // Apple's sign-in goes to the system browser and the WebView is
                // destroyed. It never gets the CueVoteAndroid bridge.
                val popup = WebView(this@MainActivity)
                openingPopups += popup
                popup.settings.apply {
                    // Apple's sign-in is a script-driven page. It gets the
                    // WebView's own user agent.
                    javaScriptEnabled = true
                    domStorageEnabled = true
                }
                var signIn: AppleSignInWindow? = null
                // Gone before it became anything.
                fun discard() {
                    openingPopups -= popup
                    popup.destroy()
                }
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val url = request?.url
                        val window = signIn
                        if (window == null) {
                            if (isAppleSignInUrl(url) && isCueVoteUrl(webView.url)) {
                                openingPopups -= popup
                                signIn = AppleSignInWindow(this@MainActivity, popup).also { it.show() }
                                return false
                            }
                            this@MainActivity.openExternally(url)
                            discard()
                            return true
                        }
                        // Inside the sign-in, Apple's own pages only.
                        if (request?.isForMainFrame != true || isApplePage(url)) return false
                        this@MainActivity.openExternally(url)
                        return true
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                        super.onPageStarted(view, url, favicon)
                        signIn?.showAddress(url)
                    }

                    override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                        super.doUpdateVisitedHistory(view, url, isReload)
                        signIn?.updateBack()
                    }

                    // The popup shares the page's renderer. The main WebView
                    // restarts the screen; the popup just goes away.
                    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                        val open = signIn
                        if (open != null) open.close() else discard()
                        return true
                    }
                }
                popup.webChromeClient = object : WebChromeClient() {
                    // Apple's page closes itself once MusicKit has the result.
                    override fun onCloseWindow(window: WebView?) {
                        val open = signIn
                        if (open != null) open.close() else discard()
                    }
                }
                transport.webView = popup
                message.sendToTarget()
                return true
            }

            // Apple Music's full songs are DRM-protected (Widevine); without this
            // grant MusicKit gets no license and nothing but previews would play.
            // Granted to CueVote's own pages only, and nothing else is.
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val wanted = PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID
                if (isCueVoteUrl(request.origin) && request.resources.contains(wanted)) {
                    request.grant(arrayOf(wanted))
                } else {
                    request.deny()
                }
            }
        }

        // The bridge applies to documents loaded after this call.
        installBridge()

        // A recreated activity gets the WebView's history back, which opens
        // the page that was on screen. Without a usable history it opens that
        // page alone, else the lobby. Only a CueVote page qualifies.
        val restored = savedInstanceState?.getString(STATE_URL)?.takeIf { isCueVoteUrl(it) }
        currentUrl = restored
        val history = savedInstanceState?.getBundle(STATE_HISTORY)
        if (history == null || webView.restoreState(history) == null ||
            !isCueVoteUrl(webView.copyBackForwardList().currentItem?.url)
        ) {
            webView.loadUrl(restored ?: startUrl())
        }
        historyBack.isEnabled = canGoBackInApp()

        // The WebView goes underneath the offline and loading views, so they
        // cover the page when they are shown.
        container.addView(webView, 0)

        // 4. Create Floating Action Button (QR Scan)
        fab = FloatingActionButton(this)
        val fabParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT
        )
        // Bottom right, clear of the system bars through the container's padding.
        fabParams.gravity = Gravity.BOTTOM or Gravity.END
        val fabMargin = (16 * resources.displayMetrics.density).toInt()
        fabParams.setMargins(0, 0, fabMargin, fabMargin)
        fab.layoutParams = fabParams
        
        // Style the FAB
        fab.backgroundTintList = ColorStateList.valueOf(Color.parseColor("#FF8C00")) // Orange
        // Use custom QR Icon
        fab.setImageResource(R.drawable.ic_qr_code)
        // What screen readers say for the icon-only button.
        fab.contentDescription = getString(R.string.qr_scan)
        
        // Initially HIDDEN
        fab.visibility = android.view.View.GONE
        
        fab.setOnClickListener {
            startQRScan()
        }

        container.addView(fab)

        // Set Content View
        setContentView(container)
        
        onBackPressedDispatcher.addCallback(this, historyBack)

        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        reconnectHandler = android.os.Handler(mainLooper)
        networkCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                runOnUiThread {
                    // Without a renderer there is nothing to reconnect.
                    if (rendererGone) return@runOnUiThread
                    if (::webView.isInitialized && pageFailed) {
                        // The page never loaded, so there is nothing to reconnect:
                        // load it again, as the Retry button does, debounced too.
                        reconnectRunnable?.let { reconnectHandler?.removeCallbacks(it) }
                        val runnable = Runnable { if (pageFailed) retryLoad() }
                        reconnectRunnable = runnable
                        reconnectHandler?.postDelayed(runnable, 1000)
                    } else if (::webView.isInitialized) {
                        hideProblem()
                        webView.visibility = android.view.View.VISIBLE
                        // Only reconnect if we were actually offline, debounced
                        if (wasOffline) {
                            wasOffline = false
                            reconnectRunnable?.let { reconnectHandler?.removeCallbacks(it) }
                            val runnable = Runnable {
                                webView.evaluateJavascript("window.cuevoteReconnect && window.cuevoteReconnect()", null)
                            }
                            reconnectRunnable = runnable
                            reconnectHandler?.postDelayed(runnable, 1000)
                        }
                    }
                }
            }
            // Only when no other network has taken the place of the lost one:
            // that is what a callback for the default network hears. Asking
            // which one is active here can still name the one just lost.
            override fun onLost(network: Network) {
                runOnUiThread {
                    wasOffline = true
                    // After a lost renderer the view says so already.
                    if (!rendererGone) showProblem(R.string.offline_title)
                }
            }
        }
        cm.registerDefaultNetworkCallback(networkCallback!!)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        currentUrl?.let { outState.putString(STATE_URL, it) }
        // After a lost renderer the WebView is gone, and its history with it.
        if (::webView.isInitialized && !rendererGone) {
            val history = Bundle()
            if (webView.saveState(history) != null && bundleBytes(history) <= MAX_HISTORY_BYTES) {
                outState.putBundle(STATE_HISTORY, history)
            }
        }
    }

    private fun bundleBytes(bundle: Bundle): Int {
        val parcel = android.os.Parcel.obtain()
        return try {
            parcel.writeBundle(bundle)
            parcel.dataSize()
        } finally {
            parcel.recycle()
        }
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized && !rendererGone) {
            webView.onResume()
            webView.evaluateJavascript("window.cuevoteReconnect && window.cuevoteReconnect()", null)
            checkForEmptyPage()
            offerSharedLink()
        }
    }

    override fun onPause() {
        super.onPause()
        pageHandler.removeCallbacks(emptyPageCheck)
        if (::webView.isInitialized && !rendererGone) {
            webView.onPause()
        }
    }

    override fun onDestroy() {
        appleSignIn?.close()
        openingPopups.forEach { it.destroy() }
        openingPopups.clear()
        pageHandler.removeCallbacks(emptyPageCheck)
        reconnectRunnable?.let { reconnectHandler?.removeCallbacks(it) }
        reconnectHandler = null
        networkCallback?.let {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.unregisterNetworkCallback(it)
        }
        releaseWebView()
        super.onDestroy()
    }

    // The WebView goes with its activity. A change of font size, language or
    // display size recreates the activity with a new WebView; until destroy()
    // the old page went on running unseen, stayed in the channel as a second
    // listener and could play the music twice. Leaving the page closes its
    // WebSocket.
    private fun releaseWebView() {
        // After a lost renderer it is destroyed already.
        if (!::webView.isInitialized || rendererGone) return
        // Without the app's clients, about:blank is no foreign page to send
        // to the browser, and nothing answers the page any more.
        webView.webViewClient = object : WebViewClient() {
            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?) = true
        }
        webView.webChromeClient = null
        webView.stopLoading()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.loadUrl("about:blank")
        webView.destroy()
    }

    // Covers the page with what happened and the Retry button.
    private fun showProblem(@StringRes title: Int) {
        offlineView.findViewById<TextView>(R.id.offline_title).setText(title)
        // The icon stands for a missing connection.
        offlineView.findViewById<View>(R.id.offline_icon).visibility =
            if (title == R.string.offline_title) View.VISIBLE else View.GONE
        loadingView.visibility = View.GONE
        offlineView.visibility = View.VISIBLE
        updateQrButton()
    }

    private fun hideProblem() {
        offlineView.visibility = View.GONE
        updateQrButton()
    }

    // What the WebView holds instead of the page stays hidden.
    private fun pageDidNotLoad(@StringRes title: Int) {
        pageFailed = true
        webView.visibility = View.GONE
        showProblem(title)
    }

    private fun checkForEmptyPage() {
        emptyPageChecks = 0
        pageHandler.removeCallbacks(emptyPageCheck)
        pageHandler.post(emptyPageCheck)
    }

    private fun pageStaysEmpty() {
        if (recovery.pageStayedEmpty()) {
            loadingView.visibility = View.VISIBLE
            webView.reload()
        } else {
            pageDidNotLoad(R.string.page_stopped)
        }
    }

    // A link shared without a channel waits for the page (ShareActivity.kt),
    // which answers with takeShare. A page that does not listen yet asks by
    // itself as soon as it does (nativeBridge.js).
    private fun offerSharedLink() {
        if (shares.linkWaits()) webView.evaluateJavascript("window.cuevoteShareWaits && window.cuevoteShareWaits()", null)
    }

    private fun installBridge() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            val origins = devOrigin?.let { BRIDGE_ORIGINS + it } ?: BRIDGE_ORIGINS
            WebViewCompat.addWebMessageListener(webView, "CueVoteAndroid", origins) { _, message, sourceOrigin, isMainFrame, replyProxy ->
                // Called on the main thread. WebView already limits the origins.
                if (!isMainFrame || !isCueVoteUrl(sourceOrigin)) return@addWebMessageListener
                val data = message.data ?: return@addWebMessageListener
                val json = try { JSONObject(data) } catch (_: JSONException) { return@addWebMessageListener }
                when (json.optString("type")) {
                    "qrButton" -> showQrButton(json.optBoolean("show"))
                    "googleSignIn" -> googleSignIn.signIn(replyProxy, loginNonce(json))
                    "googleSignOut" -> googleSignIn.signOut()
                    "keepAwake" -> keepScreenOn(json.optBoolean("on"))
                    "shareChannel" -> shares.keepTicket(json.fields())
                    "takeShare" -> replyProxy.postMessage(
                        JSONObject().put("type", "shareText").put("text", shares.takeLink()).toString()
                    )
                }
            }
        } else {
            // Only WebView versions from before 2020 lack it. The page then
            // gets no bridge: no QR button, and no native Google sign-in.
            android.util.Log.w("CueVote", "WebView has no WEB_MESSAGE_LISTENER; the page gets no bridge")
        }
    }

    // The server's one-time nonce for the Google sign-in, if the page passed
    // one in its format (LoginNonce.kt). Without one the sign-in does not start.
    private fun loginNonce(json: JSONObject): String? = loginNonceOrNull(json.opt("nonce"))

    // While a channel is open the page asks to keep the screen on, as the
    // iOS app does; everywhere else the screen sleeps as usual.
    private fun keepScreenOn(on: Boolean) {
        if (on) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun showQrButton(show: Boolean) {
        qrWanted = show
        updateQrButton()
    }

    private fun updateQrButton() {
        if (!::fab.isInitialized) return
        // Only where a camera exists. The page asks without knowing the
        // hardware; withholding the button keeps camera-less devices (Android
        // TV, some tablets) from opening a scanner that cannot work. It belongs
        // to the page, so it goes while the offline view covers it.
        if (qrWanted && hasCamera && offlineView.visibility != View.VISIBLE) fab.show() else fab.hide()
    }

    private fun startQRScan() {
        // Defensive: the FAB is already withheld from camera-less devices (see
        // showQrButton), so this path should be unreachable there. If it
        // is somehow reached, no-op instead of opening the scanner against hardware that
        // does not exist. Deliberately silent: nobody can tap their way here.
        if (!hasCamera) {
            android.util.Log.w("CueVote", "QR scan requested on a device without a camera; ignoring")
            return
        }
        val scannerFragment = QRScannerBottomSheet()
        scannerFragment.show(supportFragmentManager, "QRScanner")
    }

    // Hand a URL to whatever app the system has for it.
    //
    // Restricted to schemes a web page may legitimately link to. Firing
    // ACTION_VIEW for anything at all would let a page in the WebView reach
    // arbitrary other apps by their custom scheme.
    internal fun openExternally(uri: android.net.Uri?) {
        if (uri == null) return
        when (uri.scheme?.lowercase()) {
            "http", "https", "mailto", "tel" -> {}
            else -> return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
        } catch (_: Exception) {
            // No app installed for it — silently drop.
        }
    }

    // QRScanListener Implementation
    override fun onScanComplete(url: String) {
        if (rendererGone) return
        // The scanner passes CueVote links only and shows its own hint for any
        // other code. Loads the app starts bypass shouldOverrideUrlLoading, so
        // the link is checked strictly here as well (see cueVoteLinkFromQr).
        val link = cueVoteLinkFromQr(url) ?: return
        // webView.loadUrl triggers a full page reload, which tears down the JS
        // context before the Lobby useEffect cleanup can call toggleQRButton(false).
        // Hide the FAB from Kotlin so it doesn't linger over the room view.
        showQrButton(false)
        webView.loadUrl(link)
    }

    override fun onScanCancelled() {
        // Handle cancellation if needed
    }

    // Removed onActivityResult as we don't use IntentIntegrator anymore
}

// Apple Music's sign-in, shown over CueVote in a window of its own: a bar with
// the address of the page and a close button, Apple's page underneath. The page
// is a popup of CueVote's WebView, so MusicKit gets its answer the regular way.
// Closing the window cancels the sign-in: the popup is destroyed, MusicKit sees
// its window closed and stops waiting.
internal class AppleSignInWindow(
    private val activity: MainActivity,
    private val popup: WebView,
) {
    private val dialog = ComponentDialog(activity, android.R.style.Theme_DeviceDefault_NoActionBar)
    private val address = TextView(activity)
    private var destroyed = false

    // Back walks Apple's pages first; with no page to go back to, the dialog's
    // own back handling closes it, with the system's predictive back preview.
    private val pageBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (popup.canGoBack()) popup.goBack() else isEnabled = false
        }
    }

    init {
        val density = activity.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()

        address.apply {
            setTextColor(Color.parseColor("#A3A3A3"))
            textSize = 14f
            gravity = Gravity.CENTER_VERTICAL
            isSingleLine = true
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        val close = ImageButton(activity).apply {
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            setBackgroundColor(Color.TRANSPARENT)
            // The system's word, localized in every language.
            contentDescription = activity.getString(android.R.string.cancel)
            setOnClickListener { dialog.dismiss() }
        }
        val bar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0A0A0A"))
            setPadding(dp(16), 0, dp(4), 0)
            addView(address, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
            addView(close, LinearLayout.LayoutParams(dp(48), dp(48)))
        }
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            // The bar's color, so the status bar area above it matches.
            setBackgroundColor(Color.parseColor("#0A0A0A"))
            addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)))
            addView(popup, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        dialog.setContentView(root)
        dialog.window?.let { window ->
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            WindowCompat.enableEdgeToEdge(window)
            WindowCompat.getInsetsController(window, root).apply {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }
        keepClearOfSystemBars(root)

        dialog.onBackPressedDispatcher.addCallback(dialog, pageBack)
        dialog.setOnDismissListener {
            if (activity.appleSignIn === this) activity.appleSignIn = null
            destroyPopup()
        }
    }

    fun show() {
        if (activity.isFinishing || activity.isDestroyed) {
            destroyPopup()
            return
        }
        activity.appleSignIn?.close()
        activity.appleSignIn = this
        dialog.show()
    }

    fun showAddress(url: String?) {
        address.text = try { android.net.Uri.parse(url).host } catch (_: Exception) { null } ?: ""
    }

    fun updateBack() {
        pageBack.isEnabled = popup.canGoBack()
    }

    // The popup goes at once, not only when the dismiss listener runs later:
    // the activity may be on its way out.
    fun close() {
        if (dialog.isShowing) dialog.dismiss()
        destroyPopup()
    }

    private fun destroyPopup() {
        if (destroyed) return
        destroyed = true
        (popup.parent as? ViewGroup)?.removeView(popup)
        popup.stopLoading()
        popup.destroy()
    }
}
