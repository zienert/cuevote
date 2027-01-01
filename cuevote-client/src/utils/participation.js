// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { programmeErrorKey } from './programme.js';

/**
 * Whether this viewer is backed by a real account.
 *
 * `user` is truthy for guests too, so `user ? … : <sign in>` now means "has any
 * identity" — which hid the sign-in button from everyone who had not already
 * signed in. Anything that needs an account (creating a channel, the profile
 * and delete-account UI, connecting an AI) must ask this instead.
 */
export function isSignedIn(user) {
	return !!(user && !user.isGuest);
}

/**
 * A translation key for the code of a refusal, or null when we have none.
 */
export function participationErrorKey(code) {
	switch (code) {
		case 'LOGIN_REQUIRED': return 'errors.loginRequired';
		case 'ACCOUNT_REQUIRED': return 'errors.accountRequired';
		case 'MADE_FOR_KIDS': return 'errors.madeForKids';
		case 'VIDEO_BLOCKED': return 'errors.videoBlocked';
		case 'AGE_RESTRICTED': return 'errors.ageRestricted';
		case 'NOT_EMBEDDABLE': return 'errors.onlyOnYouTube';
		case 'NO_OTHER_VERSION': return 'errors.noOtherVersion';
		case 'NO_IDENTITY': return 'errors.sessionNotReady';
		case 'LINK_NOT_SUPPORTED': return 'errors.linkNotSupported';
		case 'SUGGESTIONS_OFF': return 'suggest.disabledPlaceholder';
		case 'SUGGESTED_TOO_SOON': return 'errors.tooFast';
		case 'TOO_MANY_WAITING': return 'errors.suggestionsWaiting';
		case 'QUEUE_FULL': return 'errors.queueFull';
		case 'RECENTLY_PLAYED': return 'errors.recentlyPlayed';
		case 'VIDEO_NOT_FOUND': return 'playlist.errorNotFound';
		case 'VIDEO_BANNED': return 'errors.videoBanned';
		// Needs the minutes (serverText).
		case 'VIDEO_TOO_LONG': return 'errors.videoTooLong';
		case 'MUSIC_ONLY': return 'errors.musicOnly';
		case 'LIVESTREAM': return 'errors.noLivestreams';
		case 'APPLE_MUSIC_UNAVAILABLE': return 'errors.appleMusicUnavailable';
		case 'APPLE_MUSIC_NOT_CONNECTED': return 'errors.appleMusicNotConnected';
		case 'APPLE_MUSIC_ROOM': return 'errors.appleMusicRoom';
		case 'APPLE_MUSIC_NOT_FOUND': return 'errors.appleMusicNotFound';
		case 'APPLE_MUSIC_LINK_UNSUPPORTED': return 'errors.appleMusicLinkUnsupported';
		case 'APPLE_MUSIC_NOT_IN_STOREFRONT': return 'errors.appleMusicNotInStorefront';
		case 'APPLE_MUSIC_CATALOG_ERROR': return 'errors.appleMusicCatalogError';
		case 'BANNED': return 'errors.banned';
		case 'REMOVED_FROM_ROOM': return 'errors.removedFromRoom';
		case 'ROOM_CLOSED': return 'errors.roomClosed';
		case 'REPORT_LIMIT': return 'errors.reportLimit';
		case 'REPORTS_OPEN': return 'errors.reportsOpen';
		case 'REPORTS_FULL': return 'errors.reportsFull';
		case 'TEXT_NOT_ALLOWED': return 'errors.textNotAllowed';
		case 'TARGET_GONE': return 'errors.targetGone';
		case 'CANNOT_TARGET_SELF': return 'errors.cannotTargetSelf';
		case 'BLOCK_LIMIT': return 'errors.blockLimit';
		case 'TERMS_OUTDATED': return 'errors.termsOutdated';
		case 'TERMS_REQUIRED': return 'errors.termsRequired';
		case 'SEARCH_PAUSED': return 'errors.searchPaused';
		case 'SEARCH_RATE_LIMITED': return 'errors.searchTooFast';
		case 'RATE_LIMITED': return 'errors.passwordLimit';
		case 'SERVER_BUSY': return 'errors.passwordBusy';
		case 'PASSWORD_REQUIRED': return 'lobby.enterPassword';
		case 'APPLE_SIGN_IN_OFF': return 'errors.signInUnavailable';
		case 'LOGIN_FAILED': return 'appleMusic.signInFailed';
		case 'ROOM_NOT_FOUND':
		case 'ROOM_DELETED': return 'app.channelNotFound';
		case 'SERVER_RESTARTING': return 'app.reconnecting';
		case 'PASSWORD_CHECK_FAILED':
		case 'IDENTITY_CHANGED':
		case 'VIDEO_UNVERIFIED':
		case 'UNREADABLE': return 'errors.failed';
		// Needs the time guests can add again, which the room knows (RoomBody).
		case 'QUEUE_OPENS_LATER': return 'suggest.opensAt';
		// The owner's programme editor: a change the server refused.
		default: return typeof code === 'string' && code.startsWith('PROGRAMME_') ? programmeErrorKey(code) : null;
	}
}

