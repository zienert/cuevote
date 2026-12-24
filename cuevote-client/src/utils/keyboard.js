// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

/** Whether somebody types on a touch screen, so that its keyboard may be up. */
export function isTyping() {
	return !!document.activeElement?.matches('input, textarea, [contenteditable="true"]')
		&& window.matchMedia('(pointer: coarse)').matches;
}

// The size of the window when the keyboard was last seen down.
let down = null;

/**
 * Whether the on-screen keyboard has taken its part of the window away, as it
 * does in the apps: somebody types, and the window only got lower. In a page
 * that the iPhone app zooms for larger text, the width rounds to one pixel more
 * or less then.
 */
export function isKeyboardUp() {
	const { innerWidth: width, innerHeight: height } = window;
	if (down && Math.abs(down.width - width) <= 1 && height < down.height && isTyping()) return true;
	down = { width, height };
	return false;
}
