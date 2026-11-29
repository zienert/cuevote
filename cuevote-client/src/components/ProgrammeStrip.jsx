// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import PropTypes from 'prop-types';
import { Language } from '../contexts/LanguageContext';

// What the room's programme says, under the player: the block that runs and
// the entry after this one, or when the next block begins. On a device that
// shows the player, the button that switches it on (Developer Policies
// III.C.2: the user starts the playback), and next to it who plays: YouTube.
//
// Nothing here may lie over the player (Required Minimum Functionality,
// "Overlays and frames"), so this is a strip of its own below it.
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
	if (!programme) return null;
	const { phase } = programme;
	// A block that is over says nothing to guests; the owner may plan the next.
	if (phase === 'ended' && !isOwner) return null;

	const locale = language === 'sr' ? 'sr-Latn' : language;
	const clock = (ms) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
	const day = (ms) => new Date(ms).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
	const isToday = (ms) => new Date(ms).toDateString() === new Date().toDateString();

	const running = phase === 'running' && currentTrack?.programmeId === programme.id;
	const next = running
		? programme.items.slice(programme.current + 1).find(item => item.length > 0)
		: null;

	return (
		<div className="flex-none border-b border-line bg-card px-3 py-2.5 sm:px-4">
			<div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-4 gap-y-2">
				<div className="min-w-0 flex-1">
					{running ? (
						<>
							<p className="text-[13px] text-ink-2">
								{t('programme.now')} · {t('programme.until', { time: clock(programme.endsAt) })}
							</p>
							<p dir="auto" className="cv-bidi truncate text-sm font-semibold text-ink">{programme.title || t('programme.title')}</p>
							{next && (
								<p dir="auto" className="cv-bidi truncate text-[13px] text-ink-2">
									{t('programme.next')}: {next.title || next.videoId}
								</p>
							)}
						</>
					) : phase === 'upcoming' ? (
						<>
							<p className="text-[13px] text-ink-2">
								{isToday(programme.startsAt) ? t('programme.today') : day(programme.startsAt)} {clock(programme.startsAt)}
							</p>
							<p dir="auto" className="cv-bidi truncate text-sm font-semibold text-ink">{programme.title || t('programme.title')}</p>
						</>
					) : (
						<p className="text-[13px] text-ink-2">{t('programme.ended')}</p>
					)}
				</div>

				{pausedHere && (
					<div className="flex items-center gap-3">
						<span className="text-[13px] text-ink-2">{t('programme.pausedHere')}</span>
						<button onClick={onResume} className="cv-btn cv-btn-quiet cv-hit h-9 rounded-full px-3 text-[13px]">
							{t('programme.backToLive')}
						</button>
					</div>
				)}

				{needsSwitchOn && (
					<div className="flex flex-col items-end gap-1">
						<button onClick={onSwitchOn} className="cv-btn cv-btn-accent cv-hit h-10 rounded-full px-5 font-semibold">
							{t('programme.switchOn')}
						</button>
						<span className="text-[12px] text-ink-3">{t('programme.playsOnYouTube')}</span>
					</div>
				)}

				{onEdit && (
					<button onClick={onEdit} className="cv-btn cv-btn-quiet cv-hit h-9 rounded-full px-3 text-[13px]">
						{t('programme.edit')}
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
	needsSwitchOn: PropTypes.bool,
	onSwitchOn: PropTypes.func,
	pausedHere: PropTypes.bool,
	onResume: PropTypes.func,
	onEdit: PropTypes.func,
};
