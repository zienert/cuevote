package com.cuevote.app

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareStoreTest {
    private var time = 1_800_000_000_000L
    private val prefs = Preferences()
    private val store = ShareStore(prefs) { time }

    private fun message(letter: Char, channel: String = "Party", texts: Map<String, Any?>? = null): Map<String, Any?> =
        mapOf("type" to "shareChannel", "ticket" to "$letter".repeat(43), "channel" to channel, "expiresAt" to time + 1000) +
            (texts?.let { mapOf("texts" to it) } ?: emptyMap())

    @Test
    fun aNewTicketTakesThePlaceOfTheOneBefore() {
        assertNull(store.ticket())
        store.keepTicket(message('a'))
        store.keepTicket(message('b', "Kitchen"))
        // Read anew, as after a start.
        val ticket = ShareStore(prefs) { time }.ticket()
        assertEquals("b".repeat(43), ticket?.value)
        assertEquals("Kitchen", ticket?.channel)
        time += 1000
        assertNull(store.ticket())
    }

    @Test
    fun withoutAChannelThereIsNoTicketButTheSentencesStay() {
        store.keepTicket(message('a', texts = mapOf("noLink" to "Kein Link")))
        store.keepTicket(mapOf("type" to "shareChannel"))
        assertNull(store.ticket())
        assertEquals(mapOf("noLink" to "Kein Link"), store.texts())
        // A ticket that cannot be used does not leave the one before in place.
        store.keepTicket(message('a'))
        store.keepTicket(message('b') + ("channel" to ""))
        assertNull(store.ticket())
    }

    @Test
    fun newSentencesReplaceAllOfTheOldOnes() {
        store.keepTicket(message('a', texts = mapOf("noLink" to "Kein Link", "QUEUE_FULL" to "Voll")))
        store.keepTicket(message('a', texts = mapOf("noLink" to "No link", "offline" to 7)))
        assertEquals(mapOf("noLink" to "No link"), store.texts())
    }

    @Test
    fun forgetsOnlyTheTicketThatWasTurnedDown() {
        store.keepTicket(message('a'))
        val old = store.ticket()!!
        store.keepTicket(message('b'))
        store.forget(old)
        assertEquals("b".repeat(43), store.ticket()?.value)
        store.forget(store.ticket()!!)
        assertNull(store.ticket())
    }

    @Test
    fun aLinkThatWaitsIsHandedOutOnce() {
        assertFalse(store.linkWaits())
        assertNull(store.takeLink())
        store.keepLink("https://youtu.be/dQw4w9WgXcQ")
        store.keepLink("https://youtu.be/9bZkp7q19f0")
        // It has nothing to do with the ticket.
        store.keepTicket(mapOf("type" to "shareChannel"))
        assertTrue(store.linkWaits())
        assertEquals("https://youtu.be/9bZkp7q19f0", ShareStore(prefs).takeLink())
        // Off the disk at once, not some time later.
        assertEquals(1, prefs.commits)
        assertFalse(store.linkWaits())
        assertNull(store.takeLink())
    }

    @Test
    fun onlyADebugBuildKnowsADevelopmentServer() {
        store.devOrigin = "http://10.0.2.2:5173"
        assertEquals(if (BuildConfig.DEBUG) "http://10.0.2.2:5173" else null, ShareStore(prefs).devOrigin)
        store.devOrigin = null
        assertNull(store.devOrigin)
    }
}

// SharedPreferences in memory. What ShareStore does not use fails.
private class Preferences : SharedPreferences by unused<SharedPreferences>() {
    private val values = mutableMapOf<String, Any?>()
    var commits = 0

    override fun getAll(): MutableMap<String, *> = values.toMutableMap()
    override fun getString(key: String, default: String?): String? = values[key] as String? ?: default
    override fun contains(key: String): Boolean = key in values

    override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor by unused<SharedPreferences.Editor>() {
        private val changes = mutableMapOf<String, Any?>()

        private fun put(key: String, value: Any?): SharedPreferences.Editor {
            changes[key] = value
            return this
        }

        override fun putString(key: String, value: String?) = put(key, value)
        override fun putLong(key: String, value: Long) = put(key, value)
        override fun remove(key: String) = put(key, null)
        override fun apply() = changes.forEach { (key, value) -> if (value == null) values -= key else values[key] = value }
        override fun commit(): Boolean {
            commits += 1
            apply()
            return true
        }
    }
}

private inline fun <reified T> unused(): T =
    Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, _ -> error(method.name) } as T
