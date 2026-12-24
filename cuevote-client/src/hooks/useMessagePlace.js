// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useState, useSyncExternalStore } from "react";

// The messages of this moment (Toast.jsx), the newest last: the room and the
// reports above it (SafetyProvider) can each have one, and there is one place.
const messages = [];
const watchers = new Set();

const changed = () => watchers.forEach((watcher) => watcher());
const watch = (watcher) => {
	watchers.add(watcher);
	return () => watchers.delete(watcher);
};

/** Whether this message has the place, that is, no newer one came. `shown` is
 *  new whenever a message comes, also when it says the same again. */
export function useMessagePlace(shown) {
	const [self] = useState(() => ({}));
	useEffect(() => {
		messages.push(self);
		changed();
		return () => {
			messages.splice(messages.indexOf(self), 1);
			changed();
		};
	}, [self, shown]);
	// Not messages.at(-1): older TV browsers do not have it.
	return useSyncExternalStore(watch, () => messages[messages.length - 1] === self);
}

/** Whether any message shows, so that a video can make room for it. */
export function useMessageShown() {
	return useSyncExternalStore(watch, () => messages.length > 0);
}
