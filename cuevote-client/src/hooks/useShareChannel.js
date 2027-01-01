// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useState } from 'react';
import { Language } from '../contexts/LanguageContext';
import { roomKey } from '../utils/leftProgrammes';
import { setShareChannel, takesShares } from '../utils/nativeBridge';
import { shareTexts } from '../utils/shareTexts';
import { useSafety } from './useSafety';
import { useWebSocketContext } from './useWebSocketContext';

// A ticket lasts twelve hours, and a party may be longer.
const RENEW_MS = 4 * 60 * 60 * 1000;

/**
 * While the page shows a channel in one of the apps: what somebody shares with
 * CueVote from another app goes into it. The app sends it with a ticket of the
 * server (share-tickets.js), because the page is in the background by then.
 *
 * @param {object} channel
 * @param {string} channel.roomId
 * @param {string} channel.name as the app names it to the person
 * @param {boolean} channel.isIn whether the server has let this page in
 */
export function useShareChannel({ roomId, name, isIn }) {
	const { isConnected, joins, user, sendMessage, subscribe } = useWebSocketContext();
	const { termsAccepted } = useSafety();
	const { t } = Language.useLanguage();
	const [ticket, setTicket] = useState(null);
	const userId = user?.id;

	// Nothing goes into the channel before this one, nor in the name of whoever
	// has signed out.
	useEffect(() => {
		const forget = () => {
			setTicket(null);
			setShareChannel(null);
		};
		forget();
		return forget;
	}, [roomId, userId]);

	// `joins`: a server that has restarted knows no ticket any more.
	// `termsAccepted`: a guest's ticket holds what they accepted by then.
	const asks = takesShares() && isConnected && isIn && !!userId;
	useEffect(() => {
		if (!asks) return undefined;
		const ask = () => sendMessage({ type: 'GET_SHARE_TICKET' });
		ask();
		const timer = setInterval(ask, RENEW_MS);
		return () => clearInterval(timer);
	}, [asks, roomId, userId, joins, termsAccepted, sendMessage]);

	useEffect(() => subscribe(({ type, payload }) => {
		if (type === 'SHARE_TICKET' && roomKey(payload.roomId) === roomKey(roomId)) setTicket(payload);
	}), [subscribe, roomId]);

	useEffect(() => {
		if (ticket) setShareChannel({ ticket: ticket.ticket, expiresAt: ticket.expiresAt, channel: name, texts: shareTexts(t) });
	}, [ticket, name, t]);
}
