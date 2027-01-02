package com.cuevote.app

import org.junit.Assert.assertEquals
import org.junit.Test

class PageRecoveryTest {
    private var time = 5_000L
    private val recovery = PageRecovery { time }

    @Test
    fun startsAgainOnceWhenTheRendererIsGone() {
        assertEquals(true, recovery.rendererGone())
        time += 5_000
        assertEquals(false, recovery.rendererGone())
        // Retry, and it goes at once: Retry, not a loop.
        time += 20_000
        assertEquals(false, recovery.rendererGone())
        time += PageRecovery.RETRY_WINDOW_MS
        assertEquals(true, recovery.rendererGone())
    }

    @Test
    fun loadsAnEmptyPageAgainOnceHoweverLongItTakes() {
        assertEquals(true, recovery.pageStayedEmpty())
        time += 10 * PageRecovery.RETRY_WINDOW_MS
        assertEquals(false, recovery.pageStayedEmpty())
        assertEquals(false, recovery.pageStayedEmpty())
        recovery.pageDrew()
        assertEquals(true, recovery.pageStayedEmpty())
    }

    @Test
    fun keepsTheTwoApart() {
        assertEquals(true, recovery.pageStayedEmpty())
        assertEquals(true, recovery.rendererGone())
        recovery.pageDrew()
        assertEquals(false, recovery.rendererGone())
    }
}
