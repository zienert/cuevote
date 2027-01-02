// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// DEV-ONLY preview (route /__lobby-preview, gated by import.meta.env.DEV in
// main.jsx, not bundled in production). Renders the real Lobby without a
// backend: a mock socket answers LIST_ROOMS with YouTube and Apple Music
// channels, and the create dialog's Apple Music check is answered locally.
// A channel created here is added to the mock list instead of opening a room:
// after a moment, as the real server answers, the lobby starts anew with it.
// Arrow keys and Enter drive the same focus a TV remote does.
//
// Query parameters:
//   ?create      open the create dialog right away
//   ?apple=0     a server without Apple Music: the dialog offers YouTube only
//   ?signedOut   a first visit: not signed in, cookies not accepted
//   ?consent=... what is accepted on this device: 0 (nothing, though signed
//                in), apple (only Apple Music), no value (YouTube and Google,
//                with ?signedOut). The footer offers "Withdraw my consent"
//                only while there is one.
//   ?withdrawn   right after "Withdraw my consent": nothing is accepted, and
//                the page says so. Pressing it in the footer leads here too,
//                without deleting anything.
//   ?banner      the consent card is open (=signin: as a sign-in button asks
//                for it; "Sign in with Google" without a consent opens that
//                one as well). It takes the place of ?withdrawn.
//   ?returning   someone who agreed to the texts before they changed: the
//                card says what is new
//   ?hosts=...   all: every channel names its host; none: no channel does
//                (default: a few do, as in a real lobby)
//   ?conn=...    the connection: connecting, or problem (it does not come: the
//                card shows after 12 s). "Retry" connects.
//   ?offline     the device has no internet
//   ?data=...    a stress test (see __previewData.js): worst (the realistic
//                worst case for every value), empty, one, many (200
//                channels); a switch at the bottom changes it
//   ?long        some texts at twice their length (see __previewData.js)
//
// Thumbnails are generated SVGs, so the page loads nothing from YouTube or
// Apple, and the consents are the preview's own: nothing is stored or deleted.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Lobby } from './Lobby';
import { CookieConsent } from './CookieConsent';
import { WebSocketContext } from '../contexts/WebSocketContext';
import { SafetyProvider } from '../contexts/SafetyProvider';
import { ConsentContext } from '../contexts/ConsentContextValue';
import { Consent } from '../contexts/ConsentContext';
import { LanguageContext } from '../contexts/LanguageContextValue';
import { Language } from '../contexts/LanguageContext';
import { DEVELOPER_TOKEN_URL } from '../utils/musicKit';
import { DATA, WORST_CHANNELS, WORST_USER, withLongTexts } from './__previewData';
import { DataToggle } from './__PreviewDataToggle';

const HOST = { id: 'preview-host', name: 'Alex', email: 'alex@example.com', picture: null, ...(DATA === 'worst' ? WORST_USER : null) };
// Before the lobby renders: it asks navigator.onLine while rendering.
if (new URLSearchParams(window.location.search).has('offline')) {
	Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
}
// What the lobby gives every channel it creates.
const COLOR = 'from-gray-700 to-black';

