// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { roomKey } from './leftProgrammes';

// The password this tab got into its channel with. The server asks for it at
// every join: after a gap in the connection, and after a reload, which a phone
// does by itself once it has dropped the page in the background. So it is kept
// as long as the tab is in that channel. The start page and any other channel
// forget it: whoever comes back through the browser's history is asked again.
const KEY = 'cuevote_channel_password';

export function channelPassword(roomId) {
	const kept = JSON.parse(sessionStorage.getItem(KEY));
	return kept?.room === roomKey(roomId) ? kept.password : undefined;
}

export function keepChannelPassword(roomId, password) {
	sessionStorage.setItem(KEY, JSON.stringify({ room: roomKey(roomId), password }));
}

export function forgetChannelPassword() {
	sessionStorage.removeItem(KEY);
}
