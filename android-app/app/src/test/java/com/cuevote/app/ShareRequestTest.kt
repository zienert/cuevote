package com.cuevote.app

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareRequestTest {
    private val link = "https://youtu.be/dQw4w9WgXcQ?si=abc"
    private val ticket = ShareTicket("q3Zx-9_aB0cDeFgHiJkLmNoPqRsTuVwXyZ012345678", "Party", Long.MAX_VALUE)

    @Test
    fun takesOnlyTheLinkOutOfWhatIsShared() {
        listOf(
            link,
            "Listen to $link and tell me what you think",
            "Rick Astley - Never Gonna Give You Up\n$link",
            "$link\nSent from my phone",
            "  $link\t",
            // Spaces that are none in ASCII.
            "$link\u00a0(4K)",
            "$link\u3000(4K)",
            // Languages that put no space behind a link.
            "这个视频很好看$link，复制后打开",
            "この動画見て$link。",
            // Of two, the first.
            "$link https://youtu.be/9bZkp7q19f0",
            "What does https:// mean? $link",
        ).forEach { assertEquals(link, linkIn(it)) }
        assertEquals("HTTP://EXAMPLE.COM/A", linkIn(StringBuilder("See HTTP://EXAMPLE.COM/A")))
        // What a sentence puts behind a link is for the server to cut.
        assertEquals("$link).", linkIn("(See $link)."))
    }

    @Test
    fun findsNoLinkWhereThereIsNone() {
        listOf(null, "", " \n\t", "Milk, eggs, bread", "youtu.be/dQw4w9WgXcQ", "What is https://", "ftp://example.com/a")
            .forEach { assertNull(it, linkIn(it)) }
    }

    @Test
    fun cutsALinkToWhatTheServerTakes() {
        val long = "$link&a=" + "b".repeat(3000)
        assertEquals(long.take(1000), linkIn("Look: $long"))
    }

    // A server that answers every request with these bytes, or with none, and
    // keeps what it was sent.
    private class Server(private val answer: String?) : AutoCloseable {
        private val socket = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
        val requests = CopyOnWriteArrayList<String>()
        val url = "http://127.0.0.1:${socket.localPort}/api/share"

        init {
            thread(isDaemon = true) {
                while (true) {
                    val client = try { socket.accept() } catch (_: IOException) { return@thread }
                    client.use {
                        val input = it.getInputStream()
                        val head = StringBuilder()
                        while (!head.endsWith("\r\n\r\n")) head.append(input.read().also { byte -> if (byte < 0) return@use }.toChar())
                        val length = Regex("(?i)content-length: (\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                        requests += head.toString() + input.readNBytes(length).decodeToString()
                        if (answer != null) it.getOutputStream().write(answer.toByteArray())
                    }
                }
            }
        }

        override fun close() = socket.close()
    }

    private fun http(status: String, body: String, header: String = "") =
        "HTTP/1.1 $status\r\n${header}Content-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body"

    @Test
    fun postsJsonAndReadsTheAnswer() {
        Server(http("200 OK", """{"title":"Für Elise"}""")).use { server ->
            val answer = postJson(server.url, """{"text":"Grüße 😀"}""")
            assertEquals(200, answer.status)
            assertEquals("""{"title":"Für Elise"}""", answer.body)
            val request = server.requests.single()
            assertTrue(request, request.startsWith("POST /api/share HTTP/1.1\r\n"))
            assertTrue(request, request.contains("Content-Type: application/json\r\n"))
            assertTrue(request, request.endsWith("""{"text":"Grüße 😀"}"""))
        }
    }

    @Test
    fun readsARefusalToo() {
        listOf("422 Unprocessable Entity", "429 Too Many Requests", "503 Service Unavailable").forEach { status ->
            Server(http(status, """{"ok":false}""")).use { server ->
                val answer = postJson(server.url, "{}")
                assertEquals(status.take(3).toInt(), answer.status)
                assertEquals("""{"ok":false}""", answer.body)
            }
        }
        Server(http("401 Unauthorized", """{"ok":false,"code":"void"}""")).use { server ->
            assertEquals(401, postJson(server.url, "{}").status)
        }
    }

    // The server may have put the video into the channel all the same.
    @Test
    fun aLostAnswerDoesNotSendTheRequestAgain() {
        Server(answer = null).use { server ->
            assertThrows(IOException::class.java) { postJson(server.url, "{}") }
            assertEquals(1, server.requests.size)
        }
    }

    @Test
    fun followsNoRedirect() {
        Server(http("302 Found", "", "Location: https://evil.example/\r\n")).use { server ->
            assertEquals(302, postJson(server.url, "{}").status)
            assertEquals(1, server.requests.size)
        }
    }

    @Test
    fun aShareGoesOutOnceWhileItIsUnderWay() = runBlocking {
        val sent = AtomicInteger()
        val arrived = CountDownLatch(1)
        val sender = ShareSender(this, now = { 0 })
        fun share(): Deferred<ShareAnswer> = sender.send(ticket, link) {
            arrived.await(5, TimeUnit.SECONDS)
            ShareAnswer(ShareCode.QUEUED, "Song ${sent.incrementAndGet()}", "Party")
        }
        val first = share()
        // The phone was turned, or the share sheet tapped twice.
        assertSame(first, share())
        arrived.countDown()
        assertEquals("Song 1", first.await().title)
        assertEquals(1, sent.get())
    }

    @Test
    fun aDoubleTapIsOneShareAndALaterOneIsNew() = runBlocking {
        var time = 50_000L
        val sent = AtomicInteger()
        val sender = ShareSender(this, now = { time })
        suspend fun share(ticket: ShareTicket?, link: String) =
            sender.send(ticket, link) { ShareAnswer(ShareCode.QUEUED, "${sent.incrementAndGet()}") }.await().title

        assertEquals("1", share(ticket, link))
        time += ShareSender.DOUBLE_TAP_MS - 1
        assertEquals("1", share(ticket, link))
        time += 1
        assertEquals("2", share(ticket, link))
        // Another video, or the same one in another channel, or in none.
        assertEquals("3", share(ticket, "$link&t=1"))
        assertEquals("4", share(ShareTicket("x".repeat(43), "Other", Long.MAX_VALUE), "$link&t=1"))
        assertEquals("5", share(null, "$link&t=1"))
        assertEquals("5", share(null, "$link&t=1"))
    }

    @Test
    fun theWaitEndsHoweverLongTheRequestTakes() = runBlocking {
        val never = CountDownLatch(1)
        val sender = ShareSender(this, now = { 0 }, timeLimit = 50)
        val answer = sender.send(ticket, link) {
            never.await(5, TimeUnit.SECONDS)
            ShareAnswer(ShareCode.QUEUED)
        }
        assertEquals(ShareAnswer(ShareCode.OFFLINE, channel = "Party"), answer.await())
        never.countDown()
    }
}
