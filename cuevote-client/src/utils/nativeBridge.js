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
