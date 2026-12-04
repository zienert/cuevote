// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { CalendarClock, CalendarPlus, Pencil, Power } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { Skeleton } from './Skeleton';
import { isSameDay, programmeClock, programmeDay } from './programmeFormat';

// What the room's programme says, under the player: the block that runs and
// the entry after this one, or when the next block begins. It is drawn as a
// row of the list below it (the same surface, the same picture column, the
// same two sizes of text), so the programme reads as the first thing in the
// room's list and not as a banner.
//
// On a device that shows the player it holds the button that switches the
// block on (Developer Policies III.C.2: the user starts the playback), and
// next to the button who plays: YouTube. While that button is there the row
// is the one lit thing of the room, with the orange outline.
//
// Nothing here may lie over the player (Required Minimum Functionality,
// "Overlays and frames"), so this is a block of its own below it.
export function ProgrammeStrip({
	programme,
	currentTrack,
	isOwner = false,
	needsSwitchOn = false,
	onSwitchOn,
	pausedHere = false,
	onResume,
	onEdit,
}) {
	const { t, language } = Language.useLanguage();

	// What this device can do about the block right now. Its place opens and
	// closes instead of jumping: on a phone the button has a line of its own,
	// and the list below would leap up under the finger that just pressed it.
	// While the place closes it still shows what it held.
	const action = needsSwitchOn ? 'switchOn' : pausedHere ? 'resume' : null;
	const [held, setHeld] = useState(action);
	if (action && action !== held) setHeld(action);
	useEffect(() => {
		if (action) return undefined;
		const timer = setTimeout(() => setHeld(null), 220);
		return () => clearTimeout(timer);
	}, [action]);

	if (!programme) return null;
	const { phase } = programme;
	// A block that is over says nothing to guests; the owner may plan the next.
	if (phase === 'ended' && !isOwner) return null;
	// Nor does a coming block in which nothing can play: YouTube has answered,
	// and it would end the moment it begins.
	if (phase === 'upcoming' && !isOwner && !programme.checking && programme.endsAt <= programme.startsAt) return null;

	const clock = (ms) => programmeClock(ms, language);
	const running = phase === 'running';
	// The room's current track is an entry of this block: only then does
	// `current` say which entry comes next.
	const entryPlays = running && currentTrack?.programmeId === programme.id;
	const next = entryPlays
		? programme.items.slice(programme.current + 1).find(item => item.length > 0)
		: null;

	let when;
	if (running) {
		// Until YouTube has answered, nothing says when the block ends.
		when = programme.endsAt > programme.startsAt
			? t('programme.nowUntil', { time: clock(programme.endsAt) })
			: t('programme.now');
	} else if (phase === 'upcoming') {
		when = isSameDay(programme.startsAt)
			? t('programme.upcomingToday', { time: clock(programme.startsAt) })
			: t('programme.upcomingOn', { date: programmeDay(programme.startsAt, language), time: clock(programme.startsAt) });
	} else {
		when = t('programme.ended');
	}

	const lit = action === 'switchOn';
	const editLabel = phase === 'ended' ? t('programme.planNext') : t('programme.edit');
	const EditIcon = phase === 'ended' ? CalendarPlus : Pencil;

	return (
		// The column of the room's list (Queue, PlaylistView): as wide, with the
		// same room at its sides.
		<div className="mx-auto w-full max-w-3xl flex-none px-3 py-3 sm:px-4">
			{/* The border takes one pixel of the row's padding, so that its
			    content stays in line with the rows of the list below. */}
			<div
				className={`flex flex-col rounded-xl border bg-card px-[11px] py-[9px] transition-[border-color,box-shadow] duration-200 ease-cv motion-reduce:transition-none sm:flex-row sm:items-center ${lit ? 'border-accent ring-2 ring-accent/50' : 'border-transparent'}`}
			>
				<div className="flex min-w-0 flex-1 items-center gap-3">
					<div className="flex h-12 w-12 flex-none items-center justify-center rounded-lg bg-raised">
						<CalendarClock
							size={20}
							className={`transition-colors duration-200 ${lit ? 'text-accent' : 'text-ink-3'}`}
							aria-hidden="true"
						/>
					</div>

					<div className="min-w-0 flex-1">
						{programme.title ? (
							<>
								{/* The name in full: two lines hold the longest the server takes. */}
								<p dir="auto" className="cv-bidi line-clamp-2 break-words text-[15px] font-medium leading-5 text-ink" title={programme.title}>
									{programme.title}
								</p>
								<p className="text-[13px] leading-5 tabular-nums text-ink-2">{when}</p>
							</>
						) : (
							<p className="text-[15px] font-medium leading-5 tabular-nums text-ink">{when}</p>
						)}

						{action === 'resume' ? (
							<p className="text-balance text-[13px] leading-5 text-ink-2">{t('programme.pausedHere')}</p>
						) : next ? (
							// On a phone the button to switch on stands in for this line.
							<div className={`flex min-w-0 items-center gap-1.5 text-[13px] leading-5 text-ink-2 ${lit ? 'max-sm:hidden' : ''}`}>
								<span className="flex-none text-ink-3">{t('programme.next')}</span>
								<span className="flex-none tabular-nums">{clock(next.startsAt)}</span>
								{next.title
									? <span dir="auto" className="cv-bidi min-w-0 truncate" title={next.title}>{next.title}</span>
									: <Skeleton className="h-3 w-24 max-w-full" />}
							</div>
						) : entryPlays ? (
							<p className={`text-[13px] leading-5 text-ink-2 ${lit ? 'max-sm:hidden' : ''}`}>{t('programme.thenQueue')}</p>
						) : null}
					</div>

					{onEdit && (
						<button
							type="button"
							onClick={onEdit}
							title={editLabel}
							aria-label={editLabel}
							className="cv-btn cv-btn-quiet cv-hit h-9 flex-none rounded-full px-3 text-[13px] max-sm:w-9 max-sm:px-0"
						>
							<EditIcon size={16} className="text-ink-2" aria-hidden="true" />
							<span className="max-sm:hidden">{editLabel}</span>
						</button>
					)}
				</div>

				{/* The place of the button. Below a tablet's width it reaches to the
				    row's edges, so that it cuts off neither the light under the
				    button nor the outline a keyboard draws around it. */}
				<div
					className={`-mx-[11px] grid transition-[grid-template-rows,opacity] duration-200 ease-cv motion-reduce:transition-none sm:mx-0 sm:flex-none ${action ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
				>
					<div className="min-h-0 overflow-hidden px-[11px] sm:overflow-visible sm:px-0" inert={!action}>
						{held === 'switchOn' && (
							<div className="flex flex-col gap-1.5 pt-3 sm:items-end sm:pl-4 sm:pt-0">
								<button
									type="button"
									onClick={onSwitchOn}
									className="cv-btn cv-btn-accent cv-hit h-11 w-full rounded-full px-5 text-[15px] font-semibold shadow-[0_6px_18px_-6px_rgb(249_115_22/0.7)] sm:h-10 sm:w-auto sm:text-sm"
								>
									<Power size={18} aria-hidden="true" />
									{t('programme.switchOn')}
								</button>
								{/* Who plays, next to the button that starts it. */}
								<p className="text-center text-[13px] leading-5 text-ink-2 sm:text-right">{t('programme.playsOnYouTube')}</p>
							</div>
						)}
						{held === 'resume' && (
							<div className="pt-3 sm:pl-4 sm:pt-0">
								<button
									type="button"
									onClick={onResume}
									className="cv-btn cv-btn-accent cv-hit h-11 w-full rounded-full px-5 text-[15px] font-semibold sm:h-10 sm:w-auto sm:text-sm"
								>
									{t('programme.backToLive')}
								</button>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

ProgrammeStrip.propTypes = {
	programme: PropTypes.object,
	currentTrack: PropTypes.object,
	isOwner: PropTypes.bool,
	needsSwitchOn: PropTypes.bool,
	onSwitchOn: PropTypes.func,
	pausedHere: PropTypes.bool,
	onResume: PropTypes.func,
	onEdit: PropTypes.func,
};
