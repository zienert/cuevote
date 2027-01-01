package com.cuevote.app

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.annotation.StringRes
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.withResumed
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONException
import org.json.JSONObject

// The share target. In YouTube a person taps Share and chooses CueVote, and the
// video goes into the channel they are in. They stay in YouTube: this activity
// has no screen of its own, it sends the link to the server, says in a toast
// what became of it, and closes. Which links count is for the server to say, so
// another source needs no new app.
//
// Without a channel, or when the server does not take the ticket any more,
// CueVote opens instead, and its page asks for the link (ShareStore.kt).
class ShareActivity : ComponentActivity() {

    private val shares by lazy { ShareStore(this) }

    // The person knows by now that it takes a while.
    private var saidSending = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // One pixel. A window as large as the screen would decide on the system
        // bars, and show them over a video in full screen or in the wrong colour.
        window.setLayout(1, 1)

        val link = linkIn(sharedText())
        val ticket = shares.ticket()
        lifecycleScope.launch {
            val answer = if (link == null) ShareAnswer(ShareCode.NO_LINK, channel = ticket?.channel) else answerTo(send(ticket, link))
            // Android shows a toast, and lets CueVote open, only for an app in front.
            withResumed {
                if (answer.code == ShareCode.VOID) openCueVote() else say(answer)
                finish()
            }
        }
        onBackPressedDispatcher.addCallback(this) { leave() }
    }

    // Nobody sees this activity, but taps and Back arrive here while it waits
    // and not in the app behind it. Back gets a person past it at once, a tap as
    // soon as they know why nothing happens. The share goes on without it.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (saidSending && event.actionMasked == MotionEvent.ACTION_DOWN) leave()
        return true
    }

    private fun leave() {
        if (!saidSending && !isFinishing) say(ShareAnswer(ShareCode.SENDING))
        finish()
    }

    // The person went elsewhere or turned the screen off. An activity that
    // nobody can see or find in the recent apps must not stay behind.
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) finish()
    }

    // Any app can start this activity, also with extras that cannot be read.
    private fun sharedText(): CharSequence? =
        try { intent.getCharSequenceExtra(Intent.EXTRA_TEXT) } catch (_: RuntimeException) { null }

    private fun send(ticket: ShareTicket?, link: String): Deferred<ShareAnswer> {
        // The request can outlast this activity, so it gets only what it needs.
        val store = shares
        val server = store.devOrigin ?: START_URL
        return sender.send(ticket, link) {
            val answer = if (ticket == null) ShareAnswer(ShareCode.VOID) else ask(server, ticket, link)
            if (answer.code == ShareCode.VOID) {
                ticket?.let { store.forget(it) }
                store.keepLink(link)
            }
            answer
        }
    }

    // The toast comes with the answer. Only when that takes long, one before it
    // says that the video is on its way.
    private suspend fun answerTo(share: Deferred<ShareAnswer>): ShareAnswer {
        if (withTimeoutOrNull(SLOW_MS) { share.join() } == null) {
            withResumed {
                if (share.isActive) say(ShareAnswer(ShareCode.SENDING))
                saidSending = true
            }
        }
        return share.await()
    }

    private fun say(answer: ShareAnswer) {
        // Takes the place of the one before, which Android would show to its end.
        toast?.cancel()
        toast = Toast.makeText(
            applicationContext,
            shareSentence(answer, shares.texts(), getString(ownSentence(answer.code))),
            Toast.LENGTH_LONG,
        ).also { it.show() }
    }

    // For a page that has not passed its sentences along.
    @StringRes
    private fun ownSentence(code: ShareCode): Int = when (code) {
        ShareCode.SENDING -> R.string.share_sending
        ShareCode.QUEUED -> R.string.share_queued
        ShareCode.WAITING -> R.string.share_waiting
        ShareCode.REFUSED -> R.string.share_refused
        ShareCode.TOO_SOON -> R.string.share_too_soon
        ShareCode.NO_LINK -> R.string.share_no_link
        ShareCode.OFFLINE, ShareCode.VOID -> R.string.share_offline
    }

    // As the launcher does it, so that a later start from there finds the same
    // task. An open MainActivity comes to the front: with these flags Android
    // never puts a second one on top of it.
    private fun openCueVote() {
        val intent = Intent.makeMainActivity(ComponentName(this, MainActivity::class.java))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        shares.devOrigin?.let { intent.putExtra(EXTRA_DEV_URL, it) }
        startActivity(intent)
    }

    private companion object {
        const val SLOW_MS = 2_000L

        val sender = ShareSender(MainScope(), SystemClock::elapsedRealtime)
        var toast: Toast? = null

        // Blocks, so never on the main thread.
        fun ask(server: String, ticket: ShareTicket, link: String): ShareAnswer {
            val request = JSONObject().put("ticket", ticket.value).put("text", link)
            val answer = try {
                postJson("$server/api/share", request.toString())
            } catch (e: Exception) {
                Log.w("CueVote", "Shared video not sent", e)
                return ShareAnswer(ShareCode.OFFLINE, channel = ticket.channel)
            }
            val body = try { JSONObject(answer.body).fields() } catch (_: JSONException) { emptyMap() }
            return shareAnswer(answer.status, body, ticket.channel)
        }
    }
}
