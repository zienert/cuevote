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

// How far from the room a device may play before it jumps there, in seconds.
export const AWAY_S = 3;
// And one that stood still, when it goes on: that jump breaks nothing off, and
// without it the device would stay as far behind as the pause was long.
export const AWAY_AT_START_S = 1;

/**
 * Whether somebody moved the video in the player itself since the last look,
 * with YouTube's bar or a key: it went back, or on faster than the clock. A
 * slow device only falls behind.
 *
 * @param {{ here: number, at: number }} look where the device was, and when
 * @param {number} here where it is now, in seconds
 */
export const wasMovedHere = (look, here) =>
	here < look.here - 1 || here - look.here > (Date.now() - look.at) / 1000 + AWAY_S;

// No jump counts as slower than this: a lost connection is no slow device.
const SLOWEST_S = 10;
// Slow starts and jumps within this time may have met one gap in the connection.
const ONE_GAP_MS = 30 * 1000;

/** A device that has not jumped yet. A jump counts as free until two show their cost. */
export const NEW_DEVICE = { cost: 0, last: 0, slowSince: null, movedAt: 0, from: null, jump: false };

/**
 * The player was told to play from a position. The next look at it tells how
 * long that took.
 *
 * @param {typeof NEW_DEVICE} device what is known of the device
 * @param {number} to the position, in seconds
 * @param {boolean} jumped within its video, not into a new one
 */
export function sentTo(device, to, jumped) {
	const at = Date.now();
	return { ...device, from: { to, jumped, at }, movedAt: at, jump: jumped };
}

/**
 * Whether a device should jump to where the room is. A jump has to load, as a
 * start does: a slow device is silent for seconds and ends as far behind the
 * room. Held to the room too closely, it would jump on and on instead of
 * playing. So a jump has to win more than it costs. One slow jump alone shows
 * no slow device: it may have met a gap in the connection. The time before it
 * must have been slow as well, be it a jump or a start. A start never raises
 * the cost: a slow one may have been an advertisement. Were all the slow ones
 * close together, the device jumps once more after a while: one gap in the
 * connection does not keep it behind for the rest of a long video.
 *
 * @param {typeof NEW_DEVICE} device what the last look returned
 * @param {number} room where the room is, in seconds
 * @param {number} here where the device is
 * @param {boolean} still paused by its viewer, or not playing yet: it moves
 *   along with the room, so that it goes on near it
 * @param {number} away how far from the room a still device may stay
 * @returns {typeof NEW_DEVICE} to keep for the next look; jump: do it now
 */
export function placeInRoom(device, room, here, still, away = AWAY_S) {
	const { from, movedAt } = device;
	let { cost, last, slowSince } = device;
	if (still) return { ...device, from: null, jump: Math.abs(room - here) > away };
	if (from) {
		const since = (Date.now() - from.at) / 1000;
		// Right after a jump the player still tells its old place. What the
		// room did since is no news either, unless it was moved by hand again.
		if (from.jumped && since < 1 && Math.abs(room - from.to - since) < 1.5) return { ...device, jump: false };
		// By the clock, not by the room: it may have been moved by hand since.
		const took = Math.min(Math.max(since - (here - from.to), 0), SLOWEST_S);
		cost = Math.min(took, from.jumped ? last : cost);
		last = took;
		slowSince = took > AWAY_S ? slowSince ?? from.at : null;
	}
	const oneGap = cost > AWAY_S && slowSince !== null && movedAt - slowSince < ONE_GAP_MS;
	const worthIt = oneGap && Date.now() - movedAt > ONE_GAP_MS ? AWAY_S : 2 * cost + AWAY_S;
	const now = { cost, last, slowSince, movedAt, from: null, jump: false };
	return room - here > worthIt || here - room > AWAY_S ? sentTo(now, room, true) : now;
}
