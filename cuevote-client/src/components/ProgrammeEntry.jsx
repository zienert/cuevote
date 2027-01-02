// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { ArrowDown, ArrowUp, ChevronDown, CircleAlert, Scissors, Search, Video, VideoOff, X } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { VideoStill } from './VideoStill';
import { Skeleton } from './Skeleton';
import { Spinner } from './Spinner';
import { PROGRAMME_LIMITS, formatTime } from '../utils/programme';
import { textDirection } from './programmeFormat';

/** The width of the run sheet's column for the part that plays. */
export const CUT_COLUMN = 'w-48 flex-none';

// A video that does not play has no part and no length. What can be done
// about it gets the room of both columns and the gap between them. The 13 px
// are those of the lengths: they set the `ch` of --len.
const OFFER_COLUMNS = 'w-[calc(12rem+0.75rem+var(--len))] flex-none text-[13px]';

/** The width of the column for a row's three buttons. A finger gets 12 px
 *  between them: their areas of 44 px (cv-hit) must not overlap, or a press at
 *  the edge of "down" would remove the video. */
export const BUTTONS_COLUMN = 'w-24 flex-none [@media(pointer:coarse)]:w-[7.5rem]';

// What the check can say about a video that does not play in a block.
const REASONS = new Set(['missing', 'blocked', 'not_embeddable', 'age_restricted', 'made_for_kids', 'region_blocked', 'live', 'unknown']);

const isDigit = (code) => /\p{Nd}/u.test(String.fromCodePoint(code));

// Keyboards of some languages type digits of their own ("٣٠", "３０").
// Unicode keeps the digits of every script in rows of ten from their zero on,
// so a digit's value is the count of digits right before it.
function latinDigits(text) {
	return text.replace(/\p{Nd}/gu, (char) => {
		const code = char.codePointAt(0);
		let value = 0;
		while (isDigit(code - value - 1)) value += 1;
		return String(value % 10);
	});
}

// What the host types for a start or an end. The digits fill from the right,
// as on a kitchen timer ("130" is 1:30), so the number pad of a phone, which
// has no colon, is enough. Six digits reach the twelve hours the server takes.
function maskTime(text) {
	const digits = latinDigits(String(text)).replace(/\D/g, '').replace(/^0+/, '').slice(0, 6);
	if (!digits) return '';
	const padded = digits.padStart(3, '0');
	const seconds = padded.slice(-2);
	const minutes = padded.slice(0, -2).slice(-2);
	const hours = padded.slice(0, -4);
	return hours ? `${hours}:${minutes.padStart(2, '0')}:${seconds}` : `${Number(minutes)}:${seconds}`;
}

// The seconds a field stands for, null for an empty one. Seconds above 59
// count on: "0:90" is a minute and a half.
function secondsOf(text) {
	if (!text) return null;
	const seconds = text.split(':').map(Number).reduce((total, part) => total * 60 + part, 0);
	return Math.min(seconds, PROGRAMME_LIMITS.seconds);
}

// Why a start and an end leave nothing of this video to play, or null.
function cutProblem(start, end, duration) {
	if (end != null && end <= start) return 'ends';
	if (duration > 0 && start >= duration) return 'outside';
	return null;
}

// A field's time the way the app writes one ("0:90" becomes "1:30").
const tidyTime = (text) => (text ? formatTime(secondsOf(text)) : '');

// A pause this long in a field ends one change and begins the next.
const TYPING_PAUSE_MS = 3000;

// How long a press may take, from the finger down to the click.
const PRESS_MS = 300;

