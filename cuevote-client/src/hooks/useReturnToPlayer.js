// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useRef } from "react";

// Nobody has used the page for this long: it may go back to the player.
const IDLE_MS = 8 * 1000;
const SIGNS = ["pointerdown", "pointermove", "wheel", "touchmove", "scroll", "keydown"];

/**
 * Takes a page back to its player by itself when a video waits for that. A
 * video may start by itself only in view, and the device somebody left
 * scrolled down to the list may be the one whose sound fills the room.
 *
 * @param {boolean} isAway the player is scrolled out of view
 * @param {boolean} waits a video waits for it to be back
 * @param {() => void} goBack scrolls there; kept from render to render
 */
export function useReturnToPlayer(isAway, waits, goBack) {
	const usedAtRef = useRef(0);
	useEffect(() => {
		if (!isAway) return undefined;
		usedAtRef.current = Date.now();
		const used = () => { usedAtRef.current = Date.now(); };
		SIGNS.forEach((sign) => window.addEventListener(sign, used, { passive: true, capture: true }));
		return () => SIGNS.forEach((sign) => window.removeEventListener(sign, used, { capture: true }));
	}, [isAway]);
	useEffect(() => {
		if (!isAway || !waits) return undefined;
		const look = () => { if (Date.now() - usedAtRef.current >= IDLE_MS) goBack(); };
		look();
		const again = setInterval(look, 1000);
		return () => clearInterval(again);
	}, [isAway, waits, goBack]);
}
