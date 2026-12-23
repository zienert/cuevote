// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The Android app's bridge, window.CueVoteAndroid, in its two forms:
//
// - App 1.1.0 and later inject it with WebView's addWebMessageListener, only
//   into frames of cuevote.com itself. The page sends JSON messages with
//   postMessage(); the app answers on the same object ("message" events).
// - Older versions inject a Java object with toggleQRButton() into every
//   frame. Installs of those versions keep working with it.
//
// The iOS app injects window.CueVoteAndroid = { isNative() } as a marker only;
// its handlers live under window.webkit.messageHandlers.

function androidBridge() {
	if (typeof window === 'undefined') return null;
	return window.CueVoteAndroid ?? null;
}

function hasMessageBridge() {
	return typeof androidBridge()?.postMessage === 'function';
}

function post(message) {
	androidBridge().postMessage(JSON.stringify(message));
}

/** Shows or hides the app's QR scan button (Android app, any version). */
export function setAndroidQrButton(show) {
	const bridge = androidBridge();
	if (!bridge) return;
	if (hasMessageBridge()) {
		post({ type: 'qrButton', show: !!show });
	} else if (typeof bridge.toggleQRButton === 'function') {
		bridge.toggleQRButton(!!show);
	}
}

/** Whether the Android app signs in with Google itself (app 1.1.0 and later). */
export function canSignInWithAndroidApp() {
	return hasMessageBridge();
}

let signInOpen = false;

/**
 * Asks the Android app to sign in with Google (Credential Manager). Google's
 * sign-in refuses to run inside a WebView, so the app does it natively and
 * answers with an ID token. Resolves with the token, or with null when the
 * user closed the sign-in or it failed; the app shows its own message then.
 * Also null while one is open: a second tap that got the same token would send
 * it twice, and the server takes a token once.
 * `nonce`, a one-time value from the server (GET_LOGIN_NONCE), ends up in the
 * token's `nonce` claim. The server refuses a token without one, so no
 * sign-in starts without it.
 */
export function signInWithAndroidApp(nonce) {
	if (!hasMessageBridge() || typeof nonce !== 'string' || !nonce) return Promise.resolve(null);
	if (signInOpen) return Promise.resolve(null);
	const bridge = androidBridge();
	signInOpen = true;
	return new Promise((resolve) => {
		const onMessage = (event) => {
			let reply;
			try {
				reply = JSON.parse(event.data);
			} catch {
				return;
			}
			if (reply?.type !== 'googleSignInResult') return;
			bridge.removeEventListener('message', onMessage);
			signInOpen = false;
			if (import.meta.env.DEV && reply.error) console.warn('Android sign-in:', reply.error);
			resolve(typeof reply.idToken === 'string' && reply.idToken ? reply.idToken : null);
		};
		bridge.addEventListener('message', onMessage);
		post({ type: 'googleSignIn', nonce });
	});
}

/** Tells the Android app the user signed out, so it forgets the Google credential. */
export function signOutOfAndroidApp() {
	if (hasMessageBridge()) post({ type: 'googleSignOut' });
}