// The two fields of an entry's part. What is typed goes to the plan as soon
// as it makes a part (onCut); what does not stays in the fields (onHold, and
// `entry.typed` from then on), and says why once the host has left them, not
// while a time is half typed.
function useCut(entry, duration, onCut, onHold) {
	const shown = entry.typed ?? entry;
	const [from, setFrom] = useState(shown.start > 0 ? formatTime(shown.start) : '');
	const [to, setTo] = useState(shown.end != null ? formatTime(shown.end) : '');
	const [inside, setInside] = useState(false);
	// The entry's part when the host began to type: with the first key in a
	// field, or after a pause in it. And when they last typed.
	const before = useRef(null);
	const typedAt = useRef(-Infinity);
	const leaving = useRef(0);
	// Another version of the song has come into this row: it plays whole.
	const [videoId, setVideoId] = useState(entry.videoId);
	if (videoId !== entry.videoId) {
		setVideoId(entry.videoId);
		setFrom('');
		setTo('');
	}

	const type = (field, raw) => {
		const at = performance.now();
		if (at - typedAt.current > TYPING_PAUSE_MS || before.current.videoId !== entry.videoId) {
			before.current = { videoId: entry.videoId, start: entry.start, end: entry.end ?? null };
		}
		typedAt.current = at;
		const text = maskTime(raw);
		const nextFrom = field === 'from' ? text : from;
		const nextTo = field === 'to' ? text : to;
		setFrom(nextFrom);
		setTo(nextTo);
		const typed = { start: secondsOf(nextFrom) ?? 0, end: secondsOf(nextTo) };
		if (cutProblem(typed.start, typed.end, duration)) onHold(typed, before.current);
		else onCut(typed);
	};
	const enter = useCallback(() => {
		clearTimeout(leaving.current);
		typedAt.current = -Infinity;
		setInside(true);
	}, []);
	// The press that takes the host out of the fields becomes a click only then.
	// The reason comes after it: its lines move whatever stands below, and the
	// click would miss what was pressed.
	const leave = useCallback(() => {
		clearTimeout(leaving.current);
		leaving.current = setTimeout(() => setInside(false), PRESS_MS);
		setFrom(tidyTime);
		setTo(tidyTime);
	}, []);

	return { from, to, type, enter, leave, problem: inside ? null : cutProblem(secondsOf(from) ?? 0, secondsOf(to), duration) };
}

// The part of the video that plays, in words, or null for the whole video.
function partOf(entry, t) {
	if (entry.end != null) return t('programme.cutRange', { from: formatTime(entry.start), to: formatTime(entry.end) });
	if (entry.start > 0) return t('programme.cutFrom', { from: formatTime(entry.start) });
	return null;
}

// The still of the video, 64 × 36 px, as YouTube made it (VideoStill.jsx): an
// entry that does not play, or has played, keeps its picture in full.
function Still({ entry, checking }) {
	const info = entry.info;
	// Until YouTube has answered nothing says whether there is a video to show.
	// No picture: the video is not checked yet, is gone, has lost its title
	// for now, the server sent none, or this device has not agreed to load
	// anything from YouTube.
	const Icon = !info || info.status === 'ok' ? Video : VideoOff;
	return (
		<VideoStill src={(info?.title && info.thumbnail) || undefined} pending={checking} className="w-16">
			<Icon size={16} className="text-ink-3" />
		</VideoStill>
	);
}

Still.propTypes = {
	entry: PropTypes.object.isRequired,
	checking: PropTypes.bool,
};

