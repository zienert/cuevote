// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useState } from 'react';

// The server's answers that turn a JOIN_ROOM for a protected room away
// (cuevote-server/index.js). Only the first one judges the password.
// 'RATE_LIMITED' and 'SERVER_BUSY' come with retryAfter in seconds.
export const JOIN_REFUSALS = ["PASSWORD_REQUIRED", "RATE_LIMITED", "SERVER_BUSY", "PASSWORD_CHECK_FAILED"];

const MAX_RETRIES = 3;

function createJoinRetry() {
	let retries = 0;
	let timer = null;

	const stop = () => {
		clearTimeout(timer);
		timer = null;
	};

	return {
		/** Sends the join again after `retryAfter` seconds. False after three times in a row. */
		schedule(retryAfter, send) {
			if (retries >= MAX_RETRIES) return false;
			retries += 1;
			stop();
			timer = setTimeout(() => {
				timer = null;
				send();
			}, Math.max(1, Number(retryAfter) || 5) * 1000);
			return true;
		},
		/** Whether a join is about to go out again. */
		isWaiting: () => timer !== null,
		stop,
		/** A new password, room or connection: the count starts again. */
		reset() {
			retries = 0;
			stop();
		},
	};
}

/**
 * Sends a join again that the server turned away without judging its
 * password, a few times. The same object for the life of the component.
 */
export function useJoinRetry() {
	const [joinRetry] = useState(createJoinRetry);
	useEffect(() => joinRetry.stop, [joinRetry]);
	return joinRetry;
}
