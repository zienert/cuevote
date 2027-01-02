// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The programme on the client: reading what the host types into the editor,
// and the plan the editor shows while a change is on its way to the server.
// The server (cuevote-server/programme.js) decides what plays and when.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// The limits the server checks (schemas.ProgrammeSavePayload, programme.js).
export const PROGRAMME_LIMITS = Object.freeze({
	title: 60,
	items: 100,
	seconds: 12 * 60 * 60,
	pastSlackMs: 60 * 1000,
	// How far ahead a block may be planned.
	leadMs: 60 * 24 * 60 * 60 * 1000,
});

// How long a new block stays ahead of now at least: a first link pasted at
// 19:58 must not plan a block for 20:00.
const FIRST_START_LEAD_MS = 30 * 60 * 1000;

// The server's refusals of a programme change that have words of their own;
// any other is "could not be saved".
const PROGRAMME_ERRORS = new Set([
	'PROGRAMME_INVALID', 'PROGRAMME_UNAVAILABLE', 'PROGRAMME_RUNNING',
	'PROGRAMME_IN_PAST', 'PROGRAMME_TOO_FAR', 'PROGRAMME_BAD_CUT',
]);

// Those that say what another text says already: a ban, and a word a channel's
// name must not have either.
const SHARED_ERRORS = new Map([
	['PROGRAMME_OVER', 'programme.endedTitle'],
	['PROGRAMME_BANNED', 'errors.banned'],
	['PROGRAMME_NAME', 'errors.textNotAllowed'],
]);

/** The translation key for the server's refusal of a programme change (a PROGRAMME_ code). */
export function programmeErrorKey(code) {
	return SHARED_ERRORS.get(code) ?? `programme.errors.${PROGRAMME_ERRORS.has(code) ? code : 'PROGRAMME_INVALID'}`;
}

/** The YouTube video id in a link. Null for anything else. */
export function parseVideoLink(input) {
	const text = String(input ?? '').trim();
	let url;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		return null;
	}
	const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');
	let id = null;
	if (host === 'youtu.be') {
		id = url.pathname.split('/')[1] || null;
	} else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
		if (url.pathname === '/watch') id = url.searchParams.get('v');
		else id = (url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/) || [])[1] || null;
	}
	return id && VIDEO_ID.test(id) ? id : null;
}

// What a chat or a page leaves around a link, or in it, without anyone seeing
// it: marks of the reading direction, and spaces and joints without a width.
const INVISIBLE = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * One line of what the host pasted, piece by piece: `{ text, id }`, where `id`
 * is the video of a link, or null. A bare video id counts only as the whole
 * line: in a sentence, any word of eleven letters ("Weihnachten") would pass
 * for one. A link begins a piece of its own also with nothing in front of it:
 * a phone pastes one link right behind the other. A full stop, a comma or a
 * bracket after a link is not part of it.
 */
export function linePieces(line) {
	const text = String(line ?? '').replace(INVISIBLE, '').trim();
	if (!text) return [];
	if (VIDEO_ID.test(text)) return [{ text, id: text }];
	return text.split(/\s+|(?=https?:\/\/)/i).filter(Boolean)
		.map(piece => ({ text: piece, id: parseVideoLink(piece.replace(/[^\w-]+$/, '')) }));
}

