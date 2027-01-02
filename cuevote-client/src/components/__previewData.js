// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// DEV-ONLY: the data of the two previews (/__lobby-preview, /__room-preview)
// for a stress test. The demo data is kind: names that fit, small counts,
// every field filled in. ?data=... swaps it at the mock socket, where the
// demo data comes from too:
//
//   ?data=worst   the realistic worst case for every value at once: the
//                 longest name the server accepts, a word that cannot break,
//                 one-letter names, other scripts, emoji, missing fields,
//                 text that looks like markup, big and negative counts
//   ?data=empty   nothing there
//   ?data=one     a single entry, every count at 1
//   ?data=many    the realistic upper bound (300 titles, 200 channels)
//
// With ?data in the address a plain switch shows at the bottom of the page
// (__PreviewDataToggle.jsx).
//
// And for the texts, at the place they come from (the language's t()):
//
//   ?long         the texts that ask for a consent, the footer's entries, the
//                 note that the consent is withdrawn and the create dialog's
//                 line about the host at twice their length, as a language
//                 with long words has them
const PARAMS = new URLSearchParams(window.location.search);
export const STATES = ['demo', 'worst', 'empty', 'one', 'many'];
// The switch shows only when the address asks for a dataset.
export const SHOW_SWITCH = PARAMS.has('data');
export const DATA = STATES.includes(PARAMS.get('data')) ? PARAMS.get('data') : 'demo';

const LONG_TEXTS = new Set([
	'lobby.terms', 'cookie.withdraw', 'cookie.withdrawnTitle', 'cookie.withdrawnBody', 'cookie.withdrawnAppleHost', 'lobby.listedNote', 'lobby.showHost',
	'cookie.title', 'cookie.signInName', 'cookie.later', 'cookie.accept', 'cookie.load', 'join.youtubeTitle', 'join.appleTitle', 'join.accept',
	'consent.box', 'consent.details', 'consent.detailsIOSApp', 'consent.autoplay', 'consent.withdraw', 'consent.changed', 'consent.agreeByJoining', 'consent.agreeByAccepting',
	'appleMusic.contentNotice', 'appleMusic.contentAccept',
]);
export const withLongTexts = (t) => (PARAMS.has('long')
	? (key, params) => (LONG_TEXTS.has(key) ? `${t(key, params)} ${t(key, params)}` : t(key, params))
	: t);

// The longest channel name the server takes is 100 characters (schemas.js).
export const WORST_CHANNEL_NAME = 'Geburtstagsüberraschungsparty für Aleksandra & Konstantin – Dachterrasse, 3. Stock (bitte leise) 🎉';

// [title, artist]. YouTube titles end at 100 characters, Apple Music's
// classical titles run longer. null: the field is missing, as after the
// server's daily clean-up of old data from YouTube.
export const WORST_SONGS = [
	['Symphony No. 9 in D Minor, Op. 125 "Choral": IV. Finale. Presto – Allegro assai – Rezitativo (Ode to Joy)', 'Berliner Philharmoniker, Herbert von Karajan, Wiener Singverein, Gundula Janowitz & Walter Berry'],
	['Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz', 'K'],
	['X', 'Nicky Jam & J Balvin'],
	['Đừng Làm Trái Tim Anh Đau', 'Sơn Tùng M-TP'],
	['残酷な天使のテーゼ', '高橋洋子'],
	['تملي معاك', 'عمرو دياب'],
	['<b>Bold</b> &amp; Beautiful **live** <script>alert(1)</script>', 'Tom & Jerry <i>feat.</i> "Quotes"'],
	['🔥🔥🔥 SUMMER HITS 2026 MEGA MIX 🔥🔥🔥 Best Of Deep House | Tropical | Chill Out (Official Video) [4K]', 'MusicChannelOfficialVEVO_TopHitsWorldwide2026'],
	['Untitled', null],
	[null, null],
	['Intro', 'The xx'],
	['Intro', 'The xx'],
	['  Leading   and   trailing   spaces  ', 'dana'],
	['Sommernachtstraum am Baggersee – das komplette Wohnzimmerkonzert mit allen Zugaben (Live-Mitschnitt in voller Länge)', 'Wohnzimmerkonzerte Niederrhein'],
	['เพลงรักริมทะเลยามเย็น (มิวสิกวิดีโออย่างเป็นทางการ)', 'ดนตรีริมทะเล'],
];

