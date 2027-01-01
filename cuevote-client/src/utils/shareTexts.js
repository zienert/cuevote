// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { serverText } from './participation.js';

// Why a channel may turn a shared video away (share-endpoint.js on the server).
// For any other reason the app says only that the channel does not take it.
const REASONS = [
	'SUGGESTIONS_OFF', 'QUEUE_OPENS_LATER', 'QUEUE_FULL', 'TOO_MANY_WAITING', 'RECENTLY_PLAYED',
	'VIDEO_NOT_FOUND', 'VIDEO_UNVERIFIED', 'VIDEO_BANNED', 'VIDEO_BLOCKED', 'VIDEO_TOO_LONG', 'MUSIC_ONLY',
	'LIVESTREAM', 'NOT_EMBEDDABLE', 'AGE_RESTRICTED', 'MADE_FOR_KIDS',
	'APPLE_MUSIC_ROOM', 'APPLE_MUSIC_UNAVAILABLE', 'APPLE_MUSIC_NOT_CONNECTED',
	'APPLE_MUSIC_LINK_UNSUPPORTED', 'APPLE_MUSIC_NOT_IN_STOREFRONT', 'APPLE_MUSIC_CATALOG_ERROR',
];

/**
 * What the app says about a shared video, in the reader's language. Its share
 * target speaks while the page is not there. {title}, {channel} and {minutes}
 * stay as they are: the app fills them in.
 */
export function shareTexts(t) {
	return {
		sending: t('share.sending'),
		queued: t('share.queued'),
		waiting: t('share.waiting'),
		refused: t('share.refused'),
		tooSoon: t('errors.tooFast'),
		noLink: t('errors.linkNotSupported'),
		offline: t('share.offline'),
		noChannel: t('share.noChannel'),
		...Object.fromEntries(REASONS.map((code) => [code, serverText({ code }, t)])),
	};
}
