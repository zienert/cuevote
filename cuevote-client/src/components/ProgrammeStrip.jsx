// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import PropTypes from 'prop-types';
import { CalendarClock, CalendarPlus, Pencil } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { Skeleton } from './Skeleton';
import { isSameDay, programmeClock, programmeDay } from './programmeFormat';

// The room's programme as the first row of the room's list: the block that
// runs and the entry after this one, or when the next block begins. It is
// drawn as a row of that list (the same surface, the same picture column, the
// same two sizes of text). The room shows it only where its list is: above
// the open queue and over the playlist. The video view stays the video and
// the player bar.
//
// Nothing here switches a device on: that is the Play button of the player
// bar (Developer Policies III.C.2: the user starts the playback).
export function ProgrammeStrip({ programme, currentTrack, isOwner = false, onEdit }) {
	const { t, language } = Language.useLanguage();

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

	const editLabel = phase === 'ended' ? t('programme.planNext') : t('programme.edit');
	const EditIcon = phase === 'ended' ? CalendarPlus : Pencil;

	return (
		// The column of the room's list (Queue, PlaylistView): as wide, with the
		// same room at its sides. It begins where the list begins, and the list's
		// groups follow at the distance they keep among themselves.
		<div className="mx-auto w-full max-w-3xl flex-none px-3 pb-2 pt-4 sm:px-4">
			<div className="flex items-center gap-3 rounded-xl bg-card px-3 py-2">
				<div className="flex h-12 w-12 flex-none items-center justify-center rounded-lg bg-raised">
					<CalendarClock size={20} className="text-ink-3" aria-hidden="true" />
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

					{next ? (
						<div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 text-ink-2">
							<span className="flex-none text-ink-3">{t('programme.next')}</span>
							<span className="flex-none tabular-nums">{clock(next.startsAt)}</span>
							{next.title
								? <span dir="auto" className="cv-bidi min-w-0 truncate" title={next.title}>{next.title}</span>
								: <Skeleton className="h-3 w-24 max-w-full" />}
						</div>
					) : entryPlays ? (
						<p className="text-[13px] leading-5 text-ink-2">{t('programme.thenQueue')}</p>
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
		</div>
	);
}

ProgrammeStrip.propTypes = {
	programme: PropTypes.object,
	currentTrack: PropTypes.object,
	isOwner: PropTypes.bool,
	onEdit: PropTypes.func,
};
