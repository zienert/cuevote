package com.cuevote.app

// The ticket for the share target (ShareActivity.kt). While the page shows a
// channel it passes one to the app. Whoever holds it can suggest videos into
// this one channel as this person, and nothing else (share-tickets.js on the
// server).
internal class ShareTicket(val value: String, val channel: String, val expiresAt: Long)

private val TICKET = Regex("[A-Za-z0-9_-]{43}")
private const val MAX_CHANNEL = 100
private const val MAX_AGE_MS = 12 * 60 * 60 * 1000L

// The ticket in the fields of a message from the page, or as ShareStore kept
// them. null when a field is not as agreed, and once its time is over. The
// phone's clock can be behind the server's, so the app counts the twelve hours
// that a ticket may last for itself, too.
internal fun shareTicketOrNull(fields: Map<String, Any?>, now: Long): ShareTicket? {
    val value = (fields["ticket"] as? String)?.takeIf { TICKET.matches(it) } ?: return null
    val channel = (fields["channel"] as? String)?.takeIf { it.length in 1..MAX_CHANNEL } ?: return null
    val expiresAt = (fields["expiresAt"] as? Number)?.toLong()?.takeIf { it > now } ?: return null
    return ShareTicket(value, channel, minOf(expiresAt, now + MAX_AGE_MS))
}

// The answers' codes, and the reasons of a refusal.
private val TEXT_KEY = Regex("sending|queued|waiting|refused|tooSoon|noLink|offline|noChannel|[A-Z_]{1,40}")
private const val MAX_TEXTS = 40
private const val MAX_TEXT = 200

// The sentences that the page passes along in the person's language. One that
// breaks the limits is left out, the others count.
internal fun shareTexts(texts: Any?): Map<String, String> {
    val passed = texts as? Map<*, *> ?: return emptyMap()
    return buildMap {
        for ((key, text) in passed) {
            if (size == MAX_TEXTS) break
            if (key !is String || !TEXT_KEY.matches(key)) continue
            if (text is String && text.isNotBlank() && text.length <= MAX_TEXT) put(key, text)
        }
    }
}
