// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useSyncExternalStore } from 'react';
import { receiveShares } from '../utils/nativeBridge';

// The link somebody shared with CueVote while it was in no channel. It waits
// here from the lobby on until a channel takes it.
let link = null;
let isReceiving = false;
const listeners = new Set();

function setLink(next) {
	link = next;
	listeners.forEach((listener) => listener());
}

function subscribe(listener) {
	listeners.add(listener);
	if (!isReceiving) {
		isReceiving = true;
		receiveShares((text) => setLink(/https?:\/\/\S+/i.exec(text)?.[0] ?? null));
	}
	return () => listeners.delete(listener);
}

/** Drops the link that waits: a channel has taken it, or the person does not want it any more. */
export const forgetSharedVideo = () => setLink(null);

/** The link of the shared video that waits for a channel, or null. */
export function useSharedVideo() {
	return useSyncExternalStore(subscribe, () => link);
}
