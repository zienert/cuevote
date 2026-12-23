// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sheets as entries in the browser's history, so that Back closes the sheet
// on top instead of leaving the page: the Android app answers its back button
// with webView.goBack(), the iOS app lets people swipe back and forward, and
// a browser has its own Back and Forward.
//
// Every open sheet adds one entry with the same URL. Its state keeps React
// Router's fields as they are and lists the open sheets (cvSheets). A sheet
// shows exactly while the current entry lists it:
//   - Back to an entry without it closes it.
//   - Forward to an entry with it opens it again when its owner can
//     (onReopen); an entry that nothing can show is stepped over with Back.
//   - A sheet that closes by its own button, Escape or a tap beside it goes
//     back over its entry, so no dead entry stays. A sheet that opens while
//     another closes (one sheet at a time) takes over that sheet's entry.
//   - A navigation to another page (a push or replace by React Router)
//     closes it; its entry stays below, and Back opens it again.
//   - When the browser has already shown the way back (the iOS back swipe
//     slides the page in), the sheet leaves without its own way out.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { useLatestRef } from "./useLatestRef";

const KEY = "cvSheets";
const sheets = new Set();
let seq = 0;
let started = false;
let syncQueued = false;
// The sheets of the entry that a traversal we started lands on, while it runs.
let ownLanding = null;
let ownLandingTimer = null;
// A change to another page that waits for such a traversal (leaveSheets).
let leaving = null;
// A traversal has landed and onPopState has not read its entry yet. React
// Router hears of it first, and the page it takes away closes its sheets
// then: they must not take a step of their own.
let landed = false;
window.addEventListener("popstate", () => { landed = true; });

const readTokens = () => {
	const list = window.history.state?.[KEY];
	return Array.isArray(list) ? list : [];
};

// The current entry's state with another list of sheets.
const stateWith = (tokens) => {
	const { [KEY]: _previous, ...rest } = window.history.state || {};
	return tokens.length ? { ...rest, [KEY]: tokens } : rest;
};

const sameList = (a, b) => a.length === b.length && a.every((token, i) => token === b[i]);

// Unique across reloads too: an entry from before a reload never matches.
const newToken = () => `${Date.now().toString(36)}.${(++seq).toString(36)}`;

function goBack(steps, landing) {
	ownLanding = landing;
	clearTimeout(ownLandingTimer);
	// A traversal that never arrives must not hold the next ones up. Not
	// tried again: at worst one Back later shows no change.
	ownLandingTimer = setTimeout(() => {
		ownLanding = null;
		leave();
	}, 1000);
	window.history.go(-steps);
}

function leave() {
	if (ownLanding || landed || syncQueued) return;
	const go = leaving;
	leaving = null;
	go?.(readTokens().length > 0);
}

/**
 * Opens another page from a sheet or dialog. `go` runs once no way back of
 * ours is under way: it would arrive after the new page and leave it again.
 * It hears whether the current entry is an open sheet's; the new page then
 * takes that entry over (replace) instead of leaving it dead below.
 */
export function leaveSheets(go) {
	leaving = go;
	leave();
}

function write(method, tokens) {
	try {
		window.history[method](stateWith(tokens), "");
	} catch {
		// Safari refuses many history calls in a short time. The sheet still
		// works; only Back does not close it this once.
	}
}

// Brings the history in line with the sheets that are open, after React
// has committed: one entry per open sheet, in the order they opened.
function sync() {
	syncQueued = false;
	if (ownLanding || landed) return;
	const current = readTokens();
	const desired = [...sheets]
		.filter((sheet) => sheet.open)
		.sort((a, b) => a.openedAt - b.openedAt)
		.map((sheet) => sheet.token);
	let same = 0;
	while (same < current.length && same < desired.length && current[same] === desired[same]) same += 1;
	const extra = current.length - same;
	const missing = desired.slice(same);
	if (extra === 0 && missing.length === 0) return;
	// Entries of sheets that closed: go back over them. When a sheet opens at
	// the same time, the last of them stays and becomes its entry.
	const steps = missing.length ? extra - 1 : extra;
	if (steps > 0) {
		goBack(steps, current.slice(0, current.length - steps));
		return;
	}
	let tokens = current.slice(0, same);
	let rest = missing;
	if (extra === 1) {
		tokens = [...tokens, missing[0]];
		write("replaceState", tokens);
		rest = missing.slice(1);
	}
	for (const token of rest) {
		tokens = [...tokens, token];
		write("pushState", tokens);
	}
}

