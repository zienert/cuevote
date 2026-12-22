// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PROGRAMME_LIMITS, firstStart, infoByVideo, planEntries } from '../utils/programme';
import { useLatestRef } from './useLatestRef';

let nextKey = 0;
const newKey = () => `entry-${++nextKey}`;

// The room's plan as a draft. `rows` are the rows the editor shows until now:
// one the plan holds unchanged keeps its key, so it stays open, with the
// focus in it, and moves to its place instead of being drawn anew.
function draftFrom(programme, rows = []) {
	const left = rows.filter(row => !row.typed);
	const keyOf = ({ videoId, start, end }) => {
		const at = left.findIndex(row => row.videoId === videoId && row.start === start && (row.end ?? null) === (end ?? null));
		return at < 0 ? newKey() : left.splice(at, 1)[0].key;
	};
	return {
		title: programme?.title || '',
		// A block that is over is the start of the next one: same list, new time.
		startsAt: !programme || programme.phase === 'ended' ? firstStart() : programme.startsAt,
		entries: (programme?.items || []).map(item => ({ key: keyOf(item), videoId: item.videoId, start: item.start, end: item.end })),
	};
}

// A plan as text, to tell whether the server's programme is a plan this
// editor sent: the server keeps the title trimmed and a missing end as null.
function planKey({ title, startsAt, items }) {
	return JSON.stringify([
		String(title || '').trim(),
		startsAt,
		(items || []).map(({ videoId, start, end }) => [videoId, start, end ?? null]),
	]);
}

const withEntry = (draft, key, values) => ({
	...draft,
	entries: draft.entries.map(entry => (entry.key === key ? { ...entry, ...values } : entry)),
});

/** The plan a draft stands for, as the editor sends it. */
function planOf(draft) {
	return {
		title: draft.title.trim().slice(0, PROGRAMME_LIMITS.title),
		startsAt: draft.startsAt,
		items: draft.entries.map(({ videoId, start, end }) => ({ videoId, start, end })),
	};
}

/** Why the draft cannot be saved now, as a translation key's last part, or null. */
function draftProblem(draft, now) {
	if (!Number.isFinite(draft.startsAt)) return 'noStart';
	if (draft.startsAt < now - PROGRAMME_LIMITS.pastSlackMs) return 'startInPast';
	// The date field ends at the last day, but a time later in that day is
	// still too far: the server would refuse it.
	if (draft.startsAt > now + PROGRAMME_LIMITS.leadMs) return 'tooFar';
	if (draft.entries.some(entry => entry.end != null && entry.end <= entry.start)) return 'badCut';
	return null;
}

// What YouTube said about each video: what was known before, and what the
// room's programme says now. A video the room asks about again is open until
// the answer is in; one its plan no longer holds stays known here, so a list
// another device replaced or deleted keeps its titles and its lengths.
function withAnswers(known, programme) {
	const info = new Map([...known, ...infoByVideo(programme)]);
	for (const { videoId, status } of programme?.items || []) {
		if (status == null) info.delete(videoId);
	}
	return info;
}

/**
 * The plan the owner edits in the programme editor. The editor works on its
 * own copy, taken when it opens, and sends the whole plan to the server a
 * moment after every change (`save`), so there is no save button to forget.
 * What YouTube said about each video comes back with the server's programme.
 * `sentKey` is the plan this editor sent last, or the one it kept when the
 * room went on to another while a change made here could not go out, and
 * `confirmed` says whether the server's programme is that plan now. A plan
 * another device of the owner saved meanwhile replaces the copy, unless a
 * change made here still waits to go out, could not go out or is on its way:
 * that one wins.
 * A block that is over while the editor is open is the start of the next one:
 * the editor starts anew (`onOver`), as it does when it opens then, unless it
 * holds such a change.
 *
 * @param {object|null} programme the room's programme as the server shows it
 * @param {(plan: {title: string, startsAt: number, items: object[]}) => void} save
 * @param {{ delay?: number, editable?: boolean, onItsWay?: () => object|null, replaced?: (plan: object) => boolean, onOver?: () => void }} options
 *   editable is false while the block runs: the server refuses changes then.
 *   onItsWay gives the plan a save of this device still carries to the
 *   server, if any: an editor opened again right after closing goes on from it.
 *   replaced says whether the room, as the instance the tab talks to now,
 *   showed that save and shows another plan since, one another device saved,
 *   or answered it as replaced: the editor opens on the room's plan then, and
 *   one open on that save goes on from it.
 */
