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
// its handlers live under window.webkit.messageHandlers:
//
// - App 1.0 from the App Store on adds window.CueVoteIOS = { version,
//   features } and the handler "cuevote": postMessage({ type, ... }) returns a
//   promise with the app's answer. It answers only cuevote.com's main frame,
//   and requests that open a sheet (sign-in, share) only right after a tap.
// - Earlier test builds have only "nativeGoogleLogin" (answers with a Google
//   access token through window.handleNativeGoogleLogin) and
//   "toggleQRButton". The new app keeps both, so a page from before this
//   bridge keeps working in it.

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

/** Shows or hides the app's QR scan button (Android and iOS app, any version). */
export function setNativeQrButton(show) {
	setAndroidQrButton(show);
	if (iosAppCan('qrButton')) {
		askIOSApp({ type: 'qrButton', show: !!show });
	} else if (typeof window !== 'undefined' && window.webkit?.messageHandlers?.toggleQRButton) {
		window.webkit.messageHandlers.toggleQRButton.postMessage(!!show);
	}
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

let pendingSignIn = null;

/**
 * Asks the Android app to sign in with Google (Credential Manager). Google's
 * sign-in refuses to run inside a WebView, so the app does it natively and
 * answers with an ID token. Resolves with the token, or with null when the
 * user closed the sign-in or it failed; the app shows its own message then.
 * `nonce`, a one-time value from the server (GET_LOGIN_NONCE), ends up in the
 * token's `nonce` claim. The server refuses a token without one, so no
 * sign-in starts without it.
 */
export function signInWithAndroidApp(nonce) {
	if (!hasMessageBridge() || typeof nonce !== 'string' || !nonce) return Promise.resolve(null);
	if (pendingSignIn) return pendingSignIn;
	const bridge = androidBridge();
	pendingSignIn = new Promise((resolve) => {
		const onMessage = (event) => {
			let reply;
			try {
				reply = JSON.parse(event.data);
			} catch {
				return;
			}
			if (reply?.type !== 'googleSignInResult') return;
			bridge.removeEventListener('message', onMessage);
			pendingSignIn = null;
			if (import.meta.env.DEV && reply.error) console.warn('Android sign-in:', reply.error);
			resolve(typeof reply.idToken === 'string' && reply.idToken ? reply.idToken : null);
		};
		bridge.addEventListener('message', onMessage);
		post({ type: 'googleSignIn', nonce });
	});
	return pendingSignIn;
}

/** Tells the Android app the user signed out, so it forgets the Google credential. */
export function signOutOfAndroidApp() {
	if (hasMessageBridge()) post({ type: 'googleSignOut' });
}

// ---- iOS app

function iosApp() {
	if (typeof window === 'undefined') return null;
	return window.CueVoteIOS ?? null;
}

function iosHandler() {
	if (typeof window === 'undefined') return null;
	return window.webkit?.messageHandlers?.cuevote ?? null;
}

/** Whether the iOS app answers a request ("googleIdToken", "appleSignIn", "share", ...). */
export function iosAppCan(feature) {
	const app = iosApp();
	return !!(app && iosHandler() && Array.isArray(app.features) && app.features.includes(feature));
}

/**
 * Whether the page runs in the iOS app from 1.0 on, the App Store app
 * (window.CueVoteIOS). Not in a browser, the Android app or an earlier test
 * build of the iOS app.
 */
export function isIOSAppFrom1() {
	return !!iosApp();
}

/** Whether the page runs in the iOS app (any version). */
export function isIOSApp() {
	return !!(iosApp() || (typeof window !== 'undefined' && window.webkit?.messageHandlers?.nativeGoogleLogin));
}

// The app's answer, or { error } when it refused or failed. "unreachable":
// the app did not take the message at all, so it has shown nothing.
async function askIOSApp(message) {
	try {
		const reply = await iosHandler().postMessage(message);
		return reply && typeof reply === 'object' ? reply : {};
	} catch (err) {
		if (import.meta.env.DEV) console.warn('iOS app:', message.type, err);
		return { error: 'unreachable' };
	}
}

/**
 * Signs in with Google in the iOS app (ASWebAuthenticationSession). `nonce`,
 * from the server (GET_LOGIN_NONCE), ends up in the ID token, so the server
 * takes the token once. The server refuses the app's token without one, and
 * the app does not open Google's sign-in without one, so nothing is sent
 * without a nonce.
 *
 * Resolves with { idToken }, or with { error }: the app's reason
 * ("canceled": the person closed it; "busy": a sign-in is open already;
 * "failed": the app has said so itself; "nonce_required";
 * "no-user-activation": the tap was too long ago), "unreachable" when the app
 * did not answer, or "nonce_required" without a nonce.
 */
export async function signInWithGoogleInIOSApp(nonce) {
	if (!iosAppCan('googleIdToken')) return { error: 'unreachable' };
	if (typeof nonce !== 'string' || !nonce) return { error: 'nonce_required' };
	const reply = await askIOSApp({ type: 'googleSignIn', nonce });
	if (typeof reply.idToken === 'string' && reply.idToken) return { idToken: reply.idToken };
	return { error: typeof reply.error === 'string' && reply.error ? reply.error : 'unreachable' };
}

/**
 * Signs in with Apple in the iOS app. Resolves with what the server checks
 * (identity token, raw nonce, authorization code, and the name Apple shares
 * on the first sign-in only), or null when the person closed it or it failed.
 */
export async function signInWithAppleInIOSApp() {
	if (!iosAppCan('appleSignIn')) return null;
	const reply = await askIOSApp({ type: 'appleSignIn' });
	if (typeof reply.identityToken !== 'string' || typeof reply.nonce !== 'string') return null;
	const credential = { identityToken: reply.identityToken, nonce: reply.nonce };
	for (const key of ['authorizationCode', 'givenName', 'familyName']) {
		if (typeof reply[key] === 'string' && reply[key]) credential[key] = reply[key];
	}
	return credential;
}

/**
 * Opens the iOS share sheet with a CueVote link and its QR code. `from` is the
 * button the person tapped: iPad shows the sheet next to it. Resolves with
 * whether something was shared.
 */
export async function shareInIOSApp({ url, title, from }) {
	if (!iosAppCan('share')) return false;
	const rect = from?.getBoundingClientRect?.();
	const anchor = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined;
	const reply = await askIOSApp({ type: 'share', url, title, anchor });
	return reply.completed === true;
}

/** A light tap the person feels, for a vote. Does nothing outside the iOS app. */
export function tapHaptic() {
	if (iosAppCan('haptic')) askIOSApp({ type: 'haptic' });
}

/**
 * Keeps the screen on while a channel is open (iOS app, and Android app
 * versions that handle it; older Android versions keep the screen on all the
 * time and ignore the message).
 */
export function keepScreenAwake(on) {
	if (iosAppCan('keepAwake')) askIOSApp({ type: 'keepAwake', on: !!on });
	if (hasMessageBridge()) post({ type: 'keepAwake', on: !!on });
}