// Start and end of the part, as two fields. In the run sheet of a computer
// they sit in the row and look like text until the pointer or the keyboard
// reaches them; on a phone they are two full fields under the row.
function CutFields({ cut, compact, name, describedBy }) {
	const { t } = Language.useLanguage();
	const { enter, leave } = cut;
	// Fields that go while the host is in them (the connection drops, the
	// block begins, the phone is turned) send no blur.
	useEffect(() => leave, [leave]);
	const field = compact
		? 'h-11 w-full min-w-0 rounded-xl border border-line bg-page px-3 text-base tabular-nums text-ink placeholder:text-ink-3 transition-[border-color,box-shadow] duration-150 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent/70'
		// Wide enough for "10:04:05". A tablet shows the run sheet too: under a
		// finger the fields are taller, and their digits larger.
		: 'h-8 w-20 flex-none rounded-lg border border-transparent bg-transparent px-1 text-center text-sm tabular-nums text-ink placeholder:text-ink-3 transition-[border-color,background-color,box-shadow] duration-150 hover:border-line focus:border-transparent focus:bg-page focus:outline-none focus:ring-2 focus:ring-accent/70 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:border-line';
	const label = compact ? 'flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-2' : 'contents';
	const leaveField = (event) => { if (event.key === 'Enter') event.currentTarget.blur(); };

	return (
		<div
			role="group"
			aria-label={`${t('programme.cut')}: ${name}`}
			onFocus={enter}
			onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) leave(); }}
			className={compact ? 'grid grid-cols-2 gap-3' : `flex ${CUT_COLUMN} items-center gap-1`}
		>
			<label className={label}>
				<span className={compact ? '' : 'sr-only'}>{t('programme.from')}</span>
				<input
					value={cut.from}
					onChange={(event) => cut.type('from', event.target.value)}
					aria-describedby={describedBy}
					onKeyDown={leaveField}
					inputMode="numeric"
					autoComplete="off"
					enterKeyHint="done"
					placeholder="0:00"
					className={field}
				/>
			</label>
			{!compact && <span className="flex-none text-[13px] text-ink-3" aria-hidden="true">{t('programme.cutTo')}</span>}
			<label className={label}>
				<span className={compact ? '' : 'sr-only'}>{t('programme.to')}</span>
				<input
					value={cut.to}
					onChange={(event) => cut.type('to', event.target.value)}
					aria-describedby={describedBy}
					onKeyDown={leaveField}
					inputMode="numeric"
					autoComplete="off"
					enterKeyHint="done"
					placeholder={t('programme.toEnd')}
					className={field}
				/>
			</label>
		</div>
	);
}

CutFields.propTypes = {
	cut: PropTypes.object.isRequired,
	compact: PropTypes.bool,
	name: PropTypes.string.isRequired,
	describedBy: PropTypes.string,
};

// A small round-cornered button with a line icon, for what can be done with
// a row. A fingertip gets 44 px through cv-hit.
function RowButton({ label, tone = 'quiet', className = '', children, ...props }) {
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			className={`cv-hit flex h-8 w-8 flex-none items-center justify-center rounded-lg text-ink-2 transition-[background-color,color,transform] duration-150 ease-cv active:scale-95 disabled:pointer-events-none disabled:opacity-30 ${tone === 'danger' ? 'hover:bg-red-500/10 hover:text-red-400' : 'hover:bg-raised hover:text-ink'} ${className}`}
			{...props}
		>
			{children}
		</button>
	);
}

RowButton.propTypes = {
	label: PropTypes.string.isRequired,
	tone: PropTypes.oneOf(['quiet', 'danger']),
	className: PropTypes.string,
	children: PropTypes.node,
};

/**
 * One entry of the run sheet: when it begins, the video, the part of it that
 * plays (start and end, as the YouTube player's own start and end), how long
 * that part runs, and, where a video does not play, why not.
 *
 * `time` is the begin time as text, null for an entry that does not play.
 * `checking`: YouTube has yet to answer for this video. One without an answer
 * that nobody waits for is not checked yet: its plan has not reached the room.
 * `onFindOther` looks for another version of a music video that YouTube shows
 * only on its own site; there is none while the room has no such plan.
 * `otherVersion` is what came of it so far: 'searching', or the sentence that
 * says why there is none.
 * `compact` is the phone: no still, the part and the row's buttons open under
 * the row with a tap, as in the room's playlist.
 */