// Answers the server sends without a code, known by their words. One that is
// worded anew there would show in English: page-words.test.js, in the server's
// tests, fails until it is changed here, too.
const UNCODED = [
	[/^This channel has been deleted/, 'app.channelNotFound'],
	[/^Not connected to a channel/, 'errors.sessionNotReady'],
	[/^Submitted$/, 'suggest.submitted'],
	[/^(No suggestions found|Suggestions unavailable)/, 'suggestions.empty'],
	[/^Unknown video/, 'playlist.errorNotFound'],
	[/^Rate limit exceeded/, 'errors.tooFast'],
	[/^Voting is currently disabled/, 'errors.votingOff'],
	[/^(Failed to|Invalid|Server could not|Database|Unauthorized)\b/, 'errors.failed'],
];

/**
 * What an answer of the server says in the reader's language. One we have no
 * words for shows as the server wrote it.
 */
export function serverText({ code, message }, t) {
	if (code === 'QUEUE_OPENS_LATER') return t('suggest.disabledPlaceholder');
	const key = participationErrorKey(code);
	// The one answer with a number in it: the minutes a video may last.
	if (key) return t(key, code === 'VIDEO_TOO_LONG' ? { minutes: /\d+/.exec(message)?.[0] } : undefined);
	const uncoded = UNCODED.find(([words]) => words.test(message));
	return uncoded ? t(uncoded[1]) : message || t('errors.failed');
}

/**
 * A word to everybody in the channel from whoever runs the server (admin.js),
 * not the server's answer to this person. It shows as it was written.
 */
export function isAnnouncement(message) {
	return message?.type === 'info' && !/^(Submitted$|Processing deletion)/.test(message.message);
}

/**
 * Whether this viewer may vote and suggest in this room.
 *
 * Mirrors Room.canParticipate on the server. The server decides — this only
 * exists so the UI can explain the rule up front instead of letting someone tap
 * a vote button and collect an error toast.
 */
export function canParticipate(user, requireLogin) {
	if (!user) return false;
	if (requireLogin && user.isGuest) return false;
	return true;
}

/**
 * The first letter of a name, for a picture's stand-in. A whole letter as a
 * person reads it: "🦊 Fox" gives the fox, not half of its code.
 */
export function initialOf(name) {
	const text = (name || '').trim();
	if (!text) return '?';
	const first = typeof Intl !== 'undefined' && Intl.Segmenter
		? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)[Symbol.iterator]().next().value?.segment
		: Array.from(text)[0];
	return (first || '?').toLocaleUpperCase();
}

/**
 * The name to show for a signed-in user or a guest.
 *
 * The server names a guest "Guest ABCD" so that clients which know nothing
 * about guests still show something sensible. Anywhere the name is shown to a
 * person, translate the word instead — a German UI should greet a "Gast".
 */
export function displayName(user, t) {
	if (!user) return '';
	if (user.isGuest) {
		return user.guestTag ? `${t('track.guest')} ${user.guestTag}` : t('track.guest');
	}
	return user.name || '';
}

/**
 * The name to show next to a track for whoever suggested it.
 *
 * Guests have no account name, so the server sends a flag and a short tag and
 * the word itself is translated here — otherwise every guest in a German room
 * would be labelled "Guest".
 */
export function suggesterLabel(track, t) {
	if (!track) return null;
	if (track.suggestedByIsGuest) {
		return track.suggestedByGuestTag
			? `${t('track.guest')} ${track.suggestedByGuestTag}`
			: t('track.guest');
	}
	return track.suggestedByUsername || null;
}

/**
 * A person in a block or removal list, as the server names them: an
 * account's name, or a guest's tag after the translated word. Of somebody who
 * deleted their account and came back, the server keeps no name. What is left
 * is an account whose name nobody sees: the word filter hid it, or it has none.
 */
export function personLabel(item, t) {
	if (!item) return '';
	if (item.name) return item.name;
	if (item.nameNotKept) return t('safety.nameNotKept');
	return item.guestTag ? `${t('track.guest')} ${item.guestTag}` : t('safety.nameNotShown');
}

/**
 * Why a channel is not in the lobby, in the reader's language. The server says
 * it to the owner alone (lobbyNotice in moderation.js); nobody learns who
 * reported it or how many did.
 */
export function lobbyNoticeText(name, notice, t) {
	if (notice.kind === 'name') return t('safety.lobbyName', { name });
	// Between the reasons no comma, because some have one of their own, and no
	// semicolon: in Greek that is the question mark.
	const reasons = notice.reasons.map((reason) => t(`safety.reason.${reason}`)).join(' · ');
	return t('safety.lobbyReports', { name, reasons });
}
