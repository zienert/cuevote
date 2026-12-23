// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The programme as a part of the room's list. The list is in playing order:
// a block is a group of it (its name, when it runs, then its entries), and the
// queue follows the block. A row's right end says what fixes its place: the
// votes for a title of the queue, the start time for an entry of a block.
//
// Where the list is matters (Queue, PlaylistView):
//   - A phone's list and the playlist view have the block as a group.
//   - A computer's list names the block in one line, as small as the heading
//     of the queue under it; the entries are in the playlist view there. In a
//     column beside the video the same words take two short lines.
//
// Nothing here switches a device on: that is the Play button of the player
// bar (Developer Policies III.C.2: the user starts the playback).
import React from 'react';
import PropTypes from 'prop-types';
import { CalendarPlus, Headphones, Pencil } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { Consent } from '../contexts/ConsentContext';
import { CoverImage } from './CoverImage';
import { Skeleton } from './Skeleton';
import { isUnplanned } from '../utils/programme';
import { isSameDay, programmeClock, programmeDay, programmeMoment } from './programmeFormat';

const buildThumbnailUrl = (videoId) => `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

// The heading of a group of the list, as the queue and the playlist view
// write it: a label and, when there is one, how many rows follow.
export function ListHeading({ label, count = 0, accent = false }) {
	return (
		<div className="flex items-baseline gap-2 px-3 pb-1">
			<span className={`text-[13px] font-medium ${accent ? 'text-accent' : 'text-ink-2'}`}>{label}</span>
			{count > 0 && <span className="text-[13px] tabular-nums text-ink-3">{count}</span>}
		</div>
	);
}

ListHeading.propTypes = {
	label: PropTypes.string.isRequired,
	count: PropTypes.number,
	accent: PropTypes.bool,
};

// The block's name. The one of a list the host changed since the block was
// over is the next block's: nothing by that name is over.
const blockTitle = (programme) => (isUnplanned(programme) ? '' : programme.title);

// A block's name and when it runs: the heading of its group. The owner reaches
// the editor here.
function BlockHead({ programme, onEdit }) {
	const { t, language } = Language.useLanguage();
	const clock = (ms) => programmeClock(ms, language);
	const { phase } = programme;
	const title = blockTitle(programme);
	const running = phase === 'running';

	let when;
	if (running) {
		// Until YouTube has answered, nothing says when the block ends.
		when = programme.endsAt > programme.startsAt
			? t('programme.nowUntil', { time: programmeMoment(programme.endsAt, language) })
			: t('programme.now');
	} else if (phase === 'upcoming') {
		when = isSameDay(programme.startsAt)
			? t('programme.upcomingToday', { time: clock(programme.startsAt) })
			: t('programme.upcomingOn', { date: programmeDay(programme.startsAt, language), time: clock(programme.startsAt) });
	} else {
		when = t(isUnplanned(programme) ? 'programme.endedTitle' : 'programme.ended');
	}
	// What runs now carries the accent, as "Now playing" does in the playlist.
	const whenColour = running ? 'font-medium text-accent' : 'text-ink-2';

	const editLabel = phase === 'ended' ? t('programme.planNext') : t('programme.edit');
	const EditIcon = phase === 'ended' ? CalendarPlus : Pencil;

	return (
		<div className="flex items-center gap-3 px-3 pb-1">
			<div className="min-w-0 flex-1">
				{title ? (
					<>
						{/* The name in full: the longest the server takes is two lines on
						    a phone and three on the narrowest one. */}
						<h3 dir="auto" className="cv-bidi line-clamp-3 break-words text-[15px] font-medium leading-5 text-ink" title={title}>
							{title}
						</h3>
						<p className={`text-[13px] leading-5 tabular-nums ${whenColour}`}>{when}</p>
					</>
				) : (
					<h3 className={`text-[15px] leading-5 tabular-nums ${running ? whenColour : 'font-medium text-ink'}`}>{when}</h3>
				)}
			</div>
			{onEdit && (
				<button
					type="button"
					onClick={onEdit}
					title={editLabel}
					aria-label={editLabel}
					// Its word ends where the times and the thumbs below it end.
					className="cv-btn cv-btn-ghost cv-hit h-9 flex-none px-3 text-[13px] max-sm:w-9 max-sm:px-0 sm:-mr-1"
				>
					<EditIcon size={16} aria-hidden="true" />
					<span className="max-sm:hidden">{editLabel}</span>
				</button>
			)}
		</div>
	);
}

BlockHead.propTypes = {
	programme: PropTypes.object.isRequired,
	onEdit: PropTypes.func,
};

// A computer's room list: the block in one line, as small as the heading of
// the queue under it. It says the block's name, until when it runs and which
// entry comes next. The owner reaches the editor at the line's end, where the
// head of the group has it on a phone. `stacked`: the list is a narrow column,
// and the same words take two lines: the block, and under it what comes next.
export function BlockLine({ programme, block, onEdit, stacked = false }) {
	const { t, language } = Language.useLanguage();
	const clock = (ms) => programmeClock(ms, language);
	const { phase } = programme;
	const title = blockTitle(programme);
	const running = phase === 'running';

	// After a name the time goes on in the name's sentence ("90s block until
	// 20:31"). Without a name the block's own sentence stands, as in its head.
	let when;
	let joins = false;
	if (running && programme.endsAt > programme.startsAt) {
		const time = programmeMoment(programme.endsAt, language);
		when = title ? t('programme.until', { time }) : t('programme.nowUntil', { time });
		joins = true;
	} else if (running) {
		// Until YouTube has answered, nothing says when the block ends.
		when = t('programme.now');
	} else if (phase === 'upcoming') {
		const time = clock(programme.startsAt);
		when = isSameDay(programme.startsAt)
			? t(title ? 'programme.todayAt' : 'programme.upcomingToday', { time })
			: t(title ? 'programme.onDayAt' : 'programme.upcomingOn', { date: programmeDay(programme.startsAt, language), time });
		joins = true;
	} else {
		when = t(isUnplanned(programme) ? 'programme.endedTitle' : 'programme.ended');
	}
	// What runs now carries the accent, as in the block's head.
	const whenColour = running ? 'font-medium text-accent' : title ? 'text-ink-2' : 'font-medium text-ink';

	// The entry after the one that plays.
	const next = block.shown[0] || null;
	const dot = <span aria-hidden="true" className="text-ink-3">·</span>;

	// The line's columns. The times and the words between them take what they
	// need. The name and the next title share what is left, each up to its own
	// width: a short one stays whole, two long ones get a half each.
	const fixed = 'max-content';
	const shared = 'minmax(0, max-content)';
	const line = 'grid min-w-0 items-center justify-start gap-x-1';

	const name = title && (
		<span dir="auto" className="cv-bidi min-w-0 truncate font-medium text-ink" title={title}>{title}</span>
	);
	// In the narrow column a sentence that stands by itself takes a second line
	// where it is long: next to it the button keeps its words.
	const whenWords = <span className={`${stacked && !joins ? '' : 'whitespace-nowrap '}tabular-nums ${whenColour}`}>{when}</span>;
	const nextWords = next && (
		<>
			<span className="whitespace-nowrap text-ink-2">{t('playlist.upNext')}</span>
			<time dateTime={new Date(next.startsAt).toISOString()} className="whitespace-nowrap tabular-nums text-ink-2">{clock(next.startsAt)}</time>
			{next.title
				? <span dir="auto" className="cv-bidi min-w-0 truncate text-ink-2" title={next.title}>{next.title}</span>
				: <Skeleton className="h-3 w-24" />}
		</>
	);

	const button = onEdit && (phase === 'ended' ? (
		// The line of a block that is over is there for this one step, so
		// it carries its words. They end where the thumbs below end.
		<button type="button" onClick={onEdit} className="cv-btn cv-btn-ghost cv-hit -my-1.5 -mr-0.5 h-8 flex-none px-2.5 text-[13px]">
			<CalendarPlus size={16} aria-hidden="true" />
			{t('programme.planNext')}
		</button>
	) : (
		// The pencil ends where the thumbs of the rows below end.
		<button
			type="button"
			onClick={onEdit}
			title={t('programme.edit')}
			aria-label={t('programme.edit')}
			className="cv-btn cv-btn-ghost cv-hit -my-1.5 h-8 w-8 flex-none px-0"
		>
			<Pencil size={16} aria-hidden="true" />
		</button>
	));

	if (stacked) {
		// A sentence that does not go on in the name's line stands under it.
		const under = title && !joins;
		return (
			<div className="flex items-start gap-3 px-3">
				<div className="min-w-0 flex-1 text-[13px] leading-5">
					<p className={line} style={{ gridTemplateColumns: title && !under ? `${shared} ${fixed}` : shared }}>
						{name}
						{!under && whenWords}
					</p>
					{under && <p>{whenWords}</p>}
					{next && (
						<p className={line} style={{ gridTemplateColumns: `${fixed} ${fixed} ${shared}` }}>{nextWords}</p>
					)}
				</div>
				{button}
			</div>
		);
	}

	const columns = [
		...(title ? [shared] : []),
		...(title && !joins ? [fixed] : []),
		fixed,
		...(next ? [fixed, fixed, fixed, shared] : []),
	];
	return (
		<div className="flex min-h-5 items-center gap-3 px-3">
			<p className={`${line} flex-1 text-[13px] leading-5`} style={{ gridTemplateColumns: columns.join(' ') }}>
				{name}
				{title && !joins && dot}
				{whenWords}
				{next && dot}
				{nextWords}
			</p>
			{button}
		</div>
	);
}

BlockLine.propTypes = {
	programme: PropTypes.object.isRequired,
	block: PropTypes.object.isRequired,
	onEdit: PropTypes.func,
	stacked: PropTypes.bool,
};

// One entry of a block: a row of the list as a title of the queue is one (the
// same surface, the same cover, the same two sizes of text). Where the queue's
// row has the votes, this one has the time the entry begins. Nothing in it can
// be pressed: a block's order is fixed, and Play is in the player bar.
function EntryRow({ item, isActive = false, id }) {
	const { t, language } = Language.useLanguage();
	const { hasConsent } = Consent.useConsent();
	return (
		<li
			id={id}
			aria-current={isActive ? 'true' : undefined}
			className={`flex items-center gap-3 rounded-xl bg-card px-3 py-2 ${isActive
				// What plays now: the green outline of the list's current title.
				? 'ring-1 ring-inset ring-green-500 shadow-[0_0_14px_rgb(34_197_94/0.3)]'
				: ''}`}
		>
			{!item.title ? (
				<div className="skeleton h-12 w-12 flex-none rounded-lg bg-raised" aria-hidden="true" />
			) : hasConsent ? (
				<CoverImage
					src={item.thumbnail ?? buildThumbnailUrl(item.videoId)}
					fallbackSrc={buildThumbnailUrl(item.videoId)}
					alt=""
					className="h-12 w-12 flex-none rounded-lg"
					loading="lazy"
				/>
			) : (
				<div className="flex h-12 w-12 flex-none items-center justify-center rounded-lg bg-raised">
					<Headphones size={20} className="text-ink-3" aria-hidden="true" />
				</div>
			)}
			<div className="min-w-0 flex-1">
				{item.title
					? <p dir="auto" className="cv-bidi truncate text-[15px] font-medium leading-5 text-ink" title={item.title}>{item.title}</p>
					: <Skeleton className="h-4 w-40 max-w-full" />}
				{item.artist
					? <p dir="auto" className="cv-bidi mt-0.5 truncate text-[13px] leading-5 text-ink-2">{item.artist}</p>
					: item.title ? null : <Skeleton className="mt-1.5 h-3.5 w-24 max-w-full" />}
			</div>
			{/* Ends where the thumb of a queue row ends: the times and the votes
			    are one column. `relative` keeps the word for screen readers in
			    the list's own box: without it, a row far down a long list makes
			    the page higher than the screen. */}
			<p className="relative flex-none whitespace-nowrap pr-3 text-sm font-medium tabular-nums text-ink-2 sm:pr-2">
				<span className="sr-only">{t('programme.start')} </span>
				<time dateTime={new Date(item.startsAt).toISOString()}>{programmeClock(item.startsAt, language)}</time>
			</p>
		</li>
	);
}

EntryRow.propTypes = {
	item: PropTypes.object.isRequired,
	isActive: PropTypes.bool,
	id: PropTypes.string,
};

// The group of a block: its head, the entries that come, and how many more
// there are. `withCurrent`: the entry that plays is a row too (the playlist
// view), with `currentId` as its id; in the room it is in the player bar, as
// every current title is.
export function BlockGroup({ programme, block, onEdit, withCurrent = false, currentId }) {
	const { t } = Language.useLanguage();
	const rows = withCurrent && block.current ? [block.current, ...block.shown] : block.shown;
	return (
		<section className="space-y-1" aria-label={blockTitle(programme) || undefined}>
			<BlockHead programme={programme} onEdit={onEdit} />
			{rows.length > 0 && (
				<ol className="space-y-1">
					{rows.map(item => {
						const isActive = item === block.current;
						return (
							<EntryRow
								key={`${item.videoId}-${item.startsAt}`}
								item={item}
								isActive={isActive}
								id={isActive ? currentId : undefined}
							/>
						);
					})}
				</ol>
			)}
			{block.more > 0 && (
				<p className="px-3 pt-1 text-[13px] leading-5 tabular-nums text-ink-2">{t('programme.moreVideos', { count: block.more })}</p>
			)}
		</section>
	);
}

BlockGroup.propTypes = {
	programme: PropTypes.object.isRequired,
	block: PropTypes.object.isRequired,
	onEdit: PropTypes.func,
	withCurrent: PropTypes.bool,
	currentId: PropTypes.string,
};
