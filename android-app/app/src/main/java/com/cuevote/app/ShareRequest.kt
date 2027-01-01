package com.cuevote.app

import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull

// The server gives up on a share after 20 seconds and says so.
private const val TIME_LIMIT_MS = 25_000L
private const val CONNECT_TIMEOUT_MS = 10_000

// The server takes no longer text.
private const val MAX_LINK = 1000

// Ends where no address goes on: not every language puts a space behind one.
private val LINK = Regex("""https?://[a-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+""", RegexOption.IGNORE_CASE)

// The first web address in what another app shares, or null without one. It is
// all that is sent or kept: people share whole messages by mistake, and the
// rest of one has no business on a server.
internal fun linkIn(shared: CharSequence?): String? = shared?.let { LINK.find(it) }?.value?.take(MAX_LINK)

internal class HttpAnswer(val status: Int, val body: String)

// Posts JSON, once. When a connection breaks off before the answer,
// HttpURLConnection sends the request again by itself, and a video would be in
// the channel twice. It does not do that with a body of a fixed length, because
// it keeps no copy of one.
internal fun postJson(url: String, json: String): HttpAnswer {
    val body = json.toByteArray()
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
        connection.requestMethod = "POST"
        connection.connectTimeout = CONNECT_TIMEOUT_MS
        connection.readTimeout = TIME_LIMIT_MS.toInt()
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.doOutput = true
        connection.setFixedLengthStreamingMode(body.size)
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body) }
        val status = connection.responseCode
        val answer = if (status < 400) connection.inputStream else connection.errorStream
        return HttpAnswer(status, answer?.bufferedReader()?.use { it.readText() }.orEmpty())
    } finally {
        connection.disconnect()
    }
}

// Lets each share go out once. It outlives the activity: Android creates that
// anew when the phone is turned, and a double tap in the share sheet starts it
// a second time. Both find the share that is under way and wait for its answer.
internal class ShareSender(
    private val scope: CoroutineScope,
    private val now: () -> Long,
    private val timeLimit: Long = TIME_LIMIT_MS,
) {
    private class Share(val ticket: String?, val link: String, val sentAt: Long, val answer: Deferred<ShareAnswer>)

    private var last: Share? = null

    // `request` may block, it runs off the main thread.
    fun send(ticket: ShareTicket?, link: String, request: () -> ShareAnswer): Deferred<ShareAnswer> {
        last?.takeIf { it.ticket == ticket?.value && it.link == link }?.let {
            if (it.answer.isActive || now() - it.sentAt < DOUBLE_TAP_MS) return it.answer
        }
        // In the same scope as the wait and not inside it. The wait would
        // otherwise last as long as the request, beyond the limit.
        val asked = scope.async(Dispatchers.IO) { request() }
        val answer = scope.async {
            withTimeoutOrNull(timeLimit) { asked.await() } ?: ShareAnswer(ShareCode.OFFLINE, channel = ticket?.channel)
        }
        last = Share(ticket?.value, link, now(), answer)
        return answer
    }

    companion object {
        // A person who means it takes longer to share the same thing again.
        const val DOUBLE_TAP_MS = 2_000L
    }
}