/** "1:23", or "1:02:03" from an hour on. */
export function formatTime(seconds) {
	const total = Math.max(0, Math.floor(Number(seconds) || 0));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = String(total % 60).padStart(2, '0');
	return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** The next full hour after `now`. */
export function nextFullHour(now = Date.now()) {
	const date = new Date(now);
	date.setMinutes(0, 0, 0);
	date.setHours(date.getHours() + 1);
	return date.getTime();
}

/** The start proposed for a new block: the first full hour at least 30 minutes ahead. */
export function firstStart(now = Date.now()) {
	return nextFullHour(now + FIRST_START_LEAD_MS);
}

const pad = (n) => String(n).padStart(2, '0');

/** The value of an <input type="date"> for `ms`, in the device's time zone. */
export function toDateInput(ms) {
	const date = new Date(ms);
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The value of an <input type="time"> for `ms`, in the device's time zone. */
export function toTimeInput(ms) {
	const date = new Date(ms);
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The moment a date and a time field name together, or null. */
export function fromDateTimeInputs(dateValue, timeValue) {
	const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue || '');
	const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeValue || '');
	if (!dateMatch || !timeMatch) return null;
	const [, y, mo, d] = dateMatch.map(Number);
	// A year below 1000 is one still being typed: the field reads the "2"
	// of 2027 as 0002, and Date makes that 1902.
	if (y < 1000) return null;
	const [, h, mi] = timeMatch.map(Number);
	const date = new Date(y, mo - 1, d, h, mi, 0, 0);
	return Number.isNaN(date.getTime()) ? null : date.getTime();
}

const HALF_A_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * The start a time names while the date is still the one the editor
 * `proposed` (ms): today, or tomorrow late in the evening. "23:50" is tonight,
 * whichever of the two the editor proposed, and "0:30" the night that comes.
 * A time that has passed today is tomorrow's if the editor proposed tomorrow;
 * else it stays in the past, and the page says so: a host who wants to begin
 * now and is a minute late must not get tomorrow. Null for no time.
 */
export function startAtTime(proposed, timeValue, now = Date.now()) {
	const today = fromDateTimeInputs(toDateInput(now), timeValue);
	if (today == null || today >= now - PROGRAMME_LIMITS.pastSlackMs) return today;
	if (toDateInput(proposed) <= toDateInput(now) && now - today <= HALF_A_DAY_MS) return today;
	const next = new Date(now);
	next.setDate(next.getDate() + 1);
	return fromDateTimeInputs(toDateInput(next.getTime()), timeValue);
}

/**
 * How many seconds an entry runs, the same rule as the server's entryLength:
 * from its start to its end or to the end of the video, 0 when it cannot play.
 * `info` is what the check said about the video (an item of the server's
 * programme), or null while YouTube has not answered.
 */
export function entryLength(entry, info) {
	if (!info || info.status !== 'ok') return 0;
	const videoEnd = info.duration > 0 ? info.duration : null;
	const end = entry.end != null ? (videoEnd ? Math.min(entry.end, videoEnd) : entry.end) : videoEnd;
	if (!end || end <= entry.start) return 0;
	return end - entry.start;
}

/**
 * When each entry begins, for the plan the host is editing: `infoByVideo`
 * maps a video id to what the check said. Entries the check has not answered
 * for yet count with no length, as on the server.
 */
export function planEntries(startsAt, entries, infoByVideo) {
	let at = startsAt;
	const planned = entries.map(entry => {
		const info = infoByVideo.get(entry.videoId) || null;
		const length = entryLength(entry, info);
		const item = { ...entry, info, length, startsAt: at };
		at += length * 1000;
		return item;
	});
	return { entries: planned, endsAt: at };
}

/** What a server-side programme says about each of its videos, by id. */
export function infoByVideo(programme) {
	const map = new Map();
	for (const item of programme?.items || []) {
		if (item.status != null && !map.has(item.videoId)) map.set(item.videoId, item);
	}
	return map;
}

/**
 * Whether the room holds only a list, of a block that is over, changed since
 * and not planned again. It ended before its start (cuevote-server/programme.js).
 */
export function isUnplanned(programme) {
	return programme.phase === 'ended' && programme.endsAt < programme.startsAt;
}

/** Whether the room's current track is an entry of a block. */
export function isProgrammeEntry(track) {
	return !!(track && track.programmeId);
}

/**
 * Where the player may seek or load a block's entry: the room's `position`
 * (seconds of the video), at most a second before the entry's end: a start
 * past it would play what the host cut away. The room's position can pass the
 * end while the switch to the next entry is on its way.
 */
export function entrySeekPosition(track, position) {
	if (!isProgrammeEntry(track) || !(track.end > 0)) return position;
	return Math.min(position, Math.max(track.start || 0, track.end - 1));
}

// How many entries of a running block the room's list names before it counts
// the rest. With three, the first title of the queue is still on a phone's
// screen below them, in the room and in the playlist view.
const SHOWN_ENTRIES = 3;

/**
 * What the room's list shows of the programme to this viewer, or null.
 * `entryPlays`: the room's current track is an entry of this block, and
 * `current` is that entry. `shown` are the entries after it the list names,
 * `more` how many it only counts, `linedUp` all that are still to come.
 */
export function programmeBlock(programme, currentTrack, isOwner) {
	if (!programme) return null;
	const { phase } = programme;
	// A block that is over says nothing to guests; the owner may plan the next.
	if (phase === 'ended' && !isOwner) return null;
	// Nor does a coming block in which nothing can play: YouTube has answered,
	// and it would end the moment it begins.
	if (phase === 'upcoming' && !isOwner && !programme.checking && programme.endsAt <= programme.startsAt) return null;
	// Only while an entry is the room's current track does `current` say where
	// the block is.
	const entryPlays = phase === 'running' && currentTrack?.programmeId === programme.id;
	const current = entryPlays ? programme.items[programme.current] : null;
	// An entry that cannot play has no length: the block skips it.
	const rest = entryPlays ? programme.items.slice(programme.current + 1).filter(item => item.length > 0) : [];
	// One entry more than that is named too: a line that counts a single video
	// takes the room of the video's own row.
	const shown = rest.length <= SHOWN_ENTRIES + 1 ? rest : rest.slice(0, SHOWN_ENTRIES);
	return { entryPlays, current, shown, more: rest.length - shown.length, linedUp: rest.length };
}