export function ProgrammeEntry({
	entry,
	time,
	index,
	count,
	compact = false,
	editable = false,
	checking = false,
	playing = false,
	past = false,
	onMove,
	onRemove,
	onCut,
	onHold,
	onFindOther,
	otherVersion,
}) {
	const { t, language } = Language.useLanguage();
	const [open, setOpen] = useState(false);
	// The fields and buttons of a row are alike in every row. They point at
	// the row's title, so a screen reader says which video they change.
	const titleId = useId();
	const info = entry.info;
	const duration = info && info.duration > 0 ? info.duration : null;
	const cut = useCut(entry, duration, onCut, onHold);
	const plays = entry.length > 0;
	// Out of the block: the check is in, and nothing of this video plays.
	const skipped = !!info && !plays;
	const name = info?.title || `youtu.be/${entry.videoId}`;
	const part = partOf(entry, t);

	// Why the entry does not play, in the order the host can do something
	// about it: the check's answer first, then the part chosen here.
	let problem = null;
	if (info && info.status !== 'ok') problem = t(`programme.status.${REASONS.has(info.status) ? info.status : 'unknown'}`);
	else if (cut.problem === 'ends') problem = t('programme.cutEnds');
	else if (cut.problem === 'outside') problem = t('programme.cutOutside', { length: formatTime(duration) });
	// Nothing plays and nothing above says why: no row stays without a word.
	else if (skipped) problem = t('programme.status.unknown');

	// The way out of a video that plays only on YouTube. In the run sheet the
	// button is as low as the row's other controls. On a phone it is plain
	// words with the glass, as tall as a fingertip: a plan can hold many such
	// rows, and a grey button in each would make a wall of them. Its box
	// reaches past its column on the left, so that glass and words stand in
	// line with the reason above them. A label too long for its place takes a
	// second line, and the row keeps its height. A screen reader says the
	// sentence that takes the button's place: its region is there before. The
	// focus stays in this place (data-offer, ProgrammePage).
	const offer = !editable || !onFindOther || !info?.mayHaveOther ? null : (
		<div role="status" className={`flex items-center ${compact ? 'min-h-11' : OFFER_COLUMNS}`}>
			{otherVersion && otherVersion !== 'searching' ? (
				<p data-offer tabIndex={-1} dir="auto" className="min-w-0 text-balance text-[13px] leading-5 text-ink-2">{otherVersion}</p>
			) : (
				<button
					type="button"
					data-offer
					aria-describedby={titleId}
					aria-disabled={!!otherVersion}
					onClick={otherVersion ? undefined : onFindOther}
					className={`cv-btn h-auto ${compact
						? `${otherVersion ? 'cursor-not-allowed text-ink-2 active:scale-100' : 'text-ink hover:bg-raised'} -ml-3 min-h-11 max-w-[calc(100%+0.75rem)] gap-1.5 px-3 py-0.5 text-left`
						: `${otherVersion ? 'cv-btn-waiting cursor-not-allowed' : 'cv-btn-quiet'} cv-hit min-h-8 max-w-full gap-1.5 rounded-lg px-3 py-[3px] text-[13px] leading-4 [@media(pointer:coarse)]:min-h-10`}`}
				>
					{/* The ring takes the place of the glass, so the label stays where it is. */}
					{otherVersion
						? <Spinner className="h-[14px] w-[14px]" />
						: <Search size={14} className="flex-none" aria-hidden="true" />}
					{t('suggest.otherVersion')}
				</button>
			)}
		</div>
	);

	// An entry that has played steps back. A phone's row is words alone, so
	// all of it does; the run sheet's row has a still, which stays as YouTube
	// made it, and only what stands around it steps back.
	const faded = past ? 'opacity-60' : '';
	const surface = `relative rounded-xl ${past && !compact ? 'bg-card/60' : 'bg-card'} ${playing
		// What plays now: a green outline with a little light around it.
		? 'ring-1 ring-inset ring-green-500 shadow-[0_0_14px_rgb(34_197_94/0.3)]'
		: ''} ${compact ? faded : ''}`;

	const title = info?.title ? (
		<span
			id={titleId}
			dir="auto"
			title={info.title}
			className={`cv-bidi line-clamp-2 break-words text-[15px] font-medium leading-5 ${skipped ? 'text-ink-2' : 'text-ink'}`}
		>
			{info.title}
		</span>
	) : (
		// No title yet, or none to be had: the link, which is what the host pasted.
		<span id={titleId} dir="ltr" className="block truncate text-left text-[15px] leading-5 text-ink-2">{name}</span>
	);

	const note = problem ? (
		<span className="flex items-start gap-1.5 text-[13px] leading-5 text-red-400">
			<CircleAlert size={14} className="mt-[3px] flex-none" aria-hidden="true" />
			<span dir={textDirection(language)} className="min-w-0">{problem}</span>
		</span>
	) : checking ? (
		<span className="flex items-center gap-1.5 text-[13px] leading-5 text-ink-2">
			<Spinner className="h-3 w-3" />
			{t('programme.checking')}
		</span>
	) : !info ? (
		<span className="block text-[13px] leading-5 text-ink-2">{t('programme.status.unknown')}</span>
	) : (
		<span className="flex min-w-0 items-center gap-x-2 text-[13px] leading-5 text-ink-2">
			{info?.artist && <span dir="auto" className="cv-bidi min-w-0 truncate">{info.artist}</span>}
			{/* The phone has no column for the part: it stands here. */}
			{compact && part && (
				<span className="flex max-w-full flex-none items-center gap-1 text-xs tabular-nums text-ink-3">
					<Scissors size={12} aria-hidden="true" />
					{part}
				</span>
			)}
		</span>
	);

	const begins = (
		<span className={`w-[var(--rail)] flex-none text-[13px] leading-5 tabular-nums text-ink-2 ${compact ? '' : faded}`}>
			{/* The green outline, in words. */}
			{playing && <span className="sr-only">{t('playlist.nowPlaying')}: </span>}
			{time ? (
				<>
					<span className="sr-only">{t('programme.start')} </span>
					{time}
				</>
			) : checking ? <Skeleton className="my-1 h-3 w-9" /> : null}
		</span>
	);

	const runs = (
		<span className={`w-[var(--len)] flex-none text-right text-[13px] leading-5 tabular-nums text-ink-2 ${compact ? '' : faded}`}>
			{plays ? (
				<>
					<span className="sr-only">{t('programme.length')} </span>
					{formatTime(entry.length)}
				</>
			) : checking ? <Skeleton className="my-1 ml-auto h-3 w-7" /> : null}
		</span>
	);

	if (!compact) {
		return (
			<div role="listitem" aria-current={playing || undefined} data-reorder-id={entry.key} className={`${surface} flex items-center gap-3 px-3 py-2`}>
				{begins}
				<Still entry={entry} checking={checking} />
				<div className={`min-w-0 flex-1 ${faded}`}>
					{title}
					{note}
				</div>
				{offer || (
					<>
						{/* A video that does not play has no part to choose. */}
						{editable && (!info || info.status === 'ok')
							? <CutFields cut={cut} name={name} describedBy={titleId} />
							: <span className={`${CUT_COLUMN} text-[13px] leading-5 tabular-nums text-ink-2 ${faded}`}>{editable ? null : part}</span>}
						{runs}
					</>
				)}
				{editable && (
					<div className={`flex ${BUTTONS_COLUMN} items-center justify-between`}>
						<RowButton label={t('programme.moveUp')} aria-describedby={titleId} disabled={index === 0} onClick={(event) => onMove(-1, event.currentTarget)}>
							<ArrowUp size={16} aria-hidden="true" />
						</RowButton>
						<RowButton label={t('programme.moveDown')} aria-describedby={titleId} disabled={index === count - 1} onClick={(event) => onMove(1, event.currentTarget)}>
							<ArrowDown size={16} aria-hidden="true" />
						</RowButton>
						<RowButton label={t('programme.remove')} aria-describedby={titleId} tone="danger" onClick={onRemove}>
							<X size={16} aria-hidden="true" />
						</RowButton>
					</div>
				)}
			</div>
		);
	}

	const head = (
		<>
			{begins}
			<span className="block min-w-0 flex-1">
				{title}
				{note}
			</span>
			{/* An entry that does not play has no length: its reason gets the room. */}
			{(plays || checking) && runs}
		</>
	);

	// A row that cannot be changed has nothing to open.
	if (!editable) {
		return (
			<div role="listitem" aria-current={playing || undefined} data-reorder-id={entry.key} className={`${surface} flex items-start gap-2.5 px-3 py-2.5`}>
				{head}
			</div>
		);
	}

	return (
		<div role="listitem" aria-current={playing || undefined} data-reorder-id={entry.key} className={surface}>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(value => !value)}
				className={`flex w-full items-start gap-2.5 rounded-xl px-3 ${offer ? 'pb-1 pt-2.5' : 'py-2.5'} text-left focus-visible:-outline-offset-2`}
			>
				{head}
				<ChevronDown
					size={16}
					className={`mt-0.5 flex-none text-ink-3 transition-transform duration-200 ease-cv motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
					aria-hidden="true"
				/>
			</button>
			{/* The way out stands under the reason, in sight while the row is
			    closed: a host who sees only the reason does not look for help. The
			    offer's 44 px hold room above its words, so the row's own button
			    ends closer under the reason. On a narrow phone the sentence takes
			    the row's whole width and needs no third line. The 13 px are those
			    of the begin times: they set the `ch` of --rail. */}
			{offer && (
				<div className={`pb-1.5 pr-3 text-[13px] ${otherVersion && otherVersion !== 'searching' ? 'pl-3 [@media(min-width:360px)]:pl-[calc(var(--rail)+1.375rem)]' : 'pl-[calc(var(--rail)+1.375rem)]'}`}>
					{offer}
				</div>
			)}
			{/* The part and what can be done with the row open under it: the row
			    grows to their height instead of snapping open. */}
			<div className={`grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
				<div className="min-h-0 overflow-hidden" inert={!open}>
					<div className="space-y-3 border-t border-line px-3 pb-3 pt-3">
						<CutFields cut={cut} compact name={name} describedBy={titleId} />
						{duration && <p dir={textDirection(language)} className="text-[13px] leading-5 text-ink-3">{t('programme.videoLength', { length: formatTime(duration) })}</p>}
						<div className="flex flex-wrap items-center gap-2">
							<RowButton label={t('programme.moveUp')} aria-describedby={titleId} disabled={index === 0} className="h-10 w-11 border border-line" onClick={(event) => onMove(-1, event.currentTarget)}>
								<ArrowUp size={18} aria-hidden="true" />
							</RowButton>
							<RowButton label={t('programme.moveDown')} aria-describedby={titleId} disabled={index === count - 1} className="h-10 w-11 border border-line" onClick={(event) => onMove(1, event.currentTarget)}>
								<ArrowDown size={18} aria-hidden="true" />
							</RowButton>
							<button
								type="button"
								onClick={onRemove}
								aria-describedby={titleId}
								className="cv-btn ml-auto h-10 px-3 text-red-400 hover:bg-red-500/10"
							>
								<X size={18} aria-hidden="true" />
								{t('programme.remove')}
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

ProgrammeEntry.propTypes = {
	entry: PropTypes.object.isRequired,
	time: PropTypes.string,
	index: PropTypes.number.isRequired,
	count: PropTypes.number.isRequired,
	compact: PropTypes.bool,
	editable: PropTypes.bool,
	checking: PropTypes.bool,
	playing: PropTypes.bool,
	past: PropTypes.bool,
	onMove: PropTypes.func,
	onRemove: PropTypes.func,
	onCut: PropTypes.func,
	onHold: PropTypes.func,
	onFindOther: PropTypes.func,
	otherVersion: PropTypes.string,
};
