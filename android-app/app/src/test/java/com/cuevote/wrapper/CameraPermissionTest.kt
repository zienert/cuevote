package com.cuevote.wrapper

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraPermissionTest {

    @Test
    fun firstPromptClosedWithBackIsNotFinal() {
        // Nobody has decided yet: the next tap asks again.
        assertFalse(cameraBlockedForGood(systemWouldAskAgain = false, refusedBefore = false))
    }

    @Test
    fun firstNoIsNotFinal() {
        assertFalse(cameraBlockedForGood(systemWouldAskAgain = true, refusedBefore = false))
        assertFalse(cameraBlockedForGood(systemWouldAskAgain = true, refusedBefore = true))
    }

    @Test
    fun aNoAfterAnEarlierNoIsFinal() {
        // The system stops asking after the second "Don't allow".
        assertTrue(cameraBlockedForGood(systemWouldAskAgain = false, refusedBefore = true))
    }
}
