// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

/**
 * Where the room is in its current track, in seconds: the position the
 * server last gave, counted on while the room runs. The server tells it
 * every few seconds, and at once when it changes by hand.
 *
 * @param {{ current: number }} progressRef the position the server last gave
 * @param {{ current: number }} progressAtRef when it gave it (Date.now())
 * @param {boolean} running the room plays and is not waiting for its host
 */
export function roomPositionNow(progressRef, progressAtRef, running) {
	const told = Number(progressRef?.current) || 0;
	if (!running || !progressAtRef?.current) return told;
	return told + Math.max(0, (Date.now() - progressAtRef.current) / 1000);
}

// How much further behind the room than usual, or ahead of it, a device may
// play before it jumps, in seconds.
const BEHIND_S = 5;
const AHEAD_S = 3;
// A start that took longer is not how this device loads (an advertisement, a
// lost connection): one jump then shows how it does.
const SLOW_START_S = 10;

/** A video that has just been put into the player: nothing is known of it yet. */
export const NEW_IN_PLAYER = { usual: 0, known: false, jumped: false, jump: false };

/**
 * Whether a device that plays should jump to where the room is. Loading takes
 * time, after a jump as much as after a start, so a slow device ends up behind
 * the room each time. Held to the room more closely than that, it would jump
 * on and on instead of playing: the first look at a video that plays tells how
 * far behind this device usually is, and it may stay about there.
 *
 * @param {typeof NEW_IN_PLAYER} place what the last look returned
 * @param {number} behind how far behind the room the device plays, in seconds
 * @returns {typeof NEW_IN_PLAYER} to keep for the next look; jump: do it now
 */
export function placeInRoom({ usual, known, jumped }, behind) {
	if (!known) {
		usual = jumped ? behind : Math.min(Math.max(behind, 0), SLOW_START_S);
		known = true;
	}
	const jump = behind > Math.max(usual, 0) + BEHIND_S || behind < Math.min(usual, 0) - AHEAD_S;
	return jump ? { usual, known: false, jumped: true, jump } : { usual, known, jumped, jump };
}
