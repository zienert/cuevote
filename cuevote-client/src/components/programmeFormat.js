// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// How the programme writes its times and days, for the strip under the player
// and for the editor. The reader's language decides the form, as with
// toLocaleTimeString: 20:04 where the day has 24 hours, 8:04 PM where it has
// twelve. The digits stay Latin, as everywhere else in the app, so a begin
// time and the length next to it are written in one system.

const formatters = new Map();

// Arabic and Hebrew run from right to left. The app does not turn for them
// yet, so the programme's own sentences take their direction where they
// stand: in a box running left to right, one with the word YouTube in it
// came out in the wrong order.
const RTL_LANGUAGES = new Set(['ar', 'he']);

/** The direction of a sentence in `language`: 'rtl', or undefined for the page's own. */
export function textDirection(language) {
	return RTL_LANGUAGES.has(language) ? 'rtl' : undefined;
}

function formatter(language, name, options) {
	// Serbian is written in Latin script here; a bare "sr" formats in Cyrillic.
	const locale = language === 'sr' ? 'sr-Latn' : language;
	const id = `${locale}|${name}`;
	let made = formatters.get(id);
	if (!made) {
		try {
			made = new Intl.DateTimeFormat(locale, { ...options(locale), numberingSystem: 'latn' });
		} catch {
			made = new Intl.DateTimeFormat('en', options('en'));
		}
		formatters.set(id, made);
	}
	return made;
}

// A clock with 24 hours keeps its leading zero (09:05), so the times of a list
// are all one width. One with twelve does not (9:05 AM).
function clockOptions(locale) {
	const twelve = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12;
	return { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit' };
}

/** The time of day of `ms`: "20:04". */
export function programmeClock(ms, language) {
	return formatter(language, 'clock', clockOptions).format(ms);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When something ends or opens, for a line read at `now`: its time of day,
 * with the date behind it from about a day ahead on, "9:18 PM (Dec 24)". The
 * time alone would name the next one that comes. In brackets the date fits
 * the words each language has for a time ("until", "at"); Hungarian hangs its
 * endings on the time, so there the date comes first.
 */
export function programmeMoment(ms, language, now = Date.now()) {
	const clock = programmeClock(ms, language);
	if (ms - now < DAY_MS - 60 * 1000) return clock;
	const date = formatter(language, 'date', () => ({ day: 'numeric', month: 'short' })).format(ms);
	return language === 'hu' ? `${date} ${clock}` : `${clock} (${date})`;
}

/** The day of `ms`, short, for a line that also names a time: "Fri, Dec 4". */
export function programmeDay(ms, language) {
	return formatter(language, 'day', () => ({ weekday: 'short', day: 'numeric', month: 'short' })).format(ms);
}

/** The day of `ms`, written out, for the editor: "Friday, December 4". */
export function programmeLongDay(ms, language) {
	return formatter(language, 'longDay', () => ({ weekday: 'long', day: 'numeric', month: 'long' })).format(ms);
}

/** Whether `ms` lies on the day of `now`, on this device's calendar. */
export function isSameDay(ms, now = Date.now()) {
	return new Date(ms).toDateString() === new Date(now).toDateString();
}
