package com.cuevote.wrapper

// A QR code is text anyone can print. Only plain https://cuevote.com links pass:
// no user info, no port, no backslash, nothing two URL parsers could read
// differently. Older Android versions split "\" and "@" unlike Chromium, so
// "https://evil.example\@cuevote.com/" looked like CueVote to android.net.Uri
// and loaded evil.example in the WebView (APP-04).
private val QR_LINK = Regex("""https://(www\.)?cuevote\.com(/[^\s\\@]*)?""", RegexOption.IGNORE_CASE)

// The link to load for a scanned text, rebuilt from the checked parts, or null.
internal fun cueVoteLinkFromQr(text: String): String? {
    val match = QR_LINK.matchEntire(text.trim()) ?: return null
    val host = if (match.groupValues[1].isEmpty()) "cuevote.com" else "www.cuevote.com"
    return "https://$host${match.groupValues[2]}"
}
