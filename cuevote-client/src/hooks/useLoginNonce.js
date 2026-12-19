// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect, useState } from 'react';
import { useWebSocketContext } from './useWebSocketContext';

// One-time nonces for the iOS app's Google sign-in (the server's
// login-nonce.js). The app opens Google's sign-in only within a few seconds
// of a tap (Bridge.swift), and asking the server at the tap can take longer
// on a slow network. So the nonce is fetched ahead, when the sign-in sheet
// opens. Not on every page load: the guests of a party share one network,
// and one network gets 200 nonces at once, then one every 3 seconds
// (limits.js).
//
// The server keeps a nonce for 10 minutes, and the sign-in itself takes part
// of that (choosing the account, a password, a second step). So a nonce is
// used only while it is younger than USABLE_MS, and a new one is fetched at
// REFRESH_MS while the sheet stays open. Each nonce goes to one sign-in.
const USABLE_MS = 5 * 60 * 1000;
const REFRESH_MS = 4 * 60 * 1000;
const PREFETCH_TIMEOUT_MS = 5000;
// No nonce ready at the tap: one more try, short enough for the app.
const TAP_TIMEOUT_MS = 1500;

// Shared by every button: a sheet that is closed and opened again within a
// few minutes reuses the nonce instead of spending another one.
let ready = null; // { nonce, at }
let loading = null; // the request in flight
let taken = null; // { nonce, at }: the last one handed out, until it comes back

function readyNonce() {
	if (ready && Date.now() - ready.at < USABLE_MS) return ready;
	ready = null;
	return null;
}

function load(requestLoginNonce, timeoutMs) {
	loading ??= requestLoginNonce({ timeoutMs }).then((nonce) => {
		loading = null;
		if (nonce) ready = { nonce, at: Date.now() };
		return nonce;
	});
	return loading;
}

function within(promise, ms) {
	return Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms); })]);
}

/**
 * Keeps a nonce ready while `active` (the iOS app's Google button is on
 * screen). `takeNonce()` resolves with the ready nonce and uses it up; when
 * none is ready, it asks once more and waits a short time, then resolves
 * with null. `giveBack(nonce)` returns a nonce that no sign-in has used (the
 * app did not open Google's sign-in, or the person closed it), so the next
 * try does not spend another one. `refill()` gets the next try ready after a
 * sign-in that did not finish.
 */
export function useLoginNonce(active) {
	const { requestLoginNonce, isConnected } = useWebSocketContext() ?? {};
	const [round, setRound] = useState(0);

	useEffect(() => {
		if (!active || !requestLoginNonce) return undefined;
		if (!isConnected) {
			// The server may restart before the connection is back, and a
			// restarted server no longer knows the nonce.
			ready = null;
			return undefined;
		}
		let stopped = false;
		let timer = null;
		const keepReady = () => {
			if (stopped) return;
			const current = readyNonce();
			const age = current ? Date.now() - current.at : Infinity;
			if (age < REFRESH_MS) {
				timer = setTimeout(keepReady, REFRESH_MS - age);
				return;
			}
			load(requestLoginNonce, PREFETCH_TIMEOUT_MS).then((nonce) => {
				if (stopped) return;
				if (nonce) {
					timer = setTimeout(keepReady, REFRESH_MS);
				} else if (current) {
					// The old one still counts for a little while.
					timer = setTimeout(keepReady, Math.max(0, USABLE_MS - (Date.now() - current.at)));
				}
				// None at all (the network has used up its nonces, or no
				// answer): no new request on its own, the tap asks once more.
			});
		};
		keepReady();
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	}, [active, isConnected, requestLoginNonce, round]);

	const takeNonce = useCallback(async () => {
		const current = readyNonce();
		if (current) {
			taken = current;
			ready = null;
			return current.nonce;
		}
		if (!requestLoginNonce) return null;
		const nonce = await within(load(requestLoginNonce, TAP_TIMEOUT_MS), TAP_TIMEOUT_MS);
		if (nonce && ready?.nonce === nonce) {
			taken = ready;
			ready = null;
		}
		return nonce;
	}, [requestLoginNonce]);

	const giveBack = useCallback((nonce) => {
		if (taken?.nonce === nonce && !readyNonce()) ready = taken;
		taken = null;
	}, []);

	const refill = useCallback(() => setRound((n) => n + 1), []);

	return { takeNonce, giveBack, refill };
}
