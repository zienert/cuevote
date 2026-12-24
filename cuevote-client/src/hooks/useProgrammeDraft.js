// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PROGRAMME_LIMITS, firstStart, infoByVideo, isUnplanned, planEntries } from '../utils/programme';
import { useLatestRef } from './useLatestRef';

let nextKey = 0;
const newKey = () => `entry-${++nextKey}`;

// The start the editor proposes for a new block. `proposed`: no plan has gone
// out with it, and it moves on with the clock (movedOn). `day`: the host has
// not chosen the date (startAtTime).
function proposal(now = Date.now()) {
	const startsAt = firstStart(now);
	return { startsAt, proposed: true, day: startsAt };
}

// The draft with a proposed start that is far enough ahead again: an editor
// may stand open for an hour before the first link goes in.
function movedOn(draft) {
	return draft.proposed && draft.startsAt !== firstStart() ? { ...draft, ...proposal() } : draft;
}

// The room's plan as a draft. `rows` are the rows the editor shows until now:
// one the plan holds unchanged keeps its key, so it stays open, with the
// focus in it, and moves to its place instead of being drawn anew.
// A block that is over is the start of the next one: same list, new time.
// `over`: nobody has planned that one yet. A change to the list goes to the
// room without a start then, which leaves the block over; the host plans the
// next one by setting its start, or with the button ("Plan this block").
// `ownStart`, set by the editor: the host has set the start here, and the room
// has not shown it yet.
function draftFrom(programme, rows = []) {
	const left = rows.filter(row => !row.typed);
	const keyOf = ({ videoId, start, end }) => {
		const at = left.findIndex(row => row.videoId === videoId && row.start === start && (row.end ?? null) === (end ?? null));
		return at < 0 ? newKey() : left.splice(at, 1)[0].key;
	};
	const over = !!programme && (programme.phase === 'ended' || !!programme.over);
	return {
		title: programme?.title || '',
		...(!programme || over ? proposal() : { startsAt: programme.startsAt, proposed: false, day: null }),
		over,
		entries: (programme?.items || []).map(item => ({ key: keyOf(item), videoId: item.videoId, start: item.start, end: item.end })),
	};
}

// A plan as text, to tell whether the server's programme is a plan this
// editor sent: the server keeps the title trimmed and a missing end as null.
// The start of a list nobody has planned means nothing.
function planKey({ title, startsAt, over, items }) {
	return JSON.stringify([
		String(title || '').trim(),
		over ? null : startsAt,
		(items || []).map(({ videoId, start, end }) => [videoId, start, end ?? null]),
	]);
}

// The programme the room shows, as a plan's text.
const roomKey = (programme) => (programme ? planKey({ ...programme, over: isUnplanned(programme) }) : null);

const withEntry = (draft, key, values) => ({
	...draft,
	entries: draft.entries.map(entry => (entry.key === key ? { ...entry, ...values } : entry)),
});

/** The plan a draft stands for, as the editor sends it. */
function planOf(draft) {
	return {
		title: draft.title.trim().slice(0, PROGRAMME_LIMITS.title),
		startsAt: draft.startsAt,
		...(draft.over && { over: true }),
		items: draft.entries.map(({ videoId, start, end }) => ({ videoId, start, end })),
	};
}

// A start this close begins the block for the whole channel as soon as it is
// saved. It waits longer than other changes, and so does what is added to the
// plan until it has gone out: the hour set first on a phone's wheel may name
// the minute that runs now, with the minutes still to come, and a block set to
// begin now gets its videos one by one. Not so long that the start has passed
// by then.
const SOON_MS = 60 * 1000;
const SOON_DELAY_MS = 5 * 1000;

function startDelay(startsAt, delay, now = Date.now()) {
	if (!(startsAt < now + SOON_MS)) return delay;
	return Math.max(delay, Math.min(SOON_DELAY_MS, startsAt + PROGRAMME_LIMITS.pastSlackMs - 1000 - now));
}

