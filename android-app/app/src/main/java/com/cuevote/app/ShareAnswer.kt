package com.cuevote.app

// What became of a shared video, by the server's codes (share-endpoint.js).
internal enum class ShareCode(val key: String) {
    QUEUED("queued"),
    WAITING("waiting"),
    REFUSED("refused"),
    TOO_SOON("tooSoon"),
    NO_LINK("noLink"),
    OFFLINE("offline"),

    // The ticket does not count any more, or there is none: CueVote opens.
    VOID("void"),

    // Not an answer: what to say while there is none yet.
    SENDING("sending"),
}

internal data class ShareAnswer(
    val code: ShareCode,
    val title: String? = null,
    val channel: String? = null,
    val reason: String? = null,
    val minutes: Int? = null,
)

private val REASON = Regex("[A-Z_]{1,40}")

// Reads the server's answer. `channel` is the name that came with the ticket,
// for the answers that name none. What the app does not know, such as the error
// page of a proxy, counts as not reached.
internal fun shareAnswer(status: Int, body: Map<String, Any?>, channel: String): ShareAnswer {
    val code = when {
        // By its status alone: HttpURLConnection may keep the body of a 401.
        status == 401 -> ShareCode.VOID
        else -> ShareCode.entries.find { it.key == body["code"] && it != ShareCode.SENDING } ?: ShareCode.OFFLINE
    }
    return ShareAnswer(
        code,
        title = body["title"] as? String,
        channel = body["channel"] as? String ?: channel,
        reason = (body["reason"] as? String)?.takeIf { code == ShareCode.REFUSED && REASON.matches(it) },
        minutes = body["minutes"] as? Int,
    )
}

private val PLACEHOLDER = Regex("""\{(title|channel|minutes)\}""")

// Since Android 12 a toast has two lines and cuts off the rest. A long title
// makes way, so that the end of the sentence stays readable.
private const val TOAST_LENGTH = 70
private const val MIN_TITLE = 20
private const val MAX_CHANNEL_NAME = 24

// The sentence for an answer: the page's for the reason of a refusal, else the
// page's for the code, else the app's own. One that asks for something the
// answer does not have is passed over.
internal fun shareSentence(answer: ShareAnswer, texts: Map<String, String>, own: String): String {
    val known = mapOf("title" to answer.title, "channel" to answer.channel, "minutes" to answer.minutes?.toString())
    val sentence = listOfNotNull(answer.reason?.let { texts[it] }, texts[answer.code.key])
        .firstOrNull { text -> PLACEHOLDER.findAll(text).all { known[it.groupValues[1]] != null } }
        ?: own

    val channel = shortened(asOneLine(answer.channel), MAX_CHANNEL_NAME)
    val withoutTitle = PLACEHOLDER.replace(sentence) { if (it.groupValues[1] == "channel") channel else "" }
    val title = shortened(asOneLine(answer.title), maxOf(TOAST_LENGTH - withoutTitle.length, MIN_TITLE))

    // All in one go: a title may itself contain "{channel}". The two marks keep
    // the direction of a name to the name, so that an English title leaves a
    // Hebrew sentence in order.
    return PLACEHOLDER.replace(sentence) {
        when (it.groupValues[1]) {
            "title" -> "\u2068$title\u2069"
            "channel" -> "\u2068$channel\u2069"
            else -> asOneLine(known["minutes"])
        }
    }
}

// A title is somebody else's text. Line breaks, and characters that turn the
// direction of writing around, would reach into the rest of the sentence.
private val NOT_IN_A_LINE = Regex("""[\s\p{Cc}\u202A-\u202E\u2066-\u2069]+""")

private fun asOneLine(name: String?): String = name.orEmpty().replace(NOT_IN_A_LINE, " ").trim().ifEmpty { "…" }

private fun shortened(name: String, max: Int): String {
    if (name.length <= max) return name
    val start = name.take(max - 1)
    // Not in the middle of an emoji.
    return (if (start.last().isHighSurrogate()) start.dropLast(1) else start).trimEnd() + "…"
}
