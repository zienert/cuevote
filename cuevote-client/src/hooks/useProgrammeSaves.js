// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect, useRef } from 'react';

// As many as the server takes with a stop or a delete (schemas.js).
const MAX_SAVES = 20;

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
 * @param {(message: object) => void} sendMessage the provider's
 * @param {string|null|undefined} programmeId the id of the block the room shows
 */
export function useProgrammeSaves(sendMessage, programmeId) {
	// The ids of this tab's saves the room has not shown yet, oldest first.
	const unseen = useRef([]);

	// The room shows one of them: it and the ones before it are settled.
	useEffect(() => {
		const at = unseen.current.indexOf(programmeId);
		if (at >= 0) unseen.current = unseen.current.slice(at + 1);
	}, [programmeId]);

	const save = useCallback((plan) => {
		const id = newId();
		unseen.current = [...unseen.current, id].slice(-MAX_SAVES);
		sendMessage({ type: 'PROGRAMME_SAVE', payload: { ...plan, id } });
	}, [sendMessage]);

	const target = useCallback(
		() => ({ id: programmeId || null, saves: [...unseen.current] }),
		[programmeId],
	);

	return { save, target };
}
