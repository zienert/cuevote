package com.cuevote.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShareTicketTest {
    private val now = 1_800_000_000_000L
    private val hour = 60 * 60 * 1000L

    // 32 random bytes in base64url, as cuevote-server/share-tickets.js gives them out.
    private val value = "q3Zx-9_aB0cDeFgHiJkLmNoPqRsTuVwXyZ012345678"
    private val message = mapOf("type" to "shareChannel", "ticket" to value, "channel" to "Party", "expiresAt" to now + 12 * hour)

    @Test
    fun takesThePagesTicket() {
        val ticket = shareTicketOrNull(message, now)
        assertEquals(value, ticket?.value)
        assertEquals("Party", ticket?.channel)
        assertEquals(now + 12 * hour, ticket?.expiresAt)
        assertEquals("P", shareTicketOrNull(message + ("channel" to "P"), now)?.channel)
        assertEquals("é".repeat(100), shareTicketOrNull(message + ("channel" to "é".repeat(100)), now)?.channel)
    }

    @Test
    fun takesNothingThatBreaksTheLimits() {
        listOf(
            // What the page sends when it has left the channel.
            mapOf("type" to "shareChannel"),
            message - "ticket",
            message - "channel",
            message - "expiresAt",
            message + ("ticket" to value.dropLast(1)),
            message + ("ticket" to value + "a"),
            message + ("ticket" to value.dropLast(1) + "="),
            message + ("ticket" to value + "\n"),
            message + ("ticket" to 1234567890123456789L),
            message + ("channel" to ""),
            message + ("channel" to "a".repeat(101)),
            message + ("channel" to 7),
            message + ("expiresAt" to "${now + hour}"),
            message + ("expiresAt" to true),
            message + ("expiresAt" to null),
        ).forEach { assertNull(it.toString(), shareTicketOrNull(it, now)) }
    }

    @Test
    fun anExpiredTicketCountsAsNone() {
        assertEquals(value, shareTicketOrNull(message, now + 12 * hour - 1)?.value)
        assertNull(shareTicketOrNull(message, now + 12 * hour))
        assertNull(shareTicketOrNull(message + ("expiresAt" to 0), now))
    }

    @Test
    fun noTicketLastsLongerThanTwelveHours() {
        listOf(now + 13 * hour, Long.MAX_VALUE, 1e300).forEach {
            assertEquals(now + 12 * hour, shareTicketOrNull(message + ("expiresAt" to it), now)?.expiresAt)
        }
    }

    @Test
    fun keepsTheSentencesForCodesAndReasons() {
        val texts = mapOf(
            "queued" to "“{title}” ist jetzt im Kanal {channel}.",
            "noChannel" to "a".repeat(200),
            "VIDEO_TOO_LONG" to "Höchstens {minutes} Minuten.",
            "R".repeat(40) to "A reason",
        )
        assertEquals(texts, shareTexts(texts))
    }

    @Test
    fun leavesOutWhatBreaksTheLimitsAndKeepsTheRest() {
        val texts = mapOf(
            "queued" to "a".repeat(201),
            "waiting" to "  ",
            "refused" to 7,
            "tooSoon" to null,
            "other" to "No such code",
            "video_too_long" to "Small letters",
            "VIDEO-TOO-LONG" to "No such sign",
            "R".repeat(41) to "Too long a name",
            "" to "No name",
            7 to "No name either",
            "offline" to "Kein Netz",
        )
        assertEquals(mapOf("offline" to "Kein Netz"), shareTexts(texts))
        listOf(null, "queued", listOf("queued"), emptyMap<String, String>()).forEach {
            assertEquals(emptyMap<String, String>(), shareTexts(it))
        }
    }

    @Test
    fun keepsFortySentencesAtMost() {
        val letters = ('A'..'Z').toList()
        val reasons = letters.flatMap { a -> letters.map { b -> "$a$b" } }.take(60)
        assertEquals(reasons.take(40), shareTexts(mapOf("nonsense" to "x") + reasons.associateWith { "Because" }).keys.toList())
    }
}
