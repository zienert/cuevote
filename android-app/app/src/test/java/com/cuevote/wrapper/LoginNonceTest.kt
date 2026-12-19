package com.cuevote.wrapper

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LoginNonceTest {

    @Test
    fun acceptsTheServersNonce() {
        // 42 bytes (random part, expiry, HMAC) in base64url, as
        // cuevote-server/login-nonce.js issues them.
        val nonce = "BwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8w"
        assertEquals(nonce, loginNonceOrNull(nonce))
        assertEquals("a".repeat(16), loginNonceOrNull("a".repeat(16)))
        assertEquals("a".repeat(128), loginNonceOrNull("a".repeat(128)))
    }

    @Test
    fun rejectsAnythingElse() {
        listOf<Any?>(
            null,
            "",
            "short",
            "a".repeat(15),
            "a".repeat(129),
            "q3Zx+9/aB0cDeFgHiJkLmNoPqRsTuVwX",
            "q3Zx-9_aB0cDeFgHiJkLmNoPqRsTuVw=",
            " q3Zx-9_aB0cDeFgHiJkLmNoPqRsTuVwX",
            "q3Zx-9_aB0cDeFgHiJkLmNoPqRsTuVwX\n",
            1234567890123456789L,
            true,
        ).forEach { assertNull(it.toString(), loginNonceOrNull(it)) }
    }
}
