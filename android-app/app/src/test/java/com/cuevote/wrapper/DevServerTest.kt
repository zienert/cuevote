package com.cuevote.wrapper

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DevServerTest {

    @Test
    fun acceptsTheDevelopmentMachine() {
        assertEquals("http://10.0.2.2:5173", devOriginOf("http://10.0.2.2:5173"))
        assertEquals("http://10.0.2.2:5173", devOriginOf(" http://10.0.2.2:5173/room/abc?x=1 "))
        assertEquals("http://localhost:5173", devOriginOf("HTTP://LocalHost:5173/"))
        assertEquals("https://127.0.0.1", devOriginOf("https://127.0.0.1/"))
    }

    @Test
    fun rejectsEverythingElse() {
        listOf(
            null,
            "",
            "   ",
            "https://cuevote.com",
            "https://evil.example",
            "http://10.0.2.2.evil.example:5173",
            "http://10.0.2.20:5173",
            "http://192.168.1.10:5173",
            "http://user@10.0.2.2:5173",
            "http://evil.example\\@10.0.2.2:5173",
            "http://evil.example#@10.0.2.2:5173",
            "ws://10.0.2.2:5173",
            "file:///sdcard/index.html",
            "javascript:alert(1)//http://10.0.2.2:5173",
            "10.0.2.2:5173",
        ).forEach { assertNull(it.toString(), devOriginOf(it)) }
    }
}
