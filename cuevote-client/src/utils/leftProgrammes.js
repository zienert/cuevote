// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

/** A channel's id as the server compares it: any case, no spaces around it. */
export const roomKey = (id) => String(id ?? '').trim().toLowerCase();

// What the programme editor of a channel held and had not saved when it was
// taken off the page (useProgrammeDraft), as long as the tab is open: the
// host's session ran out, or they went to the start page or to another
// channel. By channel, as { account, draft }: only the channel's owner has its
// editor, so nobody who signs in with another account meanwhile sees it. Once
// its account signs out by hand, nothing of it is left.
const left = new Map();
// The account this page is or was last signed in with.
let owner = null;
const listeners = new Set();
const tell = () => { for (const listener of listeners) listener(); };

/**
 * Whether what an editor left behind needs its host: a change that could not go
 * out, or a part typed into a row that leaves nothing to play. Any other waits
 * with the connection (WebSocketProvider).
 */
export const isUnfinished = (draft) => !!draft && (!!draft.stuck || draft.draft.entries.some(entry => entry.typed));

export const leftProgramme = (roomId) => left.get(roomKey(roomId))?.draft ?? null;

export function keepProgramme(roomId, draft) {
	// The editor closes a moment after its host has signed out by hand.
	if (draft && !owner) return;
	if (draft) left.set(roomKey(roomId), { account: owner, draft });
	else left.delete(roomKey(roomId));
	tell();
}

/** Whose drafts are kept from now on. */
export function keepProgrammesOf(account) {
	owner = account;
}

/** That account signed out by hand. */
export function forgetProgrammes() {
	for (const [room, { account }] of left) {
		if (account === owner) left.delete(room);
	}
	owner = null;
	tell();
}

/** A room shows the plan `id`: a draft that only waited for that is saved. */
export function programmeShown(id) {
	for (const [room, { draft }] of left) {
		if (draft.sent?.id === id && !isUnfinished(draft)) keepProgramme(room, null);
	}
}

/** For useSyncExternalStore: calls `listener` whenever something is kept or gone. */
export function onLeftProgrammes(listener) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
