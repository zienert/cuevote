// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

/** A channel's id as the server compares it: any case, no spaces around it. */
export const roomKey = (id) => String(id ?? '').trim().toLowerCase();

// What the programme editor of a channel held and had not saved when it was
// taken off the page (useProgrammeDraft), as long as the tab is open: the
// host's session ran out, or they went to the start page or to another
// channel. Only the channel's owner has its editor. Once someone signs out by
// hand or signs in with another account, nothing of it is left.
const left = new Map();
const listeners = new Set();
const tell = () => { for (const listener of listeners) listener(); };

/**
 * Whether what an editor left behind needs its host: a change that could not go
 * out, or a part typed into a row that leaves nothing to play. Any other waits
 * with the connection (WebSocketProvider).
 */
export const isUnfinished = (draft) => !!draft && (!!draft.stuck || draft.draft.entries.some(entry => entry.typed));

export const leftProgramme = (roomId) => left.get(roomKey(roomId)) ?? null;

export function keepProgramme(roomId, draft) {
	if (draft) left.set(roomKey(roomId), draft);
	else left.delete(roomKey(roomId));
	tell();
}

export function forgetProgrammes() {
	left.clear();
	tell();
}

/** A room shows the plan `id`: a draft that only waited for that is saved. */
export function programmeShown(id) {
	for (const [room, draft] of left) {
		if (draft.sent?.id === id && !isUnfinished(draft)) keepProgramme(room, null);
	}
}

/** For useSyncExternalStore: calls `listener` whenever something is kept or gone. */
export function onLeftProgrammes(listener) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