export function useProgrammeDraft(programme, save, { delay = 700, editable = true, onItsWay = null, replaced = null, onOver = null } = {}) {
	const [opening] = useState(() => {
		const waiting = onItsWay ? onItsWay() : null;
		const plan = waiting && !(replaced && replaced(waiting)) ? waiting : null;
		const key = plan ? planKey(plan) : null;
		return { plan, key, answered: !plan || key === (programme ? planKey(programme) : null) };
	});
	const [draft, setDraft] = useState(() => draftFrom(opening.plan || programme));
	const [pending, setPending] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const timerRef = useRef(null);
	const latestRef = useRef(draft);
	const saveRef = useLatestRef(save);
	const onItsWayRef = useLatestRef(onItsWay);
	const replacedRef = useLatestRef(replaced);
	const [sentKey, setSentKey] = useState(opening.key);
	// Whether the host changed or sent the plan in this editor since it
	// opened, also a change that could not go out (`stuck`, `typed`). The ref
	// says so at once, also to an effect that runs before the next render.
	const [editedHere, setEditedHere] = useState(false);
	const editedRef = useRef(false);
	// Why the last change made here could not go out (`draftProblem`), or
	// null. It stays until the host changes something again, also when time
	// alone would let the plan go out: a start just past the last day.
	const [stuck, setStuck] = useState(null);
	const stuckRef = useRef(null);
	// The plan this editor sent last, and whether the server has shown it
	// yet. The server takes one device's saves in order, so until it has,
	// that plan is on its way and replaces whatever the server shows
	// meanwhile: an older plan from here, or one another device saved.
	const sentKeyRef = useRef(opening.key);
	const answeredRef = useRef(opening.answered);

	// The clock the "in the past" check and the begin times go by.
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 15 * 1000);
		return () => clearInterval(id);
	}, []);

	const serverKey = useMemo(() => (programme ? planKey(programme) : null), [programme]);
	const programmeId = programme?.id ?? null;
	const phase = programme?.phase;
	const draftKey = useMemo(() => planKey(planOf(draft)), [draft]);
	// A start that passed by itself is no mistake in the plan the room holds:
	// without a connection the device does not see the block begin.
	const inRoom = phase === 'upcoming' && serverKey === draftKey;
	const problem = stuck ?? (inRoom ? null : draftProblem(draft, now));

	const send = useCallback(() => {
		clearTimeout(timerRef.current);
		timerRef.current = null;
		const current = latestRef.current;
		stuckRef.current = draftProblem(current, Date.now());
		setStuck(stuckRef.current);
		if (stuckRef.current) {
			setPending(false);
			return;
		}
		const plan = planOf(current);
		const key = planKey(plan);
		sentKeyRef.current = key;
		answeredRef.current = false;
		setSentKey(key);
		editedRef.current = true;
		setEditedHere(true);
		saveRef.current(plan);
		setPending(false);
	}, [saveRef]);

	const edit = useCallback((update) => {
		editedRef.current = true;
		setEditedHere(true);
		setDraft(previous => {
			const next = update(previous);
			latestRef.current = next;
			return next;
		});
	}, []);

	const change = useCallback((update) => {
		if (!editable) return;
		edit(update);
		stuckRef.current = null;
		setStuck(null);
		setPending(true);
		clearTimeout(timerRef.current);
		timerRef.current = setTimeout(send, delay);
	}, [delay, edit, editable, send]);

	// Closing the editor sends what is still waiting.
	const flush = useCallback(() => {
		if (timerRef.current) send();
	}, [send]);

	// Sends the plan as it stands, changed or not: a block that is over,
	// planned again with its start still ahead. The same plan still on its
	// way to the server goes out once: the connection sends it again until
	// the server answers (WebSocketProvider), and another click would add a
	// save the server takes as well, which a stop or a delete has to name.
	// One the room took and replaced since brings nothing more: the click
	// sends the plan again.
	const saveNow = useCallback(() => {
		if (!editable) return;
		const waiting = !timerRef.current && onItsWayRef.current ? onItsWayRef.current() : null;
		if (waiting && planKey(waiting) === planKey(planOf(latestRef.current))
			&& !(replacedRef.current && replacedRef.current(waiting))) return;
		send();
	}, [editable, send, onItsWayRef, replacedRef]);
	useEffect(() => () => {
		if (timerRef.current) send();
	}, [send]);

	const seenRef = useRef({ id: programmeId, phase });
	const onOverRef = useLatestRef(onOver);
	useEffect(() => {
		const seen = seenRef.current;
		seenRef.current = { id: programmeId, phase };
		const other = programmeId !== seen.id;
		const over = phase === 'ended' && (other || seen.phase !== 'ended');
		if (!other && !over) return;
		if (other && serverKey != null && serverKey === sentKeyRef.current) {
			answeredRef.current = true;
			if (!over) return;
		}
		if (timerRef.current || !answeredRef.current) return;
		if (!programme) {
			// Deleted: nothing of this editor is on the server.
			sentKeyRef.current = null;
			setSentKey(null);
			return;
		}
		if (phase === 'running') return;
		// A change here that could not go out (a start in the past, say) stays
		// in view until the host fixes it, and so does a part typed into a row
		// that leaves nothing to play, while the block it is for can still be
		// changed. The room runs another plan than this one now: the line says
		// so (`lost` in ProgrammePage), also when nothing went out from here.
		const current = latestRef.current;
		if (stuckRef.current || (current.entries.some(entry => entry.typed) && !draftProblem(current, Date.now()))) {
			sentKeyRef.current ??= planKey(planOf(current));
			setSentKey(sentKeyRef.current);
			return;
		}
		// Over without this editor having seen it run, as on a device that
		// slept through it.
		if (over) {
			onOverRef.current?.();
			return;
		}
		// The plan as it stands here, saved once more: the rows stay as they are.
		if (planKey(planOf(current)) !== serverKey) {
			const next = draftFrom(programme, current.entries);
			latestRef.current = next;
			setDraft(next);
		}
		sentKeyRef.current = serverKey;
		setSentKey(serverKey);
	}, [programmeId, phase]); // eslint-disable-line react-hooks/exhaustive-deps

	// The save this editor opened on, once the room answered it as replaced:
	// a room woken after an unload never showed it to this tab, took it
	// before and runs a later plan now (Room.js). Unless a change was made
	// here since, also one that could not go out, the editor goes on from
	// the room's plan, as if it had opened after the answer. Until then the
	// line says the plan is on its way (`following`), not that it was lost.
	// A change made after this render and before the effect runs wins too.
	// Once the room has shown that save here, the effect above follows it.
	const following = !!opening.plan && !editedHere && !pending && sentKey === opening.key
		&& !!onItsWay && !onItsWay()
		&& (!programme || (programme.phase === 'upcoming' && editable))
		&& !!replaced && replaced(opening.plan);
	useEffect(() => {
		if (!following || answeredRef.current || editedRef.current) return;
		answeredRef.current = true;
		const next = draftFrom(programme, latestRef.current.entries);
		latestRef.current = next;
		setDraft(next);
		sentKeyRef.current = serverKey;
		setSentKey(serverKey);
	}, [following]); // eslint-disable-line react-hooks/exhaustive-deps

	const [checked, setChecked] = useState(() => ({ programme, info: withAnswers(new Map(), programme) }));
	if (checked.programme !== programme) setChecked({ programme, info: withAnswers(checked.info, programme) });
	const plan = useMemo(() => planEntries(draft.startsAt, draft.entries, checked.info), [draft, checked.info]);
	const totalSeconds = plan.entries.reduce((sum, entry) => sum + entry.length, 0);

	return {
		draft,
		entries: plan.entries,
		endsAt: plan.endsAt,
		totalSeconds,
		problem,
		pending,
		sentKey,
		confirmed: sentKey != null && serverKey === sentKey,
		following,
		editable,
		full: draft.entries.length >= PROGRAMME_LIMITS.items,
		setTitle: (title) => change(d => ({ ...d, title: title.slice(0, PROGRAMME_LIMITS.title) })),
		setStartsAt: (startsAt) => change(d => ({ ...d, startsAt })),
		addVideos: (videoIds) => change(d => ({
			...d,
			entries: [
				...d.entries,
				...videoIds.map(videoId => ({ key: newKey(), videoId, start: 0, end: null })),
			].slice(0, PROGRAMME_LIMITS.items),
		})),
		remove: (key) => change(d => ({ ...d, entries: d.entries.filter(entry => entry.key !== key) })),
		move: (key, delta) => change(d => {
			const from = d.entries.findIndex(entry => entry.key === key);
			const to = from + delta;
			if (from < 0 || to < 0 || to >= d.entries.length) return d;
			const entries = [...d.entries];
			const [entry] = entries.splice(from, 1);
			entries.splice(to, 0, entry);
			return { ...d, entries };
		}),
		// start and end in seconds; end null plays the video to its end.
		setCut: (key, { start, end }) => change(d => withEntry(d, key, {
			start: Math.max(0, Math.min(start, PROGRAMME_LIMITS.seconds)),
			end: end == null ? null : Math.max(1, Math.min(end, PROGRAMME_LIMITS.seconds)),
			typed: null,
		})),
		// A part typed into a row that leaves nothing to play: it stays with
		// the row until the host corrects it, and out of the plan. The plan
		// keeps the part that stood `before` the host began to type, not what
		// the fields held on the way ("0:13" of "1:30", or an end cleared to
		// type a new one).
		holdCut: (key, typed, before) => {
			if (!editable) return;
			const entry = latestRef.current.entries.find(item => item.key === key);
			if (!entry) return;
			const passed = entry.start !== before.start || (entry.end ?? null) !== before.end;
			(passed ? change : edit)(d => withEntry(d, key, { ...before, typed }));
		},
		flush,
		save: saveNow,
	};
}
