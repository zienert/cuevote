package com.cuevote.app

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import org.json.JSONObject

// What the share target (ShareActivity.kt) has to know while CueVote is not on
// the screen: the ticket for the channel the person is in, the page's
// sentences, and a shared link that waits for the page. On disk, because
// Android ends apps in the background; and on this device only, because the
// ticket speaks for the person (backup_rules.xml, data_extraction_rules.xml).
internal class ShareStore(
    private val prefs: SharedPreferences,
    private val now: () -> Long = System::currentTimeMillis,
) {
    constructor(context: Context) : this(context.getSharedPreferences("cuevote_share", Context.MODE_PRIVATE))

    // The page's shareChannel message: the channel it shows now, in place of an
    // earlier one, or that it shows none any more. The sentences stay then,
    // they are in the person's language.
    fun keepTicket(message: Map<String, Any?>) {
        val ticket = shareTicketOrNull(message, now())
        val texts = shareTexts(message["texts"])
        prefs.edit {
            TICKET_KEYS.forEach { remove(it) }
            if (ticket != null) {
                putString("ticket", ticket.value)
                putString("channel", ticket.channel)
                putLong("expiresAt", ticket.expiresAt)
            }
            if (texts.isNotEmpty()) {
                prefs.all.keys.filter { it.startsWith(TEXT) }.forEach { remove(it) }
                texts.forEach { (key, text) -> putString(TEXT + key, text) }
            }
        }
    }

    // Checked again: it may have expired since.
    fun ticket(): ShareTicket? = shareTicketOrNull(prefs.all, now())

    fun texts(): Map<String, String> =
        shareTexts(prefs.all.filterKeys { it.startsWith(TEXT) }.mapKeys { it.key.removePrefix(TEXT) })

    // The server does not take this ticket any more. A newer one, passed along
    // while the answer was on its way, stays.
    fun forget(ticket: ShareTicket) {
        if (prefs.getString("ticket", null) == ticket.value) prefs.edit { TICKET_KEYS.forEach { remove(it) } }
    }

    // A shared link that needs a channel first waits for the page. Of two, the
    // newer one counts.
    fun keepLink(link: String) = prefs.edit { putString(WAITING, link) }

    fun linkWaits(): Boolean = prefs.contains(WAITING)

    // Once only: it is gone from the disk before the page has it, so that the
    // next start does not bring it back.
    fun takeLink(): String? {
        val link = prefs.getString(WAITING, null) ?: return null
        prefs.edit(commit = true) { remove(WAITING) }
        return link
    }

    // Debug builds only: the development server that MainActivity opened last
    // (DevServer.kt). A share goes to the server its ticket is from, also after
    // Android has ended the app.
    var devOrigin: String?
        get() = if (BuildConfig.DEBUG) devOriginOf(prefs.getString(DEV_ORIGIN, null)) else null
        set(origin) {
            if (BuildConfig.DEBUG) prefs.edit { putString(DEV_ORIGIN, origin) }
        }

    private companion object {
        val TICKET_KEYS = listOf("ticket", "channel", "expiresAt")
        const val TEXT = "text."
        const val WAITING = "waiting"
        const val DEV_ORIGIN = "devOrigin"
    }
}

// A JSON object as plain maps, for the functions that do without Android.
internal fun JSONObject.fields(): Map<String, Any?> =
    keys().asSequence().associateWith { key -> opt(key).let { if (it is JSONObject) it.fields() else it } }