// Stage-light stand-ins for video thumbnails, in the two shapes the server
// sends: YouTube's 320 × 180 picture, and (`old`) the 480 × 360 one of a title
// stored before, which has the same picture between two black bars.
function thumbnail(base, glowA, glowB, old = false) {
	const [width, height, top] = old ? [480, 360, 45] : [320, 180, 0];
	const picture = `x="0" y="${top}" width="${width}" height="${height - 2 * top}"`;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
		+ `<defs><radialGradient id="a" cx="22%" cy="18%" r="75%"><stop offset="0" stop-color="${glowA}"/><stop offset="1" stop-color="${glowA}" stop-opacity="0"/></radialGradient>`
		+ `<radialGradient id="b" cx="82%" cy="80%" r="70%"><stop offset="0" stop-color="${glowB}"/><stop offset="1" stop-color="${glowB}" stop-opacity="0"/></radialGradient></defs>`
		+ `<rect width="${width}" height="${height}" fill="#000"/><rect ${picture} fill="${base}"/><rect ${picture} fill="url(#a)"/><rect ${picture} fill="url(#b)"/></svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ?hosts: every channel names its host, or none does.
const HOSTS = new URLSearchParams(window.location.search).get('hosts');

// Shaped like the server's ROOM_LIST entries. Apple channels and channels with
// a password never carry a track there, so they never have a thumbnail. The
// host's line is there only where the host turned it on: an active channel
// sends '' without it, a sleeping one null. `line`: that text as an older app
// left it. `thumb: false`: a track whose picture the server does not have.
function channel(id, name, {
	provider = 'youtube', listeners = 0, active = listeners > 0, thumb = null, flag = 'international',
	isPublic = true, password = false, mine = false, host = null, track = ['Preview', 'Preview'], line,
} = {}) {
	const named = HOSTS === 'none' ? null : host || (HOSTS === 'all' ? 'Alex' : null);
	return {
		id,
		name,
		description: line === undefined || HOSTS ? (named ? `Hosted by ${named}` : (active ? '' : null)) : line,
		color: COLOR,
		listeners,
		currentTrack: thumb !== null && provider !== 'apple' && !password ? { thumbnail: thumb || null, title: track[0], artist: track[1] } : null,
		is_protected: password,
		isActive: active,
		language_flag: flag,
		provider,
		listedPublic: isPublic,
		mine,
	};
}

const DEMO_CHANNELS = [
	channel('yt-rooftop', 'Rooftop Saturday', { listeners: 14, thumb: thumbnail('#1a0b2e', '#ff6a3d', '#6b2bd9'), flag: 'de', host: 'Mia', track: ['Blinding Lights', 'The Weeknd'] }),
	channel('am-late', 'Late Night Vibes', { provider: 'apple', listeners: 6, mine: true }),
	channel('yt-kitchen', 'WG-Party Küche', { listeners: 9, thumb: thumbnail('#120d0a', '#ef4444', '#f97316', true), flag: 'at', mine: true, track: ['As It Was', 'Harry Styles'] }),
	channel('yt-indie', 'Indie Dinner Party', { listeners: 3, thumb: thumbnail('#0b1d2e', '#2dd4bf', '#1e3a8a'), flag: 'fr', track: ['Dance Monkey', 'Tones and I'] }),
	channel('yt-lofi', 'Lo-fi Study Session with Friends', { listeners: 2, thumb: thumbnail('#10151f', '#f59e0b', '#be185d'), flag: 'nl', host: 'Noor', track: ['Sunflower', 'Post Malone & Swae Lee'] }),
	channel('am-brunch', 'Sunday Brunch Jazz', { provider: 'apple', listeners: 1, flag: 'it' }),
	channel('am-abiball', 'Abiball Afterparty 2026', { provider: 'apple', active: false, flag: 'de', host: 'Jonas' }),
	channel('yt-90s', '90s Throwback', { active: false, flag: 'gb' }),
	channel('am-birthday', 'Birthday Surprise', { provider: 'apple', isPublic: false, password: true, flag: 'de', mine: true }),
	channel('yt-office', 'Office Friday', { listeners: 4, thumb: thumbnail('#0a1410', '#22c55e', '#0ea5e9'), isPublic: false, password: true, host: 'Kim', track: ['Levitating', 'Dua Lipa'] }),
	channel('am-pregame', 'Pregame', { provider: 'apple', isPublic: false, password: true, flag: 'ch' }),
];

const THUMBS = DEMO_CHANNELS.map((entry) => entry.currentTrack?.thumbnail).filter(Boolean);
const withThumb = (options) => ({ ...options, thumb: options.thumb === undefined ? null : typeof options.thumb === 'number' ? THUMBS[options.thumb % THUMBS.length] : options.thumb });

// The channels per ?data: the worst case, none, one, a busy evening's list.
const CHANNELS = {
	worst: WORST_CHANNELS.map(([name, options], i) => channel(`worst-${i}`, name, withThumb(options))),
	empty: [],
	one: [channel('only', 'WG-Party Küche', { listeners: 1, thumb: THUMBS[1], flag: 'at', mine: true })],
	many: Array.from({ length: 200 }, (_, i) => {
		const source = DEMO_CHANNELS[i % DEMO_CHANNELS.length];
		return { ...source, id: `many-${i}`, name: `${source.name} ${i + 1}`, listeners: Math.max(0, 60 - i) };
	}),
}[DATA] || DEMO_CHANNELS;

// The server's filters: private lists only channels with a password.
function listFor(channels, type) {
	if (type === 'my_channels') return channels.filter((c) => c.mine);
	if (type === 'private') return channels.filter((c) => !c.listedPublic && c.is_protected);
	return channels.filter((c) => c.listedPublic);
}

export default function LobbyPreview() {
	const params = useMemo(() => new URLSearchParams(window.location.search), []);
	const signedOut = params.has('signedOut');
	const appleOn = params.get('apple') !== '0';
	const openCreate = params.has('create');
	const connection = params.get('conn') || (params.has('offline') ? 'connecting' : '');

	const [channels, setChannels] = useState(CHANNELS);
	const [listType, setListType] = useState(null);
	const [lastMessage, setLastMessage] = useState(null);
	const [connected, setConnected] = useState(!connection);
	const [created, setCreated] = useState(0);

	useEffect(() => {
		if (listType) setLastMessage({ type: 'ROOM_LIST', payload: listFor(channels, listType) });
	}, [channels, listType]);

	const sendMessage = useCallback((message) => {
		if (message.type === 'LIST_ROOMS') {
			setListType(message.payload?.type || 'public');
		} else if (message.type === 'CREATE_ROOM') {
			const p = message.payload;
			setTimeout(() => {
				setChannels((current) => [
					channel(`new-${current.length}`, p.name, {
						provider: p.provider,
						listeners: 1,
						flag: p.languageFlag,
						isPublic: !p.isPrivate,
						password: Boolean(p.isPrivate && p.password),
						mine: true,
						// As the server does: the host's line only if asked for.
						host: p.showHost ? HOST.name : null,
					}),
					...current,
				]);
				setCreated((n) => n + 1);
			}, 900);
		}
		return connected;
	}, [connected]);

	const socket = useMemo(() => ({
		state: null,
		isConnected: connected,
		sendMessage,
		subscribe: () => () => {}, // no channel here refuses a join
		roomChangeWaits: () => false,
		lastError: null,
		lastErrorCode: null,
		lastErrorTimestamp: 0,
		lastMessage,
		clientId: 'preview',
		user: signedOut ? null : HOST,
		handleLoginSuccess: () => {},
		handleLogout: () => {},
		forgetJoin: () => {},
		clearMessage: () => setLastMessage(null),
		reconnectAttempt: connected ? 0 : (connection === 'problem' ? 5 : 0),
		forceReconnect: () => { setTimeout(() => setConnected(true), 1200); },
		connectionQuality: 'good',
		progressRef: { current: 0 },
		progressAtRef: { current: 0 },
		applePlayerLease: null,
	}), [sendMessage, lastMessage, signedOut, connected, connection]);

	// The cookie banner belongs to the real page around this one: keep it
	// closed. Nothing is accepted; the lobby below gets its own consent value,
	// and its own consent card (?banner, or asked for by the sign-in button).
	const outerConsent = Consent.useConsent();
	useEffect(() => {
		if (outerConsent.showBanner) outerConsent.setShowBanner(false);
	}, [outerConsent]);
	const [accepted, setAccepted] = useState(() => {
		const given = params.get('consent');
		// ?signedOut&consent: cookies accepted, not signed in yet.
		const youtube = given === '' || (given === null && !signedOut && !params.has('withdrawn'));
		return { youtube, apple: given === 'apple' };
	});
	const [withdrawn, setWithdrawn] = useState(params.has('withdrawn'));
	const [banner, setBanner] = useState(params.get('banner') === 'signin' ? 'for sign-in' : params.has('banner') ? 'open' : '');
	const consent = useMemo(() => ({
		...outerConsent,
		hasConsent: accepted.youtube,
		// The terms: agreed to with the consent, as on the real page.
		hasAgreed: accepted.youtube,
		isReturning: params.has('returning'),
		agree: () => {},
		hasAppleConsent: accepted.apple,
		canWithdraw: accepted.youtube || accepted.apple,
		showBanner: !!banner,
		askForConsent: () => setBanner('for sign-in'),
		postponeConsent: () => setBanner(''),
		giveConsent: () => {
			setAccepted((current) => ({ ...current, youtube: true }));
			setBanner('');
		},
		// The real one deletes what YouTube, Google and Apple have stored and
		// loads the start page anew. Here the lobby only gets the state after.
		withdrawConsent: () => {
			setAccepted({ youtube: false, apple: false });
			setWithdrawn(true);
		},
		withdrawn,
		closeWithdrawn: () => setWithdrawn(false),
	}), [outerConsent, accepted, withdrawn, banner, params]);
	const language = Language.useLanguage();
	const longLanguage = useMemo(() => ({ ...language, t: withLongTexts(language.t) }), [language]);

	// The dialog offers Apple Music when the token route answers JSON.
	useLayoutEffect(() => {
		if (!appleOn) return undefined;
		const realFetch = window.fetch;
		window.fetch = (input, init) => {
			const url = typeof input === 'string' ? input : input?.url || '';
			if (url.endsWith(DEVELOPER_TOKEN_URL)) {
				return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
			}
			return realFetch.call(window, input, init);
		};
		return () => { window.fetch = realFetch; };
	}, [appleOn]);

	useEffect(() => {
		if (!openCreate || signedOut) return undefined;
		const timer = setTimeout(() => document.getElementById('lobby-item-0')?.click(), 150);
		return () => clearTimeout(timer);
	}, [openCreate, signedOut]);

	return (
		<LanguageContext.Provider value={longLanguage}>
			<ConsentContext.Provider value={consent}>
				<WebSocketContext.Provider value={socket}>
					<SafetyProvider>
						<Lobby key={created} />
					</SafetyProvider>
					{banner && <CookieConsent onAccept={consent.giveConsent} onLater={consent.postponeConsent} forSignIn={banner === 'for sign-in'} />}
					<DataToggle many="200 channels" />
				</WebSocketContext.Provider>
			</ConsentContext.Provider>
		</LanguageContext.Provider>
	);
}