function queueSync() {
	if (syncQueued) return;
	syncQueued = true;
	queueMicrotask(() => {
		sync();
		leave();
	});
}

function onPopState(event) {
	landed = false;
	const tokens = readTokens();
	if (ownLanding) {
		const ours = sameList(ownLanding, tokens);
		ownLanding = null;
		clearTimeout(ownLandingTimer);
		if (ours) {
			sync();
			leave();
			return;
		}
	}
	// Back or Forward: the entry decides which sheets show.
	for (const sheet of sheets) {
		if (sheet.open && !tokens.includes(sheet.token)) {
			sheet.instant = event.hasUAVisualTransition === true;
			sheet.close();
		}
	}
	let dead = false;
	for (const token of tokens) {
		const owner = [...sheets].find((sheet) => sheet.token === token);
		if (owner?.open) continue;
		if (!owner || !owner.reopen()) dead = true;
	}
	if (dead) goBack(1, tokens.slice(0, -1));
	else leave();
}

// Whether any sheet is open, for what sits above the page outside React: the
// apps' native QR button must not cover a sheet's buttons (Lobby.jsx).
const openWatchers = new Set();
const anySheetOpen = () => [...sheets].some((sheet) => sheet.open);
function noteOpenChange() {
	for (const watcher of openWatchers) watcher();
}
function watchOpen(watcher) {
	openWatchers.add(watcher);
	return () => openWatchers.delete(watcher);
}

/** True while any sheet or dialog that keeps its history here is open. */
export function useAnySheetOpen() {
	return useSyncExternalStore(watchOpen, anySheetOpen, () => false);
}

function start() {
	if (started) return;
	started = true;
	landed = false;
	window.addEventListener("popstate", onPopState);
	// After a reload the entries of sheets that were open are still there,
	// and nothing here can show them: step back to the page itself.
	const stale = readTokens().length;
	if (stale) goBack(stale, []);
}

/**
 * Keeps a sheet's `open` in step with the browser's history (see above).
 * `onClose` is the sheet's own; `onReopen`, when given, opens the sheet again
 * with what it showed last and returns false when it cannot. Returns a
 * function that says, once, whether the sheet closing now should leave
 * without its way out.
 */
export function useSheetHistory(open, onClose, onReopen) {
	const onCloseRef = useLatestRef(onClose);
	const onReopenRef = useLatestRef(onReopen);
	const [sheet] = useState(() => {
		const self = {
			open: false,
			token: null,
			openedAt: 0,
			reopening: false,
			instant: false,
			close: () => onCloseRef.current(),
			// Stable, so that it can sit in an effect's dependencies.
			takeInstant: () => {
				const instant = self.instant;
				self.instant = false;
				return instant;
			},
			reopen: () => {
				const reopen = onReopenRef.current;
				if (!reopen) return false;
				self.reopening = true;
				self.openedAt = ++seq;
				if (reopen() === false) {
					self.reopening = false;
					return false;
				}
				return true;
			},
		};
		return self;
	});

	useEffect(() => {
		start();
		sheets.add(sheet);
		return () => {
			sheets.delete(sheet);
			queueSync();
			noteOpenChange();
		};
	}, [sheet]);

	useEffect(() => {
		if (open === sheet.open) return;
		sheet.open = open;
		if (open) {
			// Forward brought it back: the entry is already there.
			if (sheet.reopening) {
				sheet.reopening = false;
			} else {
				sheet.token = newToken();
				sheet.openedAt = ++seq;
			}
		}
		queueSync();
		noteOpenChange();
	}, [open, sheet]);

	// A sheet belongs to the page it opened on. The address says which page
	// that is, not the entry's key: a channel replaces its own entry while its
	// share window opens.
	const { pathname, search } = useLocation();
	const page = pathname + search;
	const navigationType = useNavigationType();
	const pageRef = useRef(page);
	useEffect(() => {
		if (pageRef.current === page) return;
		pageRef.current = page;
		if (navigationType !== "POP" && sheet.open) onCloseRef.current();
	}, [page, navigationType, sheet, onCloseRef]);

	return sheet.takeInstant;
}
