package com.cuevote.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareAnswerTest {

    private fun read(status: Int, vararg body: Pair<String, Any?>) = shareAnswer(status, mapOf(*body), "Party")

    // Without the two marks around a name, which nobody sees.
    private fun seen(sentence: String) = sentence.replace("\u2068", "").replace("\u2069", "")

    @Test
    fun readsTheServersAnswers() {
        assertEquals(
            ShareAnswer(ShareCode.QUEUED, title = "Song", channel = "New name"),
            read(200, "ok" to true, "code" to "queued", "title" to "Song", "channel" to "New name"),
        )
        assertEquals(ShareCode.WAITING, read(200, "ok" to true, "code" to "waiting", "title" to "Song").code)
        assertEquals(ShareCode.VOID, read(401, "ok" to false, "code" to "void").code)
        assertEquals(ShareCode.NO_LINK, read(422, "ok" to false, "code" to "noLink").code)
        assertEquals(ShareCode.TOO_SOON, read(429, "ok" to false, "code" to "tooSoon", "retryAfter" to 4).code)
        assertEquals(ShareCode.OFFLINE, read(503, "ok" to false, "code" to "offline").code)
        assertEquals(
            ShareAnswer(ShareCode.REFUSED, channel = "Party", reason = "VIDEO_TOO_LONG", minutes = 10),
            read(422, "ok" to false, "code" to "refused", "reason" to "VIDEO_TOO_LONG", "minutes" to 10),
        )
    }

    @Test
    fun anAnswerItDoesNotKnowCountsAsNotReached() {
        // A 401 needs no body, others without a code are not CueVote's own.
        assertEquals(ShareCode.VOID, read(401).code)
        listOf(400, 404, 413, 502, 200, 301, -1).forEach { assertEquals("$it", ShareCode.OFFLINE, read(it).code) }
        listOf("played", "sending", "QUEUED", "", 1, null).forEach {
            assertEquals("$it", ShareCode.OFFLINE, read(200, "code" to it).code)
        }
        assertEquals("Party", read(502).channel)
    }

    @Test
    fun takesOnlyAReasonAndMinutesAsAgreed() {
        listOf("video_too_long", "A".repeat(41), "", "TOO LONG", 7, null).forEach {
            assertEquals("$it", null, read(422, "code" to "refused", "reason" to it).reason)
        }
        assertEquals(null, read(200, "code" to "queued", "reason" to "VIDEO_TOO_LONG").reason)
        listOf("10", 2.5, null).forEach { assertEquals("$it", null, read(422, "code" to "refused", "minutes" to it).minutes) }
    }

    @Test
    fun saysTheReasonElseTheRefusalElseTheAppsOwnSentence() {
        val answer = ShareAnswer(ShareCode.REFUSED, channel = "Party", reason = "VIDEO_TOO_LONG", minutes = 10)
        val reason = "VIDEO_TOO_LONG" to "Höchstens {minutes} Minuten."
        val refused = "refused" to "Der Kanal {channel} nimmt es nicht an."
        val own = "{channel} says no."
        assertEquals("Höchstens 10 Minuten.", seen(shareSentence(answer, mapOf(reason, refused), own)))
        assertEquals("Der Kanal Party nimmt es nicht an.", seen(shareSentence(answer, mapOf(refused), own)))
        assertEquals("Party says no.", seen(shareSentence(answer, emptyMap(), own)))
        // A sentence with a gap is none.
        assertEquals(
            "Der Kanal Party nimmt es nicht an.",
            seen(shareSentence(answer.copy(minutes = null), mapOf(reason, refused), own)),
        )
        assertEquals(
            "Party says no.",
            seen(shareSentence(answer.copy(reason = null), mapOf("refused" to "“{title}” geht nicht."), own)),
        )
        // The reason's sentence is for a refusal only.
        assertEquals(
            "“Song” is in.",
            seen(shareSentence(ShareAnswer(ShareCode.QUEUED, "Song", "Party"), mapOf(reason, "queued" to "“{title}” is in."), own)),
        )
    }

    @Test
    fun putsNamesInAsTheyAre() {
        fun queued(title: String?, channel: String? = "Party") =
            shareSentence(ShareAnswer(ShareCode.QUEUED, title, channel), emptyMap(), "“{title}” is in {channel}.")

        assertEquals("“$1 \\ %s {channel}” is in {title}.", seen(queued("$1 \\ %s {channel}", "{title}")))
        // Each name between its marks, whatever its own direction is.
        assertEquals("“\u2068Song\u2069” is in \u2068Party\u2069.", queued("Song"))
        assertEquals("“\u2068a b c\u2069” is in \u2068Party\u2069.", queued(" a\r\n\tb\u202E\u2069c\u0000"))
        // The server always names both. Without a name the sentence still holds.
        assertEquals("“…” is in ….", seen(queued(null, null)))
        assertEquals("“…” is in ….", seen(queued("\n", " ")))
    }

    @Test
    fun aLongTitleLeavesRoomForTheEndOfTheSentence() {
        val title = "Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)"
        fun waiting(title: String, channel: String) = seen(
            shareSentence(
                ShareAnswer(ShareCode.WAITING, title, channel),
                mapOf("waiting" to "„{title}“ wartet im Kanal {channel} auf den Host."),
                "",
            )
        )
        assertEquals("„Rick Astley - Never Gonna Give…“ wartet im Kanal Party auf den Host.", waiting(title, "Party"))
        assertEquals("„Short“ wartet im Kanal Party auf den Host.", waiting("Short", "Party"))
        assertEquals(
            "„Rick Astley - Never…“ wartet im Kanal A channel with a name t… auf den Host.",
            waiting(title, "A channel with a name that goes on and on"),
        )
        assertTrue(waiting(title, "x".repeat(100)).length <= 82)
    }

    @Test
    fun cutsNoEmojiInHalf() {
        val title = "a" + "😀".repeat(50)
        (1..4).forEach { more ->
            val sentence = shareSentence(ShareAnswer(ShareCode.QUEUED, title, "Party"), emptyMap(), "{title}" + "x".repeat(40 + more))
            val shown = sentence.substringAfter("\u2068").substringBefore("…")
            assertFalse(sentence, shown.last().isHighSurrogate())
            assertTrue(sentence, title.startsWith(shown))
        }
    }
}
