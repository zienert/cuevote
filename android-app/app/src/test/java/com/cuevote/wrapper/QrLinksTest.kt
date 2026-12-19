package com.cuevote.wrapper

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QrLinksTest {

    @Test
    fun acceptsCueVoteLinks() {
        assertEquals("https://cuevote.com", cueVoteLinkFromQr("https://cuevote.com"))
        assertEquals("https://cuevote.com/", cueVoteLinkFromQr("https://cuevote.com/"))
        assertEquals("https://cuevote.com/party-room", cueVoteLinkFromQr("https://cuevote.com/party-room"))
        assertEquals("https://www.cuevote.com/a?b=c#d", cueVoteLinkFromQr("https://www.cuevote.com/a?b=c#d"))
        assertEquals("https://cuevote.com/r", cueVoteLinkFromQr("  https://cuevote.com/r\n"))
        assertEquals("https://cuevote.com/Room", cueVoteLinkFromQr("HTTPS://CueVote.com/Room"))
    }

    @Test
    fun rejectsForeignAndAmbiguousLinks() {
        listOf(
            "https://evil.example\\@cuevote.com/",
            "https://cuevote.com\\@evil.example/",
            "https://cuevote.com@evil.example/",
            "https://user@cuevote.com/",
            "https://cuevote.com.evil.example/",
            "https://evil.example/https://cuevote.com",
            "https://cuevote.com:8443/",
            "https://cuevote.com#x",
            "https://cuevote.com?x=1",
            "https://cuevote.com/a b",
            "https://cuevote.com/a\\b",
            "https://cuevote.com/a@b",
            "http://cuevote.com/",
            "javascript:alert(1)//https://cuevote.com/",
            "https://sub.cuevote.com/",
            "cuevote.com/room",
            "",
        ).forEach { assertNull(it, cueVoteLinkFromQr(it)) }
    }

    // Codes that are no link at all: the scanner stays open with its hint.
    @Test
    fun rejectsCodesThatAreNoLink() {
        listOf(
            "Hello from a poster",
            "WIFI:S:Cafe;T:WPA;P:example;;",
            "BEGIN:VCARD\nFN:Jo\nEND:VCARD",
            "tel:+31200000000",
            "4006381333931",
            "   ",
        ).forEach { assertNull(it, cueVoteLinkFromQr(it)) }
    }
}
