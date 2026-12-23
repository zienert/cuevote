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

export const leftProgramme = (roomId) => left.get(roomKey(roomId)) ?? null;

export function keepProgramme(roomId, draft) {
	if (draft) left.set(roomKey(roomId), draft);
	else left.delete(roomKey(roomId));
}

export const forgetProgrammes = () => left.clear();
