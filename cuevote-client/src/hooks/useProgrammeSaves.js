// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect } from 'react';

// As many as the server takes with a stop or a delete (schemas.js). A
// connection that died without closing takes saves for at most some 17
// seconds, until the heartbeat closes it, and the editor saves at most every
// 0.7 seconds: some 25 saves.
const MAX_SAVES = 50;

// The ids of this tab's saves a channel has not shown yet, oldest first, by
// channel, spelled as the provider compares rooms. They last as long as the
// tab: a host who goes to the lobby or to another channel and comes back
// still names them, and an id names no block in another channel.
const unseenByRoom = new Map();
const roomKey = (roomId) => String(roomId ?? '').trim().toLowerCase();

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID
	? crypto.randomUUID()
	: `save-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Sends the programme editor's saves, each under an id of its own, and names
 * the block a stop or a delete is meant for.
 *
 * That is the block the room shows, or one of this tab's saves the room has
 * not shown yet: a save can reach the server while its answer is lost with
 * the connection, and the id it carries stays the block's id, also after a
 * restart of the server. A stop or a delete that waited out a dead connection
 * so hits no block another device planned meanwhile.
 *
 * A save that waited for a connection and was replaced before it had one
 * never reached the server: it leaves the list.
 *
 * @param {(message: object) => void} sendMessage the provider's
 * @param {(type: string) => object|null} unsentRoomChange the provider's
 * @param {string|undefined} roomId the channel the page is in
 * @param {string|null|undefined} programmeId the id of the block the room shows
 */
export function useProgrammeSaves(sendMessage, unsentRoomChange, roomId, programmeId) {
	const room = roomKey(roomId);

	// The room shows one of them: it and the ones before it are settled.
	useEffect(() => {
		const unseen = unseenByRoom.get(room) || [];
		const at = unseen.indexOf(programmeId);
		if (at >= 0) unseenByRoom.set(room, unseen.slice(at + 1));
	}, [room, programmeId]);

	const save = useCallback((plan) => {
		// A save still waiting for a connection never goes out: this one
		// replaces it.
		const replaced = unsentRoomChange('PROGRAMME_SAVE')?.payload?.id;
		const id = newId();
		const next = [...(unseenByRoom.get(room) || []).filter(known => known !== replaced), id];
		// Over the limit, the first one stays: it went out closest to the
		// last answer, so a connection that died took it in most likely.
		unseenByRoom.set(room, next.length > MAX_SAVES ? [next[0], ...next.slice(1 - MAX_SAVES)] : next);
		sendMessage({ type: 'PROGRAMME_SAVE', payload: { ...plan, id } });
	}, [room, sendMessage, unsentRoomChange]);

	const target = useCallback(
		() => ({ id: programmeId || null, saves: [...(unseenByRoom.get(room) || [])] }),
		[room, programmeId],
	);

	return { save, target };
}
