package com.cuevote.wrapper

import java.net.URI
import java.net.URISyntaxException

// Debug builds can open a web client that runs on the development machine
// instead of cuevote.com, to test the app against a local server:
//
//   adb shell am start -n com.cuevote.wrapper/.MainActivity --es devUrl http://10.0.2.2:5173
//
// MainActivity reads the extra in debug builds only; release builds never do.
// Only the emulator's address for the development machine and localhost (a
// device with `adb reverse`) qualify, so the extra cannot point a debug build
// at a server on the network and have its pages treated as CueVote's.
private val DEV_HOSTS = setOf("10.0.2.2", "localhost", "127.0.0.1")

// The origin of a development URL, such as "http://10.0.2.2:5173", or null.
internal fun devOriginOf(url: String?): String? {
    if (url.isNullOrBlank()) return null
    val uri = try { URI(url.trim()) } catch (_: URISyntaxException) { return null }
    val scheme = uri.scheme?.lowercase()
    if (scheme != "http" && scheme != "https") return null
    if (uri.rawUserInfo != null) return null
    val host = uri.host?.lowercase() ?: return null
    if (host !in DEV_HOSTS) return null
    val port = if (uri.port == -1) "" else ":${uri.port}"
    return "$scheme://$host$port"
}