// Who suggested it: a long name, a short one, a guest, emoji first, a name
// with a suffix, right-to-left, nobody.
export const WORST_SUGGESTERS = [
	{ suggestedByUsername: 'Aleksandra Wiśniewska-Kowalczyk' },
	{ suggestedByUsername: 'Jo' },
	{ suggestedByIsGuest: true, suggestedByGuestTag: 'K7QF' },
	{ suggestedByUsername: '👩🏽‍💻 Priya' },
	{ suggestedByUsername: 'Christopher Alexander Montgomery III' },
	{ suggestedByUsername: 'نور الهدى عبد الرحمن' },
	{},
];

// A count that needs a separator, one that is about to gain a digit (vote it
// up), one, zero, and below zero.
export const WORST_SCORES = [1284, 99, 12, 1, 0, 0, -1, -12, 3, 2, 1, 0, 0];

// A picture that fails to load: the fallback has to show.
export const BROKEN_PICTURE = 'data:image/png;base64,AAAA';
export const WORST_USER = { name: 'Christopher Alexander Montgomery III', picture: BROKEN_PICTURE };

// [name, options] for the lobby's channel(): see __LobbyPreview.jsx.
export const WORST_CHANNELS = [
	[WORST_CHANNEL_NAME, { listeners: 1284, thumb: 0, flag: 'de', mine: true, host: WORST_USER.name, track: WORST_SONGS[0] }],
	['Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz', { provider: 'apple', listeners: 1, flag: 'de', mine: true, host: 'Aleksandra Wiśniewska-Kowalczyk' }],
	['Jo', { active: false, flag: 'zz', host: 'K' }],
	// Lines that older apps wrote for accounts without a name. None of them
	// may show "null" or an empty "Hosted by".
	['週末カラオケパーティー！みんなで歌おう', { listeners: 12, thumb: 1, flag: 'jp', track: WORST_SONGS[4], line: 'Hosted by null' }],
	['سهرة الخميس مع الأصدقاء', { listeners: 3, thumb: 2, flag: 'sa', host: 'نور الهدى عبد الرحمن', track: WORST_SONGS[5] }],
	['<b>Bold</b> &amp; **Beautiful** <script>alert(1)</script>', { listeners: 2, thumb: 3, track: WORST_SONGS[6], line: 'Hosted by undefined' }],
	['🦊🔥🎉', { provider: 'apple', listeners: 7, line: 'Hosted by ' }],
	['Party', { listeners: 5, thumb: 4, flag: 'gb', track: WORST_SONGS[2] }],
	['Party', { listeners: 5, thumb: 4, flag: 'gb', track: WORST_SONGS[2], line: 'null' }],
	// A long title and one in Thai under their stills; a track without a
	// picture and one whose picture does not load: both cards are plain.
	['Wohnzimmer', { listeners: 8, thumb: 0, flag: 'de', track: WORST_SONGS[13] }],
	['บ้านริมทะเล', { listeners: 4, thumb: 1, flag: 'th', track: WORST_SONGS[14] }],
	['Kein Bild', { listeners: 2, thumb: false, flag: 'de', track: WORST_SONGS[13] }],
	['Bild lädt nicht', { listeners: 2, thumb: BROKEN_PICTURE, flag: 'de', track: WORST_SONGS[14] }],
	['Đêm Nhạc Trẻ Sài Gòn', { listeners: 12345, thumb: 5, flag: 'vn', isPublic: false, password: true, mine: true }],
	['  Sam   Lee ', { provider: 'apple', isPublic: false, password: true, flag: 'us' }],
];
