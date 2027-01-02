// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { CalendarClock, Check, ChevronDown, ChevronLeft, CircleAlert, ListPlus, Lock, Trash2, WifiOff } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { YouTubeLogo } from './YouTubeLogo';
import { OwnDataNote } from './OwnDataNote';
import { BUTTONS_COLUMN, CUT_COLUMN, ProgrammeEntry } from './ProgrammeEntry';
import { ReorderList } from './ReorderList';
import { Skeleton } from './Skeleton';
import { Spinner } from './Spinner';
import { useProgrammeDraft } from '../hooks/useProgrammeDraft';
import { useLatestRef } from '../hooks/useLatestRef';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
	PROGRAMME_LIMITS, formatTime, fromDateTimeInputs, linePieces, programmeErrorKey, startAtTime, toDateInput, toTimeInput,
} from '../utils/programme';
import { isSameDay, programmeClock, programmeLongDay, programmeMoment, textDirection } from './programmeFormat';

// How soon after a press the next one at the same place belongs to it.
const DOUBLE_CLICK_MS = 400;

const FIELD = 'h-11 min-w-0 rounded-xl border border-line bg-card px-3 text-base font-normal text-ink placeholder:text-ink-3 transition-[border-color,box-shadow] duration-150 [color-scheme:dark] focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent/70 disabled:opacity-60';

// A word to the host at the top of the page. `lit` frames the one thing the
// page is about right now: the orange outline, the icon as an orange line,
// the title in orange. Everything else is a quiet line with its icon.
function Notice({ icon, title, lit = false, tone = 'quiet', role, actions, children }) {
	const { language } = Language.useLanguage();
	const Icon = icon;
	return (
		<div
			role={role}
			className={lit
				? 'rounded-2xl border border-accent bg-card p-4 ring-2 ring-accent/50'
				: 'rounded-xl border border-line bg-card px-3 py-2.5'}
		>
			<div className="flex items-start gap-3">
				<Icon
					size={lit ? 20 : 18}
					strokeWidth={lit ? 1.75 : 2}
					className={`mt-px flex-none ${lit ? 'text-accent' : tone === 'problem' ? 'text-red-400' : 'text-ink-2'}`}
					aria-hidden="true"
				/>
				<div className="min-w-0 flex-1">
					{title && <h2 className="text-[15px] font-semibold leading-5 text-accent">{title}</h2>}
					<p dir={textDirection(language)} className={`text-balance text-sm leading-relaxed ${title ? 'mt-1 text-ink-2' : 'text-ink'}`}>{children}</p>
					{actions && <div className="mt-3">{actions}</div>}
				</div>
			</div>
		</div>
	);
}

Notice.propTypes = {
	icon: PropTypes.elementType.isRequired,
	title: PropTypes.string,
	lit: PropTypes.bool,
	tone: PropTypes.oneOf(['quiet', 'problem']),
	role: PropTypes.string,
	actions: PropTypes.node,
	children: PropTypes.node,
};

// A question before something that cannot be taken back, in place of the
// button that asked it: the way out first, the deed in red.
function Confirm({ question, confirmLabel, onConfirm, onCancel }) {
	const { t, language } = Language.useLanguage();
	return (
		<div className="animate-fadeIn space-y-3">
			<p dir={textDirection(language)} className="text-balance text-sm leading-relaxed text-ink">{question}</p>
			<div className="flex gap-2">
				<button type="button" autoFocus onClick={onCancel} className="cv-btn cv-btn-quiet h-11 flex-1 sm:h-10 sm:flex-none">
					{t('programme.cancel')}
				</button>
				<button
					type="button"
					onClick={onConfirm}
					className="cv-btn h-11 flex-1 border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20 sm:h-10 sm:flex-none"
				>
					{confirmLabel}
				</button>
			</div>
		</div>
	);
}

Confirm.propTypes = {
	question: PropTypes.string.isRequired,
	confirmLabel: PropTypes.string.isRequired,
	onConfirm: PropTypes.func.isRequired,
	onCancel: PropTypes.func.isRequired,
};

// Where the last change stands. There is no save button, so this line is the
// only word the host gets about it.
function SaveState({ state }) {
	const { t } = Language.useLanguage();
	return (
		<p role="status" className="flex flex-none items-center gap-1.5 text-[13px] text-ink-3">
			{state === 'saving' && (
				<>
					<Spinner className="h-3 w-3" />
					{t('programme.saving')}
				</>
			)}
			{state === 'saved' && (
				<>
					<Check size={14} aria-hidden="true" />
					{t('programme.saved')}
				</>
			)}
			{state === 'notSaved' && <span className="text-red-400">{t('programme.notSaved')}</span>}
		</p>
	);
}

SaveState.propTypes = {
	state: PropTypes.oneOf(['saving', 'saved', 'notSaved']),
};

