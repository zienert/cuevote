// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// DEV-ONLY preview (route /__programme-preview, gated by import.meta.env.DEV in
// main.jsx, not bundled in production). The programme in the room's list,
// its editor and its row in the settings, with mock data and no backend:
// a mock server holds the block, takes what the editor saves and answers with
// made-up checks. Nothing is loaded from YouTube: the player is a still
// stand-in, and the stills of the videos are generated SVG.
//
// Query parameters (the switch at the bottom sets them too):
//   ?state=...     which state, see STATES below (default editor-mixed)
//   ?data=worst    the realistic worst case for every value at once: 100
//                  entries, the longest titles YouTube takes, a word that
//                  cannot break, other scripts, right-to-left, emoji, text
//                  that looks like markup, missing fields, lengths and parts
//                  of hours, every answer of the check
//   ?owner=1|0     the room as the owner or as a guest sees it (default: as
//                  the state needs it)
//   ?list=open|min the room's list open or minimised (default: as the state
//                  needs it). The programme shows only with the list open;
//                  minimised, the room is the video and the player bar
//   ?lang=de       the language
//   ?chrome=0      without the switch, for screenshots
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PropTypes from 'prop-types';
import { ConsentContext } from '../contexts/ConsentContextValue';
import { Consent } from '../contexts/ConsentContext';
import { Language } from '../contexts/LanguageContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { planEntries, programmeBlock } from '../utils/programme';
import { ProgrammePage } from './ProgrammePage';
import { SettingsView } from './SettingsView';
import { PlaybackControls } from './PlaybackControls';
import { PlaylistView } from './PlaylistView';
import { Queue } from './Queue';

const STATES = [
	['editor-empty', 'Editor: empty'],
	['editor-mixed', 'Editor: check results'],
	['editor-help', 'Editor: the help is open'],
	['editor-running', 'Editor: the block runs'],
	['editor-delete', 'Editor: delete?'],
	['editor-error', 'Editor: error from the server'],
	['editor-ended', 'Editor: the last block is over'],
	['editor-offline', 'Editor: no connection'],
	['strip-today', 'List: upcoming today'],
	['strip-later', 'List: upcoming another day'],
	['strip-switch-on', 'Video view: block runs, Play waits'],
	['strip-on', 'List: block runs, switched on'],
	['strip-venue', 'List: venue view, no player'],
	['strip-ended', 'List: ended, for the owner'],
	['settings', 'Settings: the programme row'],
];
// A room of the preview opens with its list open, where the programme is (the
// real room opens with the list minimised). Only this state opens as
// the video view: a device nobody switched on yet.
const LIST_MINIMISED = 'strip-switch-on';

const read = () => new URLSearchParams(window.location.search);

