package com.cuevote.wrapper

// The server's one-time nonce for the Google sign-in: URL-safe base64 of
// fixed length (cuevote-server/login-nonce.js). Anything else the page passes,
// a number or an empty string included, is no nonce.
private val LOGIN_NONCE = Regex("[A-Za-z0-9_-]{16,128}")

internal fun loginNonceOrNull(value: Any?): String? =
    (value as? String)?.takeIf { LOGIN_NONCE.matches(it) }