// What the check says about the whole list, in one line: twelve times
// "playable" down a column would say less.
function CheckSummary({ checking, skipped, unchecked, total }) {
	const { t, language } = Language.useLanguage();
	if (checking) {
		return (
			<p role="status" className="flex items-center gap-1.5 text-[13px] leading-5 text-ink-2">
				<Spinner className="h-3 w-3" />
				{t('programme.checking')}
			</p>
		);
	}
	if (skipped > 0) {
		return (
			<p role="status" className="flex items-start gap-1.5 text-[13px] leading-5 text-ink-2">
				<CircleAlert size={14} className="mt-[3px] flex-none text-red-400" aria-hidden="true" />
				<span dir={textDirection(language)}>{t('programme.skipped', { count: skipped, total })}</span>
			</p>
		);
	}
	// Videos nobody has asked YouTube about yet: their rows say so.
	if (unchecked > 0) return null;
	return (
		<p role="status" className="flex items-center gap-1.5 text-[13px] leading-5 text-ink-3">
			<Check size={14} aria-hidden="true" />
			{t('programme.checkOk')}
		</p>
	);
}

CheckSummary.propTypes = {
	checking: PropTypes.bool,
	skipped: PropTypes.number.isRequired,
	unchecked: PropTypes.number.isRequired,
	total: PropTypes.number.isRequired,
};

// How many videos the list holds. The number ticks when it changes (cv-tick
// in index.css), as a vote count does: what was just added stands at the end
// of the list, which may be out of sight.
function Count({ value }) {
	const [shown, setShown] = useState(value);
	const [tick, setTick] = useState(null); // 'up' | 'down' once it has changed
	if (value !== shown) {
		setShown(value);
		setTick(value > shown ? 'up' : 'down');
	}
	return (
		<span key={value} className={`font-normal tabular-nums text-ink-3 ${tick === 'up' ? 'cv-tick' : tick === 'down' ? 'cv-tick cv-tick-down' : ''}`}>
			{value}
		</span>
	);
}

Count.propTypes = {
	value: PropTypes.number.isRequired,
};

