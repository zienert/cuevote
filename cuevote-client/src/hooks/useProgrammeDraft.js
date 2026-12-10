// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PROGRAMME_LIMITS, firstStart, infoByVideo, planEntries } from '../utils/programme';
import { useLatestRef } from './useLatestRef';

let nextKey = 0;
const newKey = () => `entry-${++nextKey}`;

function draftFrom(programme) {
	if (!programme || programme.phase === 'ended') {
		// A block that is over is the start of the next one: same list, new time.
		return {
			title: programme?.title || '',
			startsAt: firstStart(),
			entries: (programme?.items || []).map(item => ({ key: newKey(), videoId: item.videoId, start: item.start, end: item.end })),
		};
	}
	return {
		title: programme.title || '',
		startsAt: programme.startsAt,
		entries: programme.items.map(item => ({ key: newKey(), videoId: item.videoId, start: item.start, end: item.end })),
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

/**
 * The plan the owner edits in the programme editor. The editor works on its
 * own copy, taken when it opens, and sends the whole plan to the server a
 * moment after every change (`save`), so there is no save button to forget.
 * What YouTube said about each video comes back with the server's programme.
 * `sentKey` is the plan this editor sent last, and `confirmed` says whether
 * the server's programme is that plan now. A plan another device of the
 * owner saved meanwhile replaces the copy, unless a change made here still
 * waits to go out: that one wins.
 *
 * @param {object|null} programme the room's programme as the server shows it
 * @param {(plan: {title: string, startsAt: number, items: object[]}) => void} save
 * @param {{ delay?: number, editable?: boolean }} options editable is false
 *   while the block runs: the server refuses changes then
 */
export function useProgrammeDraft(programme, save, { delay = 700, editable = true } = {}) {
	const [draft, setDraft] = useState(() => draftFrom(programme));
	const [pending, setPending] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const timerRef = useRef(null);
	const latestRef = useRef(draft);
	const saveRef = useLatestRef(save);
	const [sentKey, setSentKey] = useState(null);
	// Every plan this editor sent, so an answer to an older one is known as
	// its own while a newer one is on its way.
	const sentKeysRef = useRef(new Set());

	// The clock the "in the past" check and the begin times go by.
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 15 * 1000);
		return () => clearInterval(id);
	}, []);

	const problem = draftProblem(draft, now);

	const send = useCallback(() => {
		clearTimeout(timerRef.current);
		timerRef.current = null;
		const current = latestRef.current;
		if (draftProblem(current, Date.now())) {
			setPending(false);
			return;
		}
		const plan = {
			title: current.title.trim().slice(0, PROGRAMME_LIMITS.title),
			startsAt: current.startsAt,
			items: current.entries.map(({ videoId, start, end }) => ({ videoId, start, end })),
		};
		const key = planKey(plan);
		sentKeysRef.current.add(key);
		setSentKey(key);
		saveRef.current(plan);
		setPending(false);
	}, [saveRef]);

	const change = useCallback((update) => {
		if (!editable) return;
		setDraft(previous => {
			const next = update(previous);
			latestRef.current = next;
			return next;
		});
		setPending(true);
		clearTimeout(timerRef.current);
		timerRef.current = setTimeout(send, delay);
	}, [delay, editable, send]);

	// Closing the editor sends what is still waiting.
	const flush = useCallback(() => {
		if (timerRef.current) send();
	}, [send]);

	// Sends the plan as it stands, changed or not: a block that is over,
	// planned again with its start still ahead.
	const saveNow = useCallback(() => {
		if (editable) send();
	}, [editable, send]);
	useEffect(() => () => {
		if (timerRef.current) send();
	}, [send]);

	const serverKey = useMemo(() => (programme ? planKey(programme) : null), [programme]);
	const programmeId = programme?.id ?? null;
	const seenIdRef = useRef(programmeId);
	useEffect(() => {
		if (programmeId === seenIdRef.current) return;
		seenIdRef.current = programmeId;
		if (timerRef.current) return;
		if (!programme) {
			setSentKey(null); // deleted: nothing of this editor is on the server
			return;
		}
		if (programme.phase !== 'upcoming' || !editable || sentKeysRef.current.has(serverKey)) return;
		// A change here that could not go out (a start in the past, say) stays
		// in view until the host fixes it.
		if (draftProblem(latestRef.current, Date.now())) return;
		const next = draftFrom(programme);
		latestRef.current = next;
		setDraft(next);
		setSentKey(serverKey);
	}, [programmeId]); // eslint-disable-line react-hooks/exhaustive-deps

	const info = useMemo(() => infoByVideo(programme), [programme]);
	const plan = useMemo(() => planEntries(draft.startsAt, draft.entries, info), [draft, info]);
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
		setCut: (key, { start, end }) => change(d => ({
			...d,
			entries: d.entries.map(entry => (entry.key === key
				? { ...entry, start: Math.max(0, Math.min(start, PROGRAMME_LIMITS.seconds)), end: end == null ? null : Math.max(1, Math.min(end, PROGRAMME_LIMITS.seconds)) }
				: entry)),
		})),
		flush,
		save: saveNow,
	};
}