// Why a change could not go out: its block began before the change got there.
// The room refuses it from then on. Nothing is wrong with the plan itself.
const BEGAN = 'began';

/** Why the draft cannot be saved now, as a translation key's last part, or null. */
function draftProblem(draft, now) {
	if (!Number.isFinite(draft.startsAt)) return 'noStart';
	// A proposed start that has passed moves on by itself.
	if (!draft.proposed && draft.startsAt < now - PROGRAMME_LIMITS.pastSlackMs) return 'startInPast';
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
 * `confirmed` says whether the server's programme is that plan now. `sent` is
 * the save itself, until the editor goes on to another plan of the room. A plan
 * another device of the owner saved meanwhile replaces the copy, unless a
 * change made here still waits to go out, could not go out or is on its way:
 * that one wins, at the room's start unless the host has set one here. One the
 * room took is not on its way any more, also when the
 * room's word of it came late or with the news of the next plan (`replaced`).
 * A block that is over while the editor is open is the start of the next one:
 * the editor starts anew (`onOver`), as it does when it opens then, unless it
 * holds such a change.
 *
 * An editor that closes with something not saved leaves it in `kept`. The room
 * empties that when the host closed the editor. When the session ran out under
 * it, the editor is there again after the sign-in and goes on as if it had
 * stayed open.
 *
 * @param {object|null} programme the room's programme as the server shows it
 * @param {(plan: {title: string, startsAt: number, items: object[]}) => object} save
 *   sends a plan and gives it back as it went out, with its id
 * @param {{ delay?: number, editable?: boolean, onItsWay?: () => object|null, replaced?: (plan: object) => boolean, onOver?: () => void, kept?: { current: object|null } }} options
 *   editable is false while the block runs: the server refuses changes then.
 *   onItsWay gives the plan a save of this device still carries to the
 *   server, if any: an editor opened again right after closing goes on from it.
 *   replaced says whether the room took a save of this device and shows
 *   another plan since, or none: the editor opens on what the room shows then,
 *   and one that is open goes on from it.
 */
export function useProgrammeDraft(programme, save, { delay = 700, editable = true, onItsWay = null, replaced = null, onOver = null, kept = null } = {}) {
	const [opening] = useState(() => {
		if (kept?.current) return kept.current;
		const waiting = onItsWay ? onItsWay() : null;
		// The room shows that save and only its answer is missing: its block may
		// be over by now, or have the start another device set.
		const shown = !!waiting && programme?.id === waiting.id;
		// One that sets no start goes in only while its block is still to come,
		// at the start that block has by then. Once that block is over, its list
		// stands here for the next one.
		const coming = !waiting?.keepsStart || waiting.startsAt > Date.now();
		const plan = waiting && !shown && coming && !(replaced && replaced(waiting)) ? waiting : null;
		const key = shown ? roomKey(programme) : plan && planKey(plan);
		return {
			draft: {
				...draftFrom(plan || programme),
				...(plan && !plan.over && !plan.keepsStart && { ownStart: true }),
				...(plan?.keepsStart && programme?.phase === 'upcoming' && { startsAt: programme.startsAt }),
				...(plan?.keepsStart && programme?.phase === 'ended' && { ...proposal(), over: true }),
			},
			sent: shown ? waiting : plan,
			sentKey: key,
			answered: !plan || key === roomKey(programme),
			stuck: null,
			seen: { id: programme?.id ?? null, phase: programme?.phase, startsAt: programme?.startsAt },
		};
	});
	const [draft, setDraft] = useState(opening.draft);
	const [pending, setPending] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const timerRef = useRef(null);
	const latestRef = useRef(draft);
	const saveRef = useLatestRef(save);
	const onItsWayRef = useLatestRef(onItsWay);
	const replacedRef = useLatestRef(replaced);
	const unsavedRef = useLatestRef(!!programme?.unsaved);
	const [sentKey, setSentKey] = useState(opening.sentKey);
	// The save this editor sent last or opened on, as it went out, until the
	// editor goes on from another plan of the room.
	const [sent, setSent] = useState(opening.sent);
	const sentRef = useRef(sent);
	// Why the last change made here could not go out (`draftProblem`, BEGAN),
	// or null. It stays until the host changes something again, also when time
	// alone would let the plan go out: a start just past the last day.
	const [stuck, setStuck] = useState(opening.stuck);
	const stuckRef = useRef(stuck);
	// The plan this editor sent last, and whether the server has shown it
	// yet. The server takes one device's saves in order, so until it has,
	// that plan is on its way and replaces whatever the server shows
	// meanwhile: an older plan from here, or one another device saved.
	const sentKeyRef = useRef(opening.sentKey);
	const answeredRef = useRef(opening.answered);
	// The block the room showed here last.
	const seenRef = useRef(opening.seen);

	const serverKey = useMemo(() => roomKey(programme), [programme]);
	const programmeId = programme?.id ?? null;
	const phase = programme?.phase;
	const draftKey = useMemo(() => planKey(planOf(draft)), [draft]);
	// A start that passed by itself is no mistake in the plan the room holds:
	// without a connection the device does not see the block begin.
	const inRoom = phase === 'upcoming' && serverKey === draftKey;
	const problem = stuck && stuck !== BEGAN ? stuck : (inRoom ? null : draftProblem(draft, now));

	const send = useCallback(() => {
		clearTimeout(timerRef.current);
		timerRef.current = null;
		let current = latestRef.current;
		stuckRef.current = draftProblem(current, Date.now());
		setStuck(stuckRef.current);
		if (stuckRef.current) {
			setPending(false);
			return;
		}
		// This plans the block, also when its start was proposed only after the
		// change (restart).
		if (current.proposed && !current.over) {
			current = { ...current, proposed: false };
			latestRef.current = current;
			setDraft(current);
		}
		const plan = planOf(current);
		const key = planKey(plan);
		// The start of the block as the room shows it: one another device sets
		// meanwhile stays. While the database refuses the plan, its start goes
		// along: a server that starts anew then knows only an older one.
		const keepsStart = seenRef.current.phase === 'upcoming' && !current.ownStart && !current.over && !unsavedRef.current;
		sentKeyRef.current = key;
		answeredRef.current = false;
		setSentKey(key);
		sentRef.current = saveRef.current(keepsStart ? { ...plan, keepsStart } : plan);
		setSent(sentRef.current);
		setPending(false);
	}, [saveRef, unsavedRef]);

	const edit = useCallback((update) => {
		setDraft(previous => {
			const next = update(previous);
			latestRef.current = next;
			return next;
		});
	}, []);

	// The clock the "in the past" check, the begin times and a proposed start
	// go by.
	useEffect(() => {
		const id = setInterval(() => {
			setNow(Date.now());
			edit(movedOn);
		}, 15 * 1000);
		return () => clearInterval(id);
	}, [edit]);

	// The start the room will begin at: it does so without waiting for anyone.
	const roomStart = phase === 'upcoming' ? programme.startsAt : null;
	const change = useCallback((update, startsAt = movedOn(latestRef.current).startsAt) => {
		if (!editable) return;
		edit((previous) => {
			const next = update(movedOn(previous));
			// The first change to a new block plans it for the start proposed.
			return next.proposed && !next.over ? { ...next, proposed: false } : next;
		});
		stuckRef.current = null;
		setStuck(null);
		setPending(true);
		clearTimeout(timerRef.current);
		timerRef.current = setTimeout(send, startsAt === roomStart ? delay : startDelay(startsAt, delay));
	}, [delay, edit, editable, roomStart, send]);

	// Closing the editor sends what is still waiting. So does leaving the
	// page: a closed tab or a locked phone may not come back to send it, and a
	// start close by has passed when it does.
	const flush = useCallback(() => {
		if (timerRef.current) send();
	}, [send]);
	useEffect(() => {
		const onHide = () => { if (document.hidden) flush(); };
		document.addEventListener('visibilitychange', onHide);
		window.addEventListener('pagehide', flush);
		return () => {
			document.removeEventListener('visibilitychange', onHide);
			window.removeEventListener('pagehide', flush);
		};
	}, [flush]);

	// Plans the list of a block that is over as it stands, changed or not, for
	// the start the page shows; a proposed one that has passed meanwhile (the
	// device slept) moves on first. The same plan still on its way to the
	// server goes out once: the connection sends it again until the server
	// answers (WebSocketProvider), and another click would add a save the
	// server takes as well, which a stop or a delete has to name. One the room
	// took and replaced since brings nothing more: the click sends the plan
	// again.
	const saveNow = useCallback(() => {
		if (!editable) return;
		const shown = latestRef.current;
		const next = { ...(shown.startsAt > Date.now() ? shown : movedOn(shown)), proposed: false, over: false, ownStart: true };
		const waiting = !timerRef.current && onItsWayRef.current ? onItsWayRef.current() : null;
		if (waiting && planKey(waiting) === planKey(planOf(next))
			&& !(replacedRef.current && replacedRef.current(waiting))) return;
		latestRef.current = next;
		setDraft(next);
		send();
	}, [editable, send, onItsWayRef, replacedRef]);
	useEffect(() => {
		if (kept) kept.current = null;
		return () => {
			if (timerRef.current) send();
			const left = latestRef.current;
			if (kept && (stuckRef.current || !answeredRef.current || left.entries.some(entry => entry.typed))) {
				kept.current = {
					draft: left,
					sent: sentRef.current,
					sentKey: sentKeyRef.current,
					answered: answeredRef.current,
					stuck: stuckRef.current,
					seen: seenRef.current,
				};
			}
		};
	}, [send, kept]);

	const onOverRef = useLatestRef(onOver);
	useEffect(() => {
		const seen = seenRef.current;
		seenRef.current = { id: programmeId, phase, startsAt: programme?.startsAt };
		const other = programmeId !== seen.id;
		// Not over once more: the list of the block that is over was changed,
		// here or on another device.
		const over = phase === 'ended' && (seen.phase !== 'ended' || (other && !isUnplanned(programme)));
		if (!other && !over && phase !== 'running') return;
		// The room's plan is the last save of this editor: also a changed list
		// that went into a block planned meanwhile (Room.handleProgrammeSave).
		const own = !!programme && programme.id === sentRef.current?.id;
		if (own && serverKey !== sentKeyRef.current) {
			sentKeyRef.current = serverKey;
			setSentKey(serverKey);
		}
		if (own && latestRef.current.ownStart && latestRef.current.startsAt === programme.startsAt) {
			latestRef.current = { ...latestRef.current, ownStart: false };
			setDraft(latestRef.current);
		}
		// Another device planned the next block meanwhile, or moved this one: a
		// list changed here goes into that block, at its start, unless the host
		// has set one here. So does a plan whose own block came and went while
		// this device slept: with that start, the next change would begin the
		// block once more, if it was stopped soon after it.
		const slept = other && !own && phase !== 'ended'
			&& latestRef.current.startsAt === seen.startsAt && seen.startsAt <= Date.now();
		const moved = other && !latestRef.current.ownStart && latestRef.current.startsAt !== programme?.startsAt;
		if (phase === 'upcoming' && (slept || moved || latestRef.current.over)) {
			restart({ startsAt: programme.startsAt, proposed: false, day: null, over: false });
		} else if (slept) {
			restart({ ...proposal(), over: !!programme });
		}
		if (other && serverKey != null && serverKey === sentKeyRef.current) {
			answeredRef.current = true;
			// A change made after that one still has not gone in.
			if (stuckRef.current === BEGAN && planKey(planOf(latestRef.current)) === serverKey) {
				stuckRef.current = null;
				setStuck(null);
			}
			if (!over && phase !== 'running') return;
		}
		if (phase === 'running') {
			tooLate();
			return;
		}
		// What stands here may outlast the block: a change that came too late,
		// or a part that leaves nothing to play. It goes on without the start
		// of that block, as a list does in an editor that opens now. With it,
		// the next change would begin the block again, if it was stopped soon
		// after its start. A start the host has set here meanwhile stays, but
		// not the old one of a block that another device moved.
		const { startsAt, ownStart } = latestRef.current;
		if (over && (!ownStart || startsAt === programme.startsAt || startsAt === seen.startsAt
			|| (stuckRef.current === BEGAN && startsAt <= Date.now()))) restart({ ...proposal(), over: true });
		// A block this editor saw run: the room refused what went out from here
		// meanwhile, so nothing is on its way any more.
		const ran = over && seen.phase === 'running';
		if (!ran && (timerRef.current || !answeredRef.current)) return;
		goOn(over);
	}, [programmeId, phase]); // eslint-disable-line react-hooks/exhaustive-deps

	// The room took the last save of this editor and shows another plan since,
	// or none, without the editor having seen its own plan there: the
	// connection dropped before the room's word of it, or came back with the
	// news of both at once. The effect above still takes the save for one on
	// its way then. Until the editor has gone on, the line must not say that
	// the change was lost.
	const following = !!sent && !pending && phase !== 'running' && !!replaced && replaced(sent);
	useEffect(() => {
		if (!following || answeredRef.current) return;
		answeredRef.current = true;
		// A change made after this render and before the effect runs wins.
		if (!timerRef.current) goOn(phase === 'ended');
	}, [following]); // eslint-disable-line react-hooks/exhaustive-deps

	// What stands here goes on with another start than its own, which means
	// nothing any more.
	function restart(start) {
		latestRef.current = { ...latestRef.current, ownStart: false, ...start };
		setDraft(latestRef.current);
		// A device that woke after the start said so of the change itself.
		if (stuckRef.current !== 'startInPast') return;
		stuckRef.current = BEGAN;
		setStuck(BEGAN);
	}

	// The block runs, and the room refuses what has not gone in. That stays
	// with the editor, which has it again once the block is over.
	function tooLate() {
		if (!timerRef.current && answeredRef.current) return;
		clearTimeout(timerRef.current);
		timerRef.current = null;
		setPending(false);
		if (planKey(planOf(latestRef.current)) === serverKey) {
			answeredRef.current = true;
			return;
		}
		stuckRef.current = BEGAN;
		setStuck(BEGAN);
	}

	// Goes on from what the room shows now. `over`: its block is over.
	function goOn(over) {
		if (phase === 'running') return;
		sentRef.current = null;
		setSent(null);
		if (!programme) {
			// Deleted: nothing of this editor is on the server, or on its way.
			sentKeyRef.current = null;
			setSentKey(null);
			answeredRef.current = true;
			// The list of a block that was over is one for a new block now.
			if (latestRef.current.over) {
				latestRef.current = { ...latestRef.current, over: false };
				setDraft(latestRef.current);
			}
			return;
		}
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
	}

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
		stuck: !!stuck,
		pending,
		sent,
		sentKey,
		confirmed: sentKey != null && serverKey === sentKey,
		following,
		editable,
		full: draft.entries.length >= PROGRAMME_LIMITS.items,
		setTitle: (title) => change(d => ({ ...d, title: title.slice(0, PROGRAMME_LIMITS.title) })),
		// `day`: kept while the host sets only the time, null with a date of theirs.
		setStartsAt: (startsAt, day = null) => change(d => ({ ...d, startsAt, day, proposed: false, over: false, ownStart: true }), startsAt),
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