// What a programme does in the channel, for the host who asks: closed until
// then, as the library's explanation is. The block is on the left, the guests
// and the rules are on the right; a phone has all of it in one column.
function Help({ open }) {
	const { t, language } = Language.useLanguage();
	const [rulesBefore, rulesAfter = ''] = t('programme.help.rules').split('{terms}');
	return (
		<div
			id="programme-help"
			className={`grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
		>
			<div className="min-h-0 overflow-hidden" inert={!open}>
				<div dir={textDirection(language)} className="mt-3 grid gap-x-8 gap-y-2 border-t border-line pt-3 text-[13px] leading-relaxed text-ink-2 sm:grid-cols-2">
					<div className="space-y-2">
						<p>{t('programme.help.what')}</p>
						<p>{t('programme.help.check')}</p>
						<p>{t('programme.help.start')}</p>
						<p>{t('programme.help.queue')}</p>
					</div>
					<div className="space-y-2">
						<p>{t('programme.help.guests')}</p>
						<p>{t('programme.help.lock')}</p>
						<p>
							{rulesBefore}
							{/* In a new tab: the room and what the host has typed here stay
							    open. Its words stay together on one line. */}
							<a href="/legal" target="_blank" rel="noopener noreferrer" className="whitespace-nowrap underline underline-offset-2 transition-colors duration-150 hover:text-ink">
								{t('programme.help.terms')}
							</a>
							{rulesAfter}
						</p>
					</div>
				</div>
			</div>
		</div>
	);
}

Help.propTypes = {
	open: PropTypes.bool,
};

function ProgrammeEditor({ programme, onSave, onFindOther, onItsWay, replaced, unanswered, kept, onOver, onStop, onDelete, onClose, links, setLinks, errorCode, errorAt, isConnected }) {
	const { t, language } = Language.useLanguage();
	const running = programme?.phase === 'running';
	const ended = programme?.phase === 'ended';
	const editor = useProgrammeDraft(programme, onSave, { editable: !running && isConnected, onItsWay, replaced, onOver, kept });
	const { draft } = editor;
	// The same width at which the room turns into its phone layout.
	const compact = useMediaQuery('(max-width: 767px)');
	const [linkNote, setLinkNote] = useState(null); // 'notALink' | 'rest'
	const [confirm, setConfirm] = useState(null); // 'stop' | 'delete'
	const [helpOpen, setHelpOpen] = useState(false);
	const [openedAt] = useState(() => Date.now());
	const page = useRef(null);
	const titleId = useId();

	useEffect(() => {
		page.current?.focus({ preventScroll: true });
	}, []);
	useEffect(() => () => editor.flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

	// Where the last change stands: on its way (until the server's programme
	// is the plan this editor sent, editor.confirmed), saved, or refused.
	const [changedAt, setChangedAt] = useState(0);
	const changing = useRef(false); // a change waits to go out
	useEffect(() => {
		if (!editor.pending) {
			changing.current = false;
		} else if (!changing.current) {
			changing.current = true;
			setChangedAt(Date.now());
		}
	}, [editor.pending]);

	// A refusal of a save from this visit, until the host changes something
	// again. The room forgets an error after five seconds; kept only that
	// long, the line said "Saving…" from then on for a change that never went
	// in.
	const [refusal, setRefusal] = useState(null); // { code, at }
	useEffect(() => {
		if (errorCode && errorAt && errorAt > openedAt) setRefusal({ code: errorCode, at: errorAt });
	}, [errorCode, errorAt, openedAt]);
	// A change that came too late for its block still stands here when it was
	// made here (`lost`). One from before the page opened, and that the page
	// did not open on, is gone: the host has to know, also while the block runs
	// and when the page went on to a plan of another device since, which is
	// saved.
	const missed = !!refusal && !changedAt && !editor.sent;
	// The room answers one device's saves in order: while it shows the plan
	// sent last, a refusal was of an older one, also one that comes in late
	// for a change the host undid meanwhile.
	useEffect(() => {
		if (editor.confirmed && refusal && !missed) setRefusal(null);
	}, [editor.confirmed, editor.sentKey, refusal, missed]);
	// The reason, while it holds: "the block runs" says nothing more once it is
	// over, and that it is over stands on the page by itself.
	const reason = refusal && refusal.code !== 'PROGRAMME_OVER' && (running || refusal.code !== 'PROGRAMME_RUNNING')
		&& (missed || (refusal.at > changedAt && !editor.confirmed)) ? refusal.code : null;
	const refused = missed || !!reason;
	// A plan sent from here that the room does not show and the connection no
	// longer carries: answered without going in, or made void by a stop or a
	// delete (WebSocketProvider). Also one kept here while the room went on to
	// another (useProgrammeDraft), and one still without an answer that the
	// room took and replaced: the room never shows that one again.
	const waiting = onItsWay ? onItsWay() : null;
	const lost = !!editor.sentKey && !editor.confirmed && !editor.pending && !!onItsWay && !editor.following
		&& (!waiting || (!!replaced && replaced(waiting)));
	// The room shows a change at once and answers it once its database holds
	// it (Room.js): until then the change is not saved, also when the room
	// shows it, and is lost with the room if this page goes. The room also
	// says so with its plan (`unsaved`), for the owner's other devices that
	// show it.
	const answered = !unanswered || !unanswered();
	// The block was deleted on another device: what stands here is on no server.
	const gone = !programme && !editor.sentKey && !editor.pending && (!!draft.title || draft.entries.length > 0);
	let saveState;
	// While the block runs the page shows the block. A change that could not go
	// out before it began waits behind it.
	if (running) saveState = editor.stuck || refused ? 'notSaved' : undefined;
	else if (refused || lost || gone || editor.stuck || (editor.problem && changedAt > 0)) saveState = 'notSaved';
	else if (editor.pending || (editor.sentKey && !editor.confirmed) || !answered
		|| (editor.sentKey && programme?.unsaved)) saveState = 'saving';
	else if (editor.sentKey) saveState = 'saved';

	const clock = (ms) => programmeClock(ms, language);

	// While the block runs the list is the server's: its begin times follow
	// what was skipped, which the plan in the editor does not know.
	const rows = useMemo(() => (running
		? programme.items.map((item, index) => ({
			key: `at-${index}`,
			videoId: item.videoId,
			start: item.start,
			end: item.end,
			info: item.status != null ? item : null,
			length: item.length,
			startsAt: item.startsAt,
		}))
		: editor.entries), [running, programme, editor.entries]);
	const endsAt = running ? programme.endsAt : editor.endsAt;
	const total = running
		? Math.max(0, Math.round((programme.endsAt - programme.startsAt) / 1000))
		: editor.totalSeconds;
	// A video without an answer is being checked while the plan it is in is on
	// its way to the room, and while the room asks YouTube about it. One in a
	// plan that cannot go out is not checked yet, however long it stands there.
	const onWay = !running && !editor.stuck && ((editor.pending && !editor.problem)
		|| (!!editor.sentKey && !editor.confirmed && !refused && !lost));
	const asked = useMemo(() => new Set((programme?.checking ? programme.items : [])
		.filter(item => item.status == null).map(item => item.videoId)), [programme]);
	const isChecking = (row) => !row.info && (onWay || asked.has(row.videoId));
	const unchecked = rows.filter(row => !row.info).length;
	const awaited = rows.some(isChecking);
	const skipped = rows.filter(row => row.info && row.length === 0).length;

	// The begin times stand in one column, as wide as the longest of them
	// ("20:04" here, "10:04 PM" elsewhere). So do the lengths ("3:56", or
	// "1:30:00" for a part of hours), with their sum under them.
	const times = rows.map(row => (row.length > 0 ? clock(row.startsAt) : null));
	const endTime = total > 0 ? clock(endsAt) : null;
	const railWidth = Math.max(5, ...[...times, endTime].map(time => (time ? time.length : 0)));
	const lengthWidth = Math.max(4, formatTime(total).length, ...rows.map(row => formatTime(row.length).length));

	// Straight from a field whose part leaves nothing to play, "Back" only
	// leaves the field: the row says then what is wrong, and the plan keeps the
	// part from before. The tap takes the focus out of the field before it is a
	// click, so the button looks where the focus is as the tap begins.
	const leavesBadPart = useRef(false);
	const noteBadPart = () => {
		const key = document.activeElement?.closest('[data-reorder-id]')?.dataset.reorderId;
		leavesBadPart.current = !!key && draft.entries.some(entry => entry.key === key && entry.typed);
	};
	const close = () => {
		editor.flush();
		if (leavesBadPart.current) {
			leavesBadPart.current = false;
			page.current?.focus({ preventScroll: true });
			return;
		}
		onClose();
	};

	// Escape leaves what is innermost first: a question, then a field. Only
	// from the page itself does it reach the room, which closes the page.
	const onKeyDown = (event) => {
		if (event.key !== 'Escape') return;
		if (confirm) {
			event.stopPropagation();
			setConfirm(null);
			return;
		}
		const tag = event.target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA') {
			event.stopPropagation();
			page.current?.focus({ preventScroll: true });
		}
	};

	const setDate = (value) => {
		const ms = fromDateTimeInputs(value, timeValue);
		if (ms) editor.setStartsAt(ms);
	};
	const setTime = (value) => {
		const ms = draft.day ? startAtTime(draft.day, value) : fromDateTimeInputs(dateValue, value);
		if (ms) editor.setStartsAt(ms, draft.day);
	};
	// What the date and time fields show while someone types in them. A year
	// typed digit by digit is no date yet ("0002"), an hour cleared to type a
	// new one is no time, and the plan's value written back into the field
	// would undo the typing.
	const [typedDate, setTypedDate] = useState(null);
	const [typedTime, setTypedTime] = useState(null);
	// A field switched off while someone types in it (the block begins, the
	// connection drops) sends no blur: it shows the plan again.
	if (!editor.editable && (typedDate !== null || typedTime !== null)) {
		setTypedDate(null);
		setTypedTime(null);
	}
	// While the block runs, the fields show it as the server runs it, like the
	// list: a change that did not reach the server before the start is no
	// part of it.
	const shown = running ? { title: programme.title || '', startsAt: programme.startsAt } : draft;
	const dateValue = toDateInput(shown.startsAt);
	const timeValue = toTimeInput(shown.startsAt);

	// The links in the field, and what else stands there.
	const lines = links.split('\n').map(linePieces);
	const pieces = lines.flat();
	const found = pieces.filter(piece => piece.id).length;
	// How many more videos the block takes.
	const room = Math.max(0, PROGRAMME_LIMITS.items - draft.entries.length);

	const addLinks = () => {
		const ids = [];
		let left = 0;
		let over = 0;
		const rest = lines.map(line => line.filter(({ id }) => {
			if (id && ids.length < room) {
				ids.push(id);
				return false;
			}
			left += 1;
			if (id) over += 1;
			return true;
		}).map(piece => piece.text).join(' ')).filter(Boolean);
		if (ids.length > 0) editor.addVideos(ids);
		// What was no link, or did not fit into the block, stays in the field,
		// line by line as it was pasted: nothing the host pasted is lost.
		setLinks(rest.join('\n'));
		setLinkNote(over > 0 || left === 0 ? null : ids.length === 0 ? 'notALink' : 'rest');
	};
	// What came of the search for another version of a video, by its id.
	const [otherVersions, setOtherVersions] = useState({});
	const replaceVideo = useLatestRef(editor.replaceVideo);
	const pressedRow = useRef(null); // with the keyboard
	const findOther = async (videoId, button) => {
		const now = (state) => setOtherVersions(all => ({ ...all, [videoId]: state }));
		pressedRow.current = button.matches(':focus-visible') ? button.closest('[role=listitem]') : null;
		now('searching');
		const { videoId: other, message, none } = await onFindOther(videoId);
		now(message);
		// Any reason but "there is none" may be over soon: the button comes back.
		if (message && !none) setTimeout(now, 5000);
		// Once the page is closed, its list has gone out. And the video itself
		// comes back if it plays by now.
		if (other && other !== videoId && page.current) replaceVideo.current(videoId, other);
	};
	// The focus went with the button or with the sentence in its place: it goes
	// on in the same place of the row, or in the first field of the new video.
	// In a closed row no field takes it, and the row's own button does.
	useEffect(() => {
		if (document.activeElement !== document.body) return;
		const next = ['[data-offer]', 'input:not([inert] *)', '[aria-expanded]']
			.map(target => pressedRow.current?.querySelector(target)).find(Boolean);
		next?.focus({ preventScroll: true });
	}, [otherVersions]);

	// Links wait in the field, and the block has no room for them.
	const note = found > 0 && room === 0 ? 'full' : linkNote;

	// Takes a video out. The next row comes to stand under the pointer: the
	// second press of a double click must not take that one out as well.
	const removedAt = useRef(-DOUBLE_CLICK_MS);
	const remove = (key) => {
		const now = performance.now();
		if (now - removedAt.current < DOUBLE_CLICK_MS) return;
		removedAt.current = now;
		editor.remove(key);
	};

	const move = (key, delta, button) => {
		const hadFocus = document.activeElement === button;
		editor.move(key, delta);
		if (!hadFocus) return;
		// A row that moves down is taken out of the page and put back in, and
		// loses the focus on the way. At the end of the list the button it was
		// on is switched off: the one next to it takes over.
		requestAnimationFrame(() => {
			const target = button.disabled ? button.parentElement?.querySelector('button:not(:disabled)') : button;
			target?.focus({ preventScroll: true });
		});
	};

	const startLine = isSameDay(draft.startsAt)
		? t('programme.startsToday', { time: clock(draft.startsAt) })
		: t('programme.startsOn', { date: programmeLongDay(draft.startsAt, language), time: clock(draft.startsAt) });

	return (
		<div
			ref={page}
			role="dialog"
			aria-modal="true"
			aria-labelledby={titleId}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="fixed inset-0 z-[60] flex flex-col bg-page text-ink outline-none animate-in fade-in duration-200"
		>
			{/* YouTube's logo ends the bar. Where the bar has no room for it
			    beside the title (a phone), it takes a row of its own. */}
			<div className="flex flex-wrap items-center gap-x-3 border-b border-line px-3 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] sm:px-6">
				<div className="flex min-w-0 grow basis-[17rem] items-center gap-3">
					<button
						type="button"
						onPointerDown={noteBadPart}
						onClick={close}
						className="cv-hit -ml-1 flex h-10 flex-none items-center gap-1 rounded-lg pl-1 pr-3 text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
					>
						<ChevronLeft size={18} aria-hidden="true" />
						{t('header.back')}
					</button>
					<div className="h-5 w-px flex-none bg-line" aria-hidden="true" />
					{/* The word about saving shares the line of the short title. */}
					<div className="flex min-w-0 flex-1 items-center justify-between gap-3">
						<h1 id={titleId} className="truncate text-base font-semibold text-ink">{t('programme.title')}</h1>
						<SaveState state={saveState} />
					</div>
				</div>
				<YouTubeLogo className="-my-1 ms-auto" />
			</div>

			<div className="custom-scrollbar flex-1 overflow-y-auto overscroll-contain px-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-4 sm:px-6">
				{/* Wider than the app's other pages: a run sheet has columns, and
				    the titles of videos are long. */}
				<div className="mx-auto w-full max-w-4xl space-y-6">
					{!isConnected && (
						<Notice icon={WifiOff} role="status">{t('programme.offline')}</Notice>
					)}

					{running && (
						<Notice
							icon={Lock}
							lit
							title={t('programme.runningTitle')}
							actions={confirm === 'stop' ? (
								<Confirm
									question={t('programme.confirmStop')}
									confirmLabel={t('programme.stop')}
									onConfirm={() => { setConfirm(null); onStop(); }}
									onCancel={() => setConfirm(null)}
								/>
							) : (
								<button type="button" disabled={!isConnected} onClick={() => setConfirm('stop')} className="cv-btn cv-btn-quiet h-11 sm:h-10">
									{t('programme.stop')}
								</button>
							)}
						>
							{total > 0 ? t('programme.runningText', { time: programmeMoment(endsAt, language) }) : t('programme.runningTextOpen')}
						</Notice>
					)}

					{ended && isConnected && (
						<Notice
							icon={CalendarClock}
							lit
							title={t('programme.endedTitle')}
							actions={(
								<button type="button" onClick={editor.save} className="cv-btn cv-btn-accent h-11 px-5 font-semibold sm:h-10">
									{t('programme.planBlock')}
								</button>
							)}
						>
							{t('programme.endedText')}
						</Notice>
					)}

					{reason && (
						<Notice icon={CircleAlert} tone="problem" role="alert">
							{t(programmeErrorKey(reason))}
						</Notice>
					)}

					<section className="space-y-2">
						<div className="grid grid-cols-2 gap-3 md:grid-cols-[minmax(0,1fr)_11rem_8rem]">
							<label className="col-span-2 flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-2 md:col-span-1">
								{t('programme.name')}
								<input
									value={shown.title}
									maxLength={PROGRAMME_LIMITS.title}
									disabled={!editor.editable}
									onChange={(event) => editor.setTitle(event.target.value)}
									onKeyDown={(event) => {
										// Enter leaves the field, but not the one that ends an
										// input method's word (Safari says so by its code 229).
										if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) event.currentTarget.blur();
									}}
									placeholder={t('programme.namePlaceholder')}
									// "Name" is the block's, not the host's: nothing to fill in for the browser.
									autoComplete="off"
									enterKeyHint="done"
									className={FIELD}
								/>
							</label>
							<label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-2">
								{t('programme.date')}
								<input
									type="date"
									value={typedDate ?? dateValue}
									min={toDateInput(openedAt)}
									max={toDateInput(openedAt + PROGRAMME_LIMITS.leadMs)}
									disabled={!editor.editable}
									onChange={(event) => {
										setTypedDate(event.target.value);
										setDate(event.target.value);
									}}
									onBlur={() => setTypedDate(null)}
									className={`${FIELD} tabular-nums`}
								/>
							</label>
							<label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-2">
								{t('programme.start')}
								<input
									type="time"
									value={typedTime ?? timeValue}
									disabled={!editor.editable}
									onChange={(event) => {
										setTypedTime(event.target.value);
										setTime(event.target.value);
									}}
									onBlur={() => setTypedTime(null)}
									className={`${FIELD} tabular-nums`}
								/>
							</label>
						</div>
						<div>
							<div className="flex flex-col gap-1 md:flex-row md:items-start md:justify-between md:gap-4">
								<div className="flex min-w-0 flex-col gap-1">
									{/* The start in words, with its weekday, and what is wrong
									    with it right where it is set. A list that nobody has
									    planned again has no start: the notice above says so. */}
									{!running && (editor.problem ? (
										<p role="alert" className="flex items-start gap-1.5 text-[13px] leading-5 text-red-400">
											<CircleAlert size={14} className="mt-[3px] flex-none" aria-hidden="true" />
											<span dir={textDirection(language)}>{t(`programme.problems.${editor.problem}`)}</span>
										</p>
									) : !draft.over && (
										<p className="text-[13px] leading-5 tabular-nums text-ink-2">{startLine}</p>
									))}
									{/* Whom the programme is for: always there, under the start
									    in words, or in its place while the block runs or is over.
									    The help stands on its line then, so the sentence keeps
									    its distance from it. A quieter second line without an
									    icon, so that nobody takes it for the message in red. A
									    language that has no words of its own for it yet shows
									    the English ones, so the line's own letters say which
									    way it runs. */}
									<p dir="auto" className="text-balance text-[13px] leading-5 text-ink-3 md:mr-8">{t('programme.audience')}</p>
								</div>
								{/* The help: at the end of the same line, as in the library;
								    on a phone under it, where it stays whatever the date is. */}
								<button
									type="button"
									aria-expanded={helpOpen}
									aria-controls="programme-help"
									onClick={() => setHelpOpen((open) => !open)}
									className={`cv-hit flex flex-none items-center gap-1 self-start rounded-md text-[13px] leading-5 transition-colors duration-150 hover:text-ink md:ml-auto ${helpOpen ? 'text-ink' : 'text-ink-2'}`}
								>
									{t('programme.help.title')}
									<ChevronDown size={14} className={`transition-transform duration-150 ${helpOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
								</button>
							</div>
							<Help open={helpOpen} />
						</div>
					</section>

					{editor.editable && (editor.full && !links ? (
						<p dir={textDirection(language)} className="px-3 text-[13px] leading-5 text-ink-2">{t('programme.full', { count: PROGRAMME_LIMITS.items })}</p>
					) : (
						// Where the list grows. It is the page's lit frame, unless a
						// notice above already is: the orange outline, the icon as an
						// orange line, the title in orange. With videos in the list it
						// is one line high and grows with what is pasted.
						<section className={`rounded-2xl border bg-card p-3 sm:p-4 ${ended ? 'border-line' : 'border-accent ring-2 ring-accent/50'}`}>
							<h2 className={`flex items-center gap-2 text-[15px] font-semibold leading-5 ${ended ? 'text-ink' : 'text-accent'}`}>
								<ListPlus size={20} strokeWidth={1.75} className={`flex-none ${ended ? 'text-ink-2' : ''}`} aria-hidden="true" />
								{t('programme.addTitle')}
							</h2>
							{rows.length === 0 && <p dir={textDirection(language)} className="mt-1.5 text-sm leading-relaxed text-ink-2">{t('programme.empty')}</p>}
							<div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
								<textarea
									value={links}
									onChange={(event) => { setLinks(event.target.value); setLinkNote(null); }}
									onKeyDown={(event) => {
										// Enter adds, as in a field of one line; with Shift it
										// starts the next line.
										if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
										event.preventDefault();
										if (pieces.length > 0) addLinks();
									}}
									aria-label={t('programme.addTitle')}
									placeholder={t('programme.linksPlaceholder')}
									// The hint reads in the language's direction, the links in their own.
									dir={links ? 'auto' : textDirection(language)}
									rows={Math.min(6, Math.max(compact || rows.length === 0 ? 2 : 1, links.split('\n').length))}
									enterKeyHint="done"
									autoCapitalize="none"
									autoCorrect="off"
									spellCheck={false}
									className="min-w-0 flex-1 resize-none rounded-xl border border-line bg-page px-3 py-[9px] text-base leading-6 text-ink placeholder:text-ink-3 transition-[border-color,box-shadow] duration-150 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent/70"
								/>
								<button
									type="button"
									onClick={addLinks}
									disabled={pieces.length === 0 || room === 0}
									// Orange once there is something to add; until then a
									// quiet button, so that the frame is the only light.
									className="cv-btn cv-btn-accent h-11 flex-none px-5 font-semibold disabled:bg-raised disabled:text-ink-3 disabled:opacity-100"
								>
									{Math.min(found, room) > 1 ? t('programme.addCount', { count: Math.min(found, room) }) : t('programme.add')}
								</button>
							</div>
							{note && (
								<p role="alert" className="mt-2 flex items-start gap-1.5 text-[13px] leading-5 text-red-400">
									<CircleAlert size={14} className="mt-[3px] flex-none" aria-hidden="true" />
									<span dir={textDirection(language)}>{note === 'full'
										? t('programme.full', { count: PROGRAMME_LIMITS.items })
										: t(note === 'rest' ? 'programme.restNotLinks' : 'programme.notALink')}</span>
								</p>
							)}
						</section>
					))}

					{rows.length > 0 && (
						<section style={{ '--rail': `calc(${railWidth}ch + 0.25rem)`, '--len': `calc(${lengthWidth}ch + 0.25rem)` }}>
							<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 pb-2">
								<h2 className="flex items-baseline gap-2 text-[13px] font-medium text-ink-2">
									{t('programme.list')}
									<Count value={rows.length} />
								</h2>
								{!running && <CheckSummary checking={awaited || !!programme?.checking} skipped={skipped} unchecked={unchecked} total={rows.length} />}
							</div>
							{/* The begin times stand next to titles and pictures from
							    YouTube: the run sheet says first that they are CueVote's. */}
							<OwnDataNote about="programme" className="px-3 pb-3" />

							{/* The heads of the run sheet's columns. A phone has no room for
							    them, and its rows say what they hold. */}
							{!compact && (
								<div aria-hidden="true" className="flex items-center gap-3 px-3 pb-1.5 text-xs text-ink-3">
									<span className="w-[var(--rail)] flex-none text-[13px] leading-4"><span className="text-xs">{t('programme.start')}</span></span>
									<span className="min-w-0 flex-1">{t('programme.video')}</span>
									<span className={`${CUT_COLUMN} ${editor.editable ? 'px-2 [@media(pointer:coarse)]:px-1' : ''}`}>{t('programme.cut')}</span>
									<span className="w-[var(--len)] flex-none text-right text-[13px] leading-4"><span className="text-xs">{t('programme.length')}</span></span>
									{editor.editable && <span className={BUTTONS_COLUMN} />}
								</div>
							)}

							<div role="list">
								<ReorderList order={rows.map(row => row.key).join(' ')} className="space-y-1">
									{rows.map((row, index) => (
										<ProgrammeEntry
											key={row.key}
											entry={row}
											time={times[index]}
											index={index}
											count={rows.length}
											compact={compact}
											editable={editor.editable}
											checking={isChecking(row)}
											playing={running && index === programme.current}
											past={running && programme.current >= 0 && index < programme.current}
											onMove={(delta, button) => move(row.key, delta, button)}
											onRemove={() => remove(row.key)}
											onCut={(cut) => editor.setCut(row.key, cut)}
											onHold={(cut, before) => editor.holdCut(row.key, cut, before)}
											onFindOther={programme ? (event) => findOther(row.videoId, event.currentTarget) : undefined}
											otherVersion={otherVersions[row.videoId]}
										/>
									))}
								</ReorderList>
							</div>

							{/* The last line of the run sheet: when the block ends, in the
							    column of the begin times, the lengths added up in theirs,
							    and what the room plays after it. A video nobody has the
							    length of leaves the end open. */}
							{(awaited || (total > 0 && unchecked === 0)) && (
								<div className={`flex px-3 pt-3 ${compact ? 'items-start gap-2.5' : 'items-center gap-3'}`}>
									<span className="w-[var(--rail)] flex-none text-[13px] leading-5 tabular-nums text-ink-2">
										{awaited ? <Skeleton className="my-1 h-3 w-9" /> : endTime}
									</span>
									{!compact && <span className="w-16 flex-none" aria-hidden="true" />}
									<div className="min-w-0 flex-1">
										<p className="text-[15px] leading-5 text-ink-2">{t('programme.end')}</p>
										<p className="text-[13px] leading-5 text-ink-3">{t('programme.thenQueue')}</p>
									</div>
									<span className="w-[var(--len)] flex-none text-right text-[13px] leading-5 tabular-nums text-ink-2">
										{awaited ? <Skeleton className="my-1 ml-auto h-3 w-7" /> : (
											<>
												<span className="sr-only">{t('programme.total')} </span>
												{formatTime(total)}
											</>
										)}
									</span>
									{editor.editable && <span className={compact ? 'w-4 flex-none' : BUTTONS_COLUMN} aria-hidden="true" />}
								</div>
							)}
						</section>
					)}

					{programme && isConnected && (
						<section className="border-t border-line pt-4">
							{confirm === 'delete' ? (
								<Confirm
									question={t(running ? 'programme.confirmDeleteRunning' : 'programme.confirmDelete')}
									confirmLabel={t('programme.delete')}
									onConfirm={() => {
										setConfirm(null);
										// What still waits to be saved goes first, so that it
										// cannot bring the block back after it is gone.
										editor.flush();
										onDelete();
										onClose();
									}}
									onCancel={() => setConfirm(null)}
								/>
							) : (
								<button
									type="button"
									onClick={() => setConfirm('delete')}
									className="cv-btn -ml-1 h-11 px-3 text-red-400 hover:bg-red-500/10 sm:h-10"
								>
									<Trash2 size={18} aria-hidden="true" />
									{t('programme.delete')}
								</button>
							)}
						</section>
					)}
				</div>
			</div>
		</div>
	);
}

ProgrammeEditor.propTypes = {
	programme: PropTypes.object,
	onSave: PropTypes.func.isRequired,
	onFindOther: PropTypes.func.isRequired,
	onItsWay: PropTypes.func,
	replaced: PropTypes.func,
	unanswered: PropTypes.func,
	kept: PropTypes.object,
	// The block is over, and the editor holds nothing that is not saved.
	onOver: PropTypes.func,
	onStop: PropTypes.func.isRequired,
	onDelete: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	// What stands in the field for links.
	links: PropTypes.string.isRequired,
	setLinks: PropTypes.func.isRequired,
	errorCode: PropTypes.string,
	errorAt: PropTypes.number,
	isConnected: PropTypes.bool,
};

// What stands in the field for links and is not in the list yet, by room. The
// host leaves the page to copy the next link, and a block that is over starts
// the editor anew: what was pasted stays, as long as the tab is open.
const pastedLinks = new Map();

/**
 * The programme editor, for the owner of a private YouTube channel: one list
 * block at a fixed time, laid out as a run sheet (when each video begins,
 * which part of it plays, how long that runs, when the block ends). Every
 * change goes to the server a moment later (useProgrammeDraft); the server
 * checks each video with YouTube and sends back what it found.
 */
export function ProgrammePage({ programme, isConnected = true, roomId, onDelete, openedFrom = null, ...props }) {
	// A block that ends while the page is open leaves a plan with a start in
	// the past. The editor starts over then (`onOver` in useProgrammeDraft), as
	// it does when it opens on a block that is over: the same list, the next
	// full hour.
	const [round, setRound] = useState(0);
	const startOver = () => setRound(n => n + 1);
	const [links, setLinks] = useState(() => pastedLinks.get(roomId) ?? '');
	const keepLinks = (text) => {
		setLinks(text);
		if (text) pastedLinks.set(roomId, text);
		else pastedLinks.delete(roomId);
	};
	// The button that opened the page, or what had the focus then, gets the
	// focus back when the page closes, if it is still there: a keyboard user
	// goes on where they were. Closed by deleting the block, whose line goes
	// with it, the page hands the focus to the list the line was in; opened
	// from the channel settings, which close behind it, to the channel
	// settings button.
	const [opener] = useState(() => openedFrom || document.activeElement);
	const deleted = useRef(false);
	useEffect(() => () => {
		const there = opener && opener !== document.body && opener.isConnected;
		if (there && !deleted.current) {
			opener.focus?.({ preventScroll: true });
			return;
		}
		const list = there ? opener.closest('[data-room-list]') : null;
		if (list) {
			// The list takes the focus this once, and is a plain box again
			// when the focus moves to something else or a pointer goes down.
			// Leaving the window and coming back finds it as it was.
			const release = (event) => {
				if (event.type === 'focusin' && event.target === list) return;
				list.removeAttribute('tabindex');
				document.removeEventListener('focusin', release, true);
				document.removeEventListener('pointerdown', release, true);
			};
			list.setAttribute('tabindex', '-1');
			document.addEventListener('focusin', release, true);
			document.addEventListener('pointerdown', release, true);
			list.focus({ preventScroll: true });
			return;
		}
		[...document.querySelectorAll('[data-room-settings]')].find(button => button.offsetParent !== null)?.focus({ preventScroll: true });
	}, [opener]);
	const deleteBlock = () => {
		deleted.current = true;
		onDelete();
	};
	return (
		<ProgrammeEditor
			key={round}
			programme={programme}
			isConnected={isConnected}
			onDelete={deleteBlock}
			onOver={startOver}
			links={links}
			setLinks={keepLinks}
			{...props}
		/>
	);
}

ProgrammePage.propTypes = {
	programme: PropTypes.object,
	roomId: PropTypes.string,
	// The button the page was opened with, if any.
	openedFrom: PropTypes.object,
	onSave: PropTypes.func.isRequired,
	// Another version of a music video: resolves to its { videoId }, or to the
	// { message } that says why not, with `none` when there is no other version.
	onFindOther: PropTypes.func.isRequired,
	// The plan a save from this device still carries to the server, or null.
	onItsWay: PropTypes.func,
	// Whether the room took a save of this device and shows another plan since.
	replaced: PropTypes.func,
	// Whether a programme change from this device waits for the room's answer.
	unanswered: PropTypes.func,
	// What an editor that closed held and had not saved (useProgrammeDraft).
	kept: PropTypes.object,
	onStop: PropTypes.func.isRequired,
	onDelete: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	errorCode: PropTypes.string,
	errorAt: PropTypes.number,
	isConnected: PropTypes.bool,
};
