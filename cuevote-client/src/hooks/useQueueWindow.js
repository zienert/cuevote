// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useState } from 'react';

// The longest wait setTimeout takes (about 24 days).
const LONGEST_WAIT = 2 ** 31 - 1;

/**
 * When this viewer can add titles to the queue again, or null when they can
 * now.
 *
 * While a block of the programme runs, guests add titles only in its last ten
 * minutes; the server sends the time as `programme.queueOpensAt` and refuses
 * an earlier title (Room.queueClosedUntil). The owner always adds. When the
 * owner has switched suggestions off, the room says that instead, so this
 * gives null then. The room renders again when the time comes.
 */
export function useQueueWindow(programme, { isOwner, suggestionsEnabled }) {
	const opensAt = !isOwner && suggestionsEnabled && Number.isFinite(programme?.queueOpensAt)
		? programme.queueOpensAt
		: null;
	const [tick, setTick] = useState(0);
	const closed = opensAt != null && Date.now() < opensAt;

	useEffect(() => {
		if (!closed) return undefined;
		// A little after the time, so that it has come when the room renders.
		const timer = setTimeout(() => setTick(value => value + 1), Math.min(opensAt - Date.now() + 50, LONGEST_WAIT));
		return () => clearTimeout(timer);
	}, [closed, opensAt, tick]);

	return closed ? opensAt : null;
}
