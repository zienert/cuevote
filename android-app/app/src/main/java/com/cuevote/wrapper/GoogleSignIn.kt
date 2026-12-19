package com.cuevote.wrapper

import android.util.Log
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.lifecycle.lifecycleScope
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewFeature
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject

// "Sign in with Google" for the page. Google refuses its web sign-in inside a
// WebView, so the page asks the app over the bridge, the app signs in with
// Credential Manager, and the page gets back an ID token issued to CueVote's
// web client ID. The server checks that token (google-id-token.js). The page
// passes a one-time nonce from the server, which Google puts into the token,
// so the server accepts the token once only. A token without one the server
// refuses, so without a nonce Google's sign-in does not open at all.
//
// When the sign-in fails, the app says why in a dialog and the page gets an
// error code; a guest can still join channels and vote.
internal class GoogleSignIn(private val activity: AppCompatActivity) {

    private val credentialManager by lazy { CredentialManager.create(activity) }
    private var running: Job? = null

    // The page that asked last gets the answer, also if it reloaded meanwhile.
    private var waiting: JavaScriptReplyProxy? = null

    fun signIn(reply: JavaScriptReplyProxy, nonce: String?) {
        waiting = reply
        if (running?.isActive == true) return

        if (nonce == null) {
            Log.w(TAG, "Google sign-in asked for without a valid nonce; not starting it")
            fail("nonce_required", R.string.sign_in_failed_title, R.string.sign_in_failed_message)
            return
        }
        val clientId = BuildConfig.GOOGLE_WEB_CLIENT_ID
        if (clientId.isEmpty()) {
            Log.w(TAG, "Built without CUEVOTE_GOOGLE_WEB_CLIENT_ID; Google sign-in is off")
            fail("not-configured", R.string.sign_in_failed_title, R.string.sign_in_failed_message)
            return
        }
        if (!hasPlayServices()) {
            fail("no-play-services", R.string.sign_in_unavailable_title, R.string.sign_in_unavailable_message)
            return
        }

        val request = GetCredentialRequest.Builder()
            .addCredentialOption(
                GetSignInWithGoogleOption.Builder(clientId)
                    .setNonce(nonce)
                    .build()
            )
            .build()
        running = activity.lifecycleScope.launch {
            try {
                val credential = credentialManager.getCredential(activity, request).credential
                if (credential is CustomCredential &&
                    credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                ) {
                    answer(idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken)
                } else {
                    Log.w(TAG, "Unexpected credential type ${credential.type}")
                    fail("failed", R.string.sign_in_failed_title, R.string.sign_in_failed_message)
                }
            } catch (_: GetCredentialCancellationException) {
                // The user closed Google's sheet. Nothing to explain.
                answer(error = "canceled")
            } catch (e: NoCredentialException) {
                Log.w(TAG, "Google sign-in: no account", e)
                fail("no-account", R.string.sign_in_no_account_title, R.string.sign_in_no_account_message)
            } catch (e: GetCredentialProviderConfigurationException) {
                Log.w(TAG, "Google sign-in: no credential provider", e)
                fail("no-play-services", R.string.sign_in_unavailable_title, R.string.sign_in_unavailable_message)
            } catch (e: GetCredentialException) {
                // Also where a missing Android OAuth client ends up
                // ("Developer console is not set up correctly").
                Log.w(TAG, "Google sign-in failed: ${e.type}", e)
                fail("failed", R.string.sign_in_failed_title, R.string.sign_in_failed_message)
            } catch (e: GoogleIdTokenParsingException) {
                Log.w(TAG, "Google sign-in returned an unreadable token", e)
                fail("failed", R.string.sign_in_failed_title, R.string.sign_in_failed_message)
            }
        }
    }

    // After signing out on the page, Google stops picking the account
    // automatically for the next sign-in.
    fun signOut() {
        activity.lifecycleScope.launch {
            try {
                credentialManager.clearCredentialState(ClearCredentialStateRequest())
            } catch (e: ClearCredentialException) {
                Log.w(TAG, "Could not clear the Google credential state", e)
            }
        }
    }

    private fun hasPlayServices(): Boolean =
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) == ConnectionResult.SUCCESS

    private fun fail(code: String, @StringRes title: Int, @StringRes message: Int) {
        answer(error = code)
        if (activity.isFinishing || activity.isDestroyed) return
        MaterialAlertDialogBuilder(activity)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun answer(idToken: String? = null, error: String? = null) {
        val message = JSONObject().put("type", "googleSignInResult")
        if (idToken != null) message.put("idToken", idToken) else message.put("error", error)
        // Always true here: reply proxies only come from the bridge, which
        // needs this feature (see installBridge).
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            waiting?.postMessage(message.toString())
        }
        waiting = null
    }

    private companion object {
        const val TAG = "CueVote"
    }
}