// Stand-ins for the stills of the videos and for cover art.
const PALETTES = [
	['#1a0b2e', '#ff6a3d', '#6b2bd9'], ['#0b1d2e', '#2dd4bf', '#1e3a8a'], ['#120d0a', '#ef4444', '#f97316'],
	['#10151f', '#f59e0b', '#be185d'], ['#0a1410', '#22c55e', '#0ea5e9'], ['#1f1021', '#ec4899', '#8b5cf6'],
	['#0f172a', '#38bdf8', '#f472b6'], ['#1c1917', '#facc15', '#ea580c'], ['#111827', '#a78bfa', '#34d399'],
];
function still(index, width = 320, height = 180) {
	const [base, glowA, glowB] = PALETTES[index % PALETTES.length];
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
		+ `<defs><radialGradient id="a" cx="20%" cy="15%" r="80%"><stop offset="0" stop-color="${glowA}"/><stop offset="1" stop-color="${glowA}" stop-opacity="0"/></radialGradient>`
		+ `<radialGradient id="b" cx="85%" cy="85%" r="75%"><stop offset="0" stop-color="${glowB}"/><stop offset="1" stop-color="${glowB}" stop-opacity="0"/></radialGradient></defs>`
		+ `<rect width="${width}" height="${height}" fill="${base}"/><rect width="${width}" height="${height}" fill="url(#a)"/><rect width="${width}" height="${height}" fill="url(#b)"/></svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// Video ids as the server takes them: eleven characters.
const videoId = (index) => `preview${String(index).padStart(4, '0')}`;

// [title, channel, seconds, what the check says]. null as the answer: YouTube
// has not answered yet.
const DEMO = [
	['...Baby One More Time', 'Britney Spears', 236, 'ok'],
	['Torn', 'Natalie Imbruglia', 245, 'ok'],
	['Macarena', 'Los Del Rio', 252, 'ok'],
	['Insomnia', 'Faithless', 215, null],
	['Killing Me Softly', 'Fugees', 284, 'ok'],
	['Wannabe', 'Spice Girls', 173, 'not_embeddable'],
	['Barbie Girl', 'Aqua', 197, 'ok'],
	['Freed from Desire', 'Gala', 211, 'region_blocked'],
	[null, null, 0, 'missing'],
	[null, null, 0, 'unknown'],
	['Bitter Sweet Symphony', 'The Verve', 275, 'ok'],
	['Narcotic', 'Liquido', 237, 'ok'],
];
// The second entry plays a part of its video.
const DEMO_CUTS = { 1: { start: 12, end: 221 } };

// The first rows are what is on screen, so the different breaks are spread
// over them. A title on YouTube ends at 100 characters.
const WORST = [
	['Los Del Rio - Macarena (Bayside Boys Remix) (Official Music Video) [Remastered in 4K Ultra HD 60 FPS]', 'LosDelRioOfficialVEVO_TopHitsWorldwide1996', 252, 'ok'],
	['Rindfleischetikettierungsüberwachungsaufgabenübertragungsgesetz', 'K', 43199, 'ok'],
	['X', 'Nicky Jam & J Balvin', 9, 'ok'],
	['残酷な天使のテーゼ', '高橋洋子', 245, 'region_blocked'],
	['تملي معاك', 'عمرو دياب', 284, 'ok'],
	['<b>Bold</b> &amp; Beautiful **live** <script>alert(1)</script>', 'Tom & Jerry <i>feat.</i> "Quotes"', 173, 'not_embeddable'],
	['🔥🔥🔥 90s MEGA MIX 🔥🔥🔥 Best Of Eurodance | Pop | Rock (Official Video) [4K]', null, 7200, 'ok'],
	['Mr. Vain', 'Culture Beat', 257, null],
	[null, 'A channel whose video lost its title', 211, 'ok'],
	['Đừng Làm Trái Tim Anh Đau', 'Sơn Tùng M-TP', 275, 'age_restricted'],
	['Intro', 'The xx', 127, 'ok'],
	['Intro', 'The xx', 127, 'ok'],
	['24/7 lofi hip hop radio, beats to relax and study to', 'Lofi Girl', 0, 'live'],
	[null, null, 0, 'missing'],
	[null, null, 0, 'unknown'],
	['  Leading   and   trailing   spaces  ', 'dana', 237, 'ok'],
];
const WORST_CUTS = {
	// A part of hours, one that starts behind the end of its video, one from a
	// start to the end.
	1: { start: 3600, end: 9000 },
	2: { start: 30, end: null },
	4: { start: 95, end: null },
};
// The longest name the server takes is 60 characters.
const WORST_NAME = 'Geburtstagsüberraschung für Aleksandra & Konstantin, 3. Stock';

function catalogue(data) {
	const source = data === 'worst'
		// A block holds at most 100 videos.
		? Array.from({ length: 100 }, (_, index) => WORST[index % WORST.length])
		: DEMO;
	const cuts = data === 'worst' ? WORST_CUTS : DEMO_CUTS;
	const items = [];
	const checks = new Map();
	const waiting = [];
	source.forEach(([title, artist, duration, status], index) => {
		const id = videoId(index);
		items.push({ videoId: id, start: 0, end: null, ...(cuts[index] || null) });
		const mayHaveOther = ['not_embeddable', 'age_restricted'].includes(status);
		// Every sixth video has no picture: its row shows the empty box.
		const check = { status: status || 'ok', duration, title, artist, thumbnail: index % 6 === 0 && index > 0 ? null : still(index), ...(mayHaveOther && { mayHaveOther }) };
		if (status) checks.set(id, check);
		else waiting.push([id, check]);
	});
	return { items, checks, waiting };
}

const at = (days, hours, minutes = 0) => {
	const date = new Date();
	date.setDate(date.getDate() + days);
	date.setHours(hours, minutes, 0, 0);
	return date.getTime();
};
// Later today: the evening, or the next full hour once the evening has begun.
function laterToday() {
	const evening = at(0, 20);
	if (Date.now() < evening - 60 * 1000) return evening;
	const next = new Date();
	next.setMinutes(0, 0, 0);
	next.setHours(next.getHours() + 1);
	return next.getDate() === new Date().getDate() ? next.getTime() : at(0, 23, 59);
}

// What a state starts from.
function world(state, data, lang) {
	const { items, checks, waiting } = catalogue(data);
	const name = data === 'worst' ? WORST_NAME : (lang === 'de' ? '90er-Block' : '90s block');
	const plan = (startsAt) => ({ id: 'preview-block-1', title: name, startsAt, items });
	const base = {
		view: state.startsWith('editor') ? 'editor' : state === 'settings' ? 'settings' : 'room',
		plan: plan(at(1, 20)),
		checks,
		waiting,
		mode: 'upcoming',
		owner: state.startsWith('editor') || state === 'settings',
		venue: false,
		switchedOn: false,
		paused: false,
		connected: true,
		error: null,
	};
	switch (state) {
		case 'editor-empty': return { ...base, plan: null, checks: new Map(), waiting: [] };
		case 'editor-running': return { ...base, plan: plan(at(0, 20)), mode: 'running' };
		case 'editor-error': return { ...base, error: 'PROGRAMME_TOO_FAR' };
		case 'editor-ended': return { ...base, plan: plan(at(0, 18)), mode: 'ended' };
		case 'editor-offline': return { ...base, connected: false };
		case 'strip-today': return { ...base, plan: plan(laterToday()) };
		case 'strip-later': return { ...base, plan: plan(at(4, 20)) };
		case 'strip-switch-on': return { ...base, plan: plan(at(0, 20)), mode: 'running' };
		case 'strip-on': return { ...base, plan: plan(at(0, 20)), mode: 'running', switchedOn: true };
		case 'strip-venue': return { ...base, plan: plan(at(0, 20)), mode: 'running', venue: true };
		case 'strip-ended': return { ...base, plan: plan(at(0, 18)), mode: 'ended', owner: true };
		default: return base;
	}
}

// The programme as the server shows it (projectProgramme in
// cuevote-server/programme.js), made from the mock's plan and checks.
function project({ plan, checks, waiting, mode }) {
	if (!plan) return null;
	const planned = planEntries(plan.startsAt, plan.items, checks);
	// A block that runs is at its fourth entry that plays.
	const playing = planned.entries.map((entry, index) => (entry.length > 0 ? index : -1)).filter(index => index >= 0);
	const current = mode === 'running' && playing.length > 0 ? playing[Math.min(3, playing.length - 1)] : -1;
	return {
		id: plan.id,
		title: plan.title,
		startsAt: plan.startsAt,
		endsAt: plan.over ? plan.startsAt - 1 : planned.endsAt,
		phase: mode,
		current,
		checking: waiting.length > 0,
		items: planned.entries.map((entry) => {
			const check = checks.get(entry.videoId) || null;
			return {
				videoId: entry.videoId,
				start: entry.start,
				end: entry.end,
				status: check ? check.status : null,
				...(check?.mayHaveOther && { mayHaveOther: true }),
				title: check ? check.title : null,
				artist: check ? check.artist : null,
				duration: check && check.duration > 0 ? check.duration : null,
				length: entry.length,
				startsAt: entry.startsAt,
				// The still's address, which the server has to send with the
				// entry: the editor and the room build none themselves.
				thumbnail: check ? check.thumbnail : null,
			};
		}),
	};
}

// The room's queue, which waits while a block runs.
const QUEUE = [
	['Blinding Lights', 'The Weeknd'], ['Levitating', 'Dua Lipa'], ['Major Tom', 'Peter Schilling'],
	['As It Was', 'Harry Styles'], ['Flowers', 'Miley Cyrus'],
].map(([title, artist], index) => ({
	id: `queued-${index}`,
	videoId: videoId(900 + index),
	title,
	artist,
	thumbnail: still(index + 3),
	duration: 200,
	score: [6, 4, 3, 1, 0][index],
	suggestedByUsername: ['Mia', 'Lukas', 'Alex', 'Mia', 'Lukas'][index],
}));

const PLAYER_STILL = 'radial-gradient(120% 90% at 20% 15%, #3b1d5e 0%, transparent 60%), radial-gradient(110% 90% at 85% 90%, #7c2d12 0%, transparent 55%), #0b0b10';

// A room around the programme, laid out as RoomBody lays it out under the
// video: the player, the list once it is open, the playback bar; on a phone
// the bar is part of the column and the suggest field sits under it. With the
// list minimised the room is the video and the bar.
function Room({ scene, programme, set, listOpen, onToggleList }) {
	const { t } = Language.useLanguage();
	const phone = useMediaQuery('(max-width: 767px)');
	const minimized = !listOpen;
	const [barHeight, setBarHeight] = useState(0);
	const [expanded, setExpanded] = useState(null);

	const item = programme && programme.current >= 0 ? programme.items[programme.current] : null;
	const entry = item ? {
		id: `p:${programme.id}:${programme.current}:${item.videoId}`,
		programmeId: programme.id,
		videoId: item.videoId,
		title: item.title,
		artist: item.artist,
		thumbnail: item.thumbnail,
		start: item.start,
		end: item.start + item.length,
	} : null;
	const currentTrack = entry || QUEUE[0];
	const upcoming = entry ? QUEUE : QUEUE.slice(1);

	const block = programmeBlock(programme, currentTrack, scene.owner);
	const edit = scene.owner ? () => set({ view: 'editor' }) : undefined;

	const header = (
		<div className="sticky top-0 z-[55] flex h-14 flex-none items-center justify-between border-b border-line bg-page/95 px-4 backdrop-blur-md">
			<span className="text-sm font-semibold text-ink">WG-Party Küche</span>
			{scene.owner && (
				<button type="button" onClick={() => set({ view: 'settings' })} className="cv-btn cv-btn-ghost h-9 px-3 text-[13px]">
					{t('header.settings')}
				</button>
			)}
		</div>
	);

	if (scene.venue) {
		return (
			<div className="flex h-[100dvh] flex-col overflow-hidden bg-page text-ink">
				{header}
				<div className="min-h-0 flex-1 overflow-hidden">
					<PlaylistView
						history={[]}
						currentTrack={currentTrack}
						queue={QUEUE}
						onVote={() => {}}
						votes={{}}
						programme={programme}
						block={block}
						onEditProgramme={edit}
					/>
				</div>
			</div>
		);
	}

	return (
		<div
			className={`flex flex-col bg-page text-ink ${phone || minimized ? 'h-[100dvh] overflow-hidden' : 'min-h-screen pb-32'}`}
			style={!phone && minimized ? { paddingBottom: `${barHeight}px` } : undefined}
		>
			{header}
			{/* The stand-in for the player. Nothing lies over it. */}
			<div
				className={`relative w-full min-w-[200px] min-h-[200px] ${minimized ? 'min-h-0 flex-1' : 'h-[min(56.25vw,60vh)] flex-[1_0_auto]'}`}
				style={{ background: PLAYER_STILL }}
			/>
			<div className={`min-h-0 ${minimized ? 'flex-none' : phone ? 'flex-[0_1_auto] overflow-y-auto overscroll-contain pb-4' : 'flex-none pb-4'}`}>
				<Queue
					tracks={QUEUE}
					currentTrack={currentTrack}
					expandedTrackId={expanded}
					votes={{}}
					onVote={() => {}}
					onToggleExpand={(id) => setExpanded(value => (value === id ? null : id))}
					isMinimized={minimized}
					programme={programme}
					block={block}
					onEditProgramme={edit}
					layout={phone ? 'phone' : 'below'}
				/>
			</div>
			{/* As in RoomBody: the editor's page hides the playback bar. */}
			{scene.view !== 'editor' && <PlaybackControls
				// A block's entry on a device nobody switched on: Play waits.
				isPlaying={(!entry || scene.switchedOn) && !scene.paused}
				// Pressed there, it switches the device on.
				onPlayPause={() => set(entry && !scene.switchedOn ? { switchedOn: true, paused: false } : { paused: !scene.paused })}
				progress={34}
				currentTrack={currentTrack}
				activeChannel="WG-Party Küche"
				isMuted={false}
				onMuteToggle={() => {}}
				volume={80}
				onVolumeChange={() => {}}
				isQueueMinimized={minimized}
				onQueueToggle={onToggleList}
				upcomingCount={upcoming.length + (phone ? (block?.linedUp || 0) : 0)}
				onToggleCinemaMode={() => {}}
				isOwner={scene.owner}
				onHeightChange={setBarHeight}
				docked={phone}
			/>}
			{phone && (
				<div className="z-[55] flex-none border-t border-line bg-page/95 px-3 pb-2 pt-2">
					<div className="flex h-11 items-center rounded-full border border-line bg-card px-4 text-base text-ink-3">{t('suggest.placeholder')}</div>
				</div>
			)}
		</div>
	);
}

Room.propTypes = {
	scene: PropTypes.object.isRequired,
	programme: PropTypes.object,
	set: PropTypes.func.isRequired,
	listOpen: PropTypes.bool.isRequired,
	onToggleList: PropTypes.func.isRequired,
};

// One state, with its mock server.
function Scene({ state, data, lang, owner, listOpen, onToggleList }) {
	const { t } = Language.useLanguage();
	const [scene, setScene] = useState(() => {
		const start = world(state, data, lang);
		return owner == null ? start : { ...start, owner };
	});
	const set = useCallback((change) => setScene(current => ({ ...current, ...change })), []);
	const [errorAt, setErrorAt] = useState(0);
	const saves = useRef(1);
	const pasted = useRef(0);
	const timers = useRef([]);
	useEffect(() => () => timers.current.forEach(clearTimeout), []);
	const later = (run, ms) => { timers.current.push(setTimeout(run, ms)); };

	// YouTube's answer for the videos that still wait for it, a few seconds in.
	useEffect(() => {
		later(() => setScene((current) => {
			if (current.waiting.length === 0) return current;
			return { ...current, checks: new Map([...current.checks, ...current.waiting]), waiting: [] };
		}), 6000);
		// The server's answer to a save, a moment after the page opened.
		if (state === 'editor-error') later(() => setErrorAt(Date.now()), 400);
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	// "Delete?" and the help: the page's own button, pressed once it is there.
	useEffect(() => {
		const find = {
			'editor-delete': () => [...document.querySelectorAll('button')].find(element => element.textContent.trim() === t('programme.delete')),
			'editor-help': () => document.querySelector('[aria-controls="programme-help"]'),
		}[state];
		if (!find) return undefined;
		const timer = setInterval(() => {
			const button = find();
			if (!button) return;
			clearInterval(timer);
			button.click();
		}, 100);
		return () => clearInterval(timer);
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	const programme = useMemo(() => project(scene), [scene]);

	// The server: a save makes a new block of the plan and asks YouTube about
	// the videos it does not know. Here every one of them plays.
	const save = (plan) => {
		saves.current += 1;
		const id = `preview-block-${saves.current}`;
		setScene((current) => {
			const unknown = plan.items.filter(item => !current.checks.has(item.videoId) && !current.waiting.some(([waitingId]) => waitingId === item.videoId));
			const waiting = [...current.waiting, ...unknown.map((item) => {
				pasted.current += 1;
				return [item.videoId, {
					status: 'ok',
					duration: 170 + ((pasted.current * 37) % 120),
					title: `Pasted video ${pasted.current}`,
					artist: 'Preview, not checked with YouTube',
					thumbnail: still(pasted.current + 4),
				}];
			})];
			return { ...current, plan: { ...plan, id }, mode: plan.over ? 'ended' : 'upcoming', waiting };
		});
		later(() => setScene(current => ({ ...current, checks: new Map([...current.checks, ...current.waiting]), waiting: [] })), 900);
	};

	// Another version of a video that plays only on YouTube itself. There is
	// none of one with an age limit.
	const findOther = (of) => new Promise((resolve) => {
		later(() => {
			if (scene.checks.get(of)?.status === 'age_restricted') {
				resolve({ message: t('errors.noOtherVersion'), none: true });
				return;
			}
			pasted.current += 1;
			resolve({ videoId: `previewother${pasted.current}`.slice(-11) });
		}, 1200);
	});

	if (scene.view === 'settings') {
		return (
			<div className="fixed inset-0 z-[200] h-screen w-full overflow-hidden bg-page text-ink">
				<SettingsView
					onClose={() => set({ view: 'room' })}
					pendingCount={0}
					suggestionMode="auto"
					onManageRequests={() => {}}
					onOpenProgramme={() => set({ view: 'editor' })}
					onUpdateSettings={() => {}}
					suggestionsEnabled
					autoApproveKnown
					musicOnly={false}
					maxDuration={600}
					maxQueueSize={50}
					duplicateCooldown={10}
					smartQueue
					autoRefill={false}
					requireLogin={false}
					playlistViewMode={false}
					allowPrelisten
					votesEnabled
					ownerBypass
					ownerQueueBypass={false}
					ownerPopups
					onDeleteChannel={() => {}}
					captionsEnabled={false}
				/>
			</div>
		);
	}

	return (
		<>
			<Room scene={scene} programme={programme} set={set} listOpen={listOpen} onToggleList={onToggleList} />
			{scene.view === 'editor' && (
				<ProgrammePage
					programme={programme}
					onSave={save}
					onFindOther={findOther}
					onStop={() => set({ mode: 'ended' })}
					onDelete={() => set({ plan: null })}
					onClose={() => set({ view: 'room' })}
					errorCode={scene.error}
					errorAt={errorAt}
					isConnected={scene.connected}
				/>
			)}
		</>
	);
}

Scene.propTypes = {
	state: PropTypes.string.isRequired,
	data: PropTypes.string.isRequired,
	lang: PropTypes.string,
	owner: PropTypes.bool,
	listOpen: PropTypes.bool.isRequired,
	onToggleList: PropTypes.func.isRequired,
};

const CHROME = {
	bar: {
		position: 'fixed', left: '50%', bottom: 12, transform: 'translateX(-50%)', zIndex: 2147483000,
		display: 'flex', alignItems: 'center', gap: 4, padding: 3, borderRadius: 999, background: '#d4d4d8',
		font: '500 12px/1 system-ui, sans-serif', color: '#18181b', boxShadow: '0 1px 4px rgba(0, 0, 0, 0.35)',
		whiteSpace: 'nowrap', maxWidth: 'calc(100vw - 16px)',
	},
	select: {
		height: 28, minWidth: 0, maxWidth: 190, padding: '0 6px', borderRadius: 999, border: 0, background: '#fff',
		font: 'inherit', color: 'inherit',
	},
	button: (on) => ({
		height: 28, padding: '0 9px', borderRadius: 999, border: 0, font: 'inherit', color: 'inherit', cursor: 'pointer',
		background: on ? '#fff' : 'transparent',
	}),
};

/** The preview: one state at a time, and the switch between them. */
export default function ProgrammePreview() {
	const [params, setParams] = useState(() => {
		const query = read();
		const state = query.get('state');
		return {
			state: STATES.some(([value]) => value === state) ? state : 'editor-mixed',
			data: query.get('data') === 'worst' ? 'worst' : 'demo',
			owner: query.has('owner') ? query.get('owner') === '1' : null,
			list: ['open', 'min'].includes(query.get('list')) ? query.get('list') : null,
			lang: query.get('lang'),
			chrome: query.get('chrome') !== '0',
		};
	});
	const { language, setLanguage } = Language.useLanguage();
	useEffect(() => {
		if (params.lang) setLanguage(params.lang);
	}, [params.lang, setLanguage]);

	// The address carries the state, so that a reload keeps it.
	const change = (next) => {
		const merged = { ...params, ...next };
		const url = new URL(window.location.href);
		url.searchParams.set('state', merged.state);
		if (merged.data === 'worst') url.searchParams.set('data', 'worst');
		else url.searchParams.delete('data');
		if (merged.owner == null) url.searchParams.delete('owner');
		else url.searchParams.set('owner', merged.owner ? '1' : '0');
		if (merged.list) url.searchParams.set('list', merged.list);
		else url.searchParams.delete('list');
		if (merged.lang) url.searchParams.set('lang', merged.lang);
		window.history.replaceState(null, '', url);
		setParams(merged);
	};

	// The cookie banner belongs to the real page around this one: keep it
	// closed. The room below gets its own consent value.
	const outerConsent = Consent.useConsent();
	useEffect(() => {
		if (outerConsent.showBanner) outerConsent.setShowBanner(false);
	}, [outerConsent]);
	const consent = useMemo(() => ({ ...outerConsent, hasConsent: true, showBanner: false, askForConsent: () => {} }), [outerConsent]);

	const inRoom = params.state.startsWith('strip');
	// Who looks at the room unless the switch says otherwise.
	const owner = params.owner ?? params.state === 'strip-ended';
	// The list is no part of the scene's key: opening it keeps the mock as it is.
	const listOpen = params.list ? params.list === 'open' : params.state !== LIST_MINIMISED;
	const toggleList = () => change({ list: listOpen ? 'min' : 'open' });
	return (
		<ConsentContext.Provider value={consent}>
			<Scene
				key={`${params.state}|${params.data}|${params.owner}|${language}`}
				state={params.state}
				data={params.data}
				lang={language}
				owner={params.owner == null ? undefined : params.owner}
				listOpen={listOpen}
				onToggleList={toggleList}
			/>
			{params.chrome && createPortal(
				<div role="group" aria-label="Preview state" style={CHROME.bar}>
					<select
						aria-label="State"
						value={params.state}
						onChange={(event) => change({ state: event.target.value, owner: null, list: null })}
						style={CHROME.select}
					>
						{STATES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
					</select>
					<button type="button" aria-pressed={params.data === 'worst'} onClick={() => change({ data: params.data === 'worst' ? 'demo' : 'worst' })} style={CHROME.button(params.data === 'worst')}>
						Worst case
					</button>
					{inRoom && (
						<button type="button" aria-pressed={owner} onClick={() => change({ owner: !owner })} style={CHROME.button(owner)}>
							Owner
						</button>
					)}
					{/* The venue view is the list: nothing to open there. */}
					{inRoom && params.state !== 'strip-venue' && (
						<button type="button" aria-pressed={listOpen} onClick={toggleList} style={CHROME.button(listOpen)}>
							List open
						</button>
					)}
					<button type="button" onClick={() => change({ lang: language === 'de' ? 'en' : 'de' })} style={CHROME.button(false)}>
						{language === 'de' ? 'DE' : 'EN'}
					</button>
				</div>,
				document.body,
			)}
		</ConsentContext.Provider>
	);
}
