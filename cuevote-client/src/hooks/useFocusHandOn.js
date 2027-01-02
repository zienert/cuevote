// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useLayoutEffect } from 'react';

const usable = (el) => el.isConnected && !el.disabled && el.getClientRects().length > 0 && !el.closest('[inert]');

/**
 * A row that leaves its list while it holds the focus hands it on, so that a
 * keyboard, a screen reader or a TV remote does not start at the top of the
 * page again. The focus goes to the row after it, else to the one before, else
 * to the first of `fallbacks` that is there.
 *
 * @param {{current: HTMLElement|null}} rowRef
 * @param {string} opener a selector: what takes the focus in every row
 * @param {string[]} fallbacks selectors
 */
export function useFocusHandOn(rowRef, opener, fallbacks) {
	useLayoutEffect(() => () => {
		// Runs before the row leaves the page, while the focus is still in it.
		const row = rowRef.current;
		if (!row || !row.contains(document.activeElement)) return;
		const openers = [...document.querySelectorAll(opener)];
		const at = openers.indexOf(row.querySelector(opener));
		const next = [...openers.slice(at + 1), ...openers.slice(0, Math.max(at, 0)).reverse()];
		setTimeout(() => {
			if (document.activeElement && document.activeElement !== document.body) return;
			const others = fallbacks.flatMap((selector) => [...document.querySelectorAll(selector)]);
			[...next, ...others].find(usable)?.focus();
		}, 0);
		// The selectors are the same ones for as long as the row is there.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
}
