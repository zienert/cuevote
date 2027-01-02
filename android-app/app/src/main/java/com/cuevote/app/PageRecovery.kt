package com.cuevote.app

// What to do when the page is lost: its renderer is gone, or it stayed empty.
// It starts again once; then the offline view waits for Retry instead of
// starting the page without end.
internal class PageRecovery(private val now: () -> Long = { android.os.SystemClock.elapsedRealtime() }) {
    private var lastRendererLoss: Long? = null
    private var emptyPageLoadedAgain = false

    // Whether to start the page again after its renderer crashed, or Android
    // ended it to free memory. Gone again within a minute, it would go on so.
    fun rendererGone(): Boolean {
        val time = now()
        val before = lastRendererLoss
        lastRendererLoss = time
        return before == null || time - before >= RETRY_WINDOW_MS
    }

    // Whether to load a page again that stayed empty. No time counts here: on
    // a slow connection one load can take longer than any window.
    fun pageStayedEmpty(): Boolean {
        val again = !emptyPageLoadedAgain
        emptyPageLoadedAgain = true
        return again
    }

    // The web app has drawn its page.
    fun pageDrew() {
        emptyPageLoadedAgain = false
    }

    companion object {
        const val RETRY_WINDOW_MS = 60_000L
    }
}
