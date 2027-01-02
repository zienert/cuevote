// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// The parts a request for the host is made of (PendingRequests.jsx): what was
// suggested and by whom, and the buttons that decide about it.
import React, { useRef } from 'react';
import PropTypes from 'prop-types';
import { Ellipsis, UserRound } from 'lucide-react';
import { suggesterLabel } from "../utils/participation";
import { isAppleKey } from "../utils/trackKeys";
import { useFocusHandOn } from "../hooks/useFocusHandOn";
import { CoverImage } from "./CoverImage";
import { VideoStill } from "./VideoStill";

// One thing the host can do with a request: a round button with a line icon.
// Accepting is the one that stands out, in orange; the others stay quiet and
// turn red only under the pointer. A fingertip gets 44 px through cv-hit.
const ACTION_TONES = {
	accept: 'border-accent/50 bg-accent/10 text-accent hover:bg-accent/20',
	quiet: 'border-line text-ink-2 hover:bg-raised hover:text-ink',
	danger: 'border-line text-ink-2 hover:border-red-500/50 hover:bg-red-500/10 hover:text-red-400',
};

export function RequestAction({ icon, label, tone = 'quiet', onClick, withLabel = false }) {
	const Icon = icon;
	return (
		<button
			type="button"
			onClick={onClick}
			title={label}
			aria-label={label}
			className={`cv-hit flex h-9 flex-none items-center justify-center gap-1.5 rounded-full border text-[13px] font-medium transition-[background-color,border-color,color,transform] duration-150 ease-cv active:scale-95 ${withLabel ? 'px-3.5' : 'w-9'} ${ACTION_TONES[tone]}`}
		>
			<Icon size={16} aria-hidden="true" />
			{withLabel && <span>{label}</span>}
		</button>
	);
}

RequestAction.propTypes = {
	icon: PropTypes.elementType.isRequired,
	label: PropTypes.string.isRequired,
	tone: PropTypes.oneOf(['accept', 'quiet', 'danger']),
	onClick: PropTypes.func,
	withLabel: PropTypes.bool,
};

// One request in its list. Accepting, declining or blocking takes it away, and
// the focus with it: that goes on to the next one, else to the list's own
// button, else to the field for suggestions or the channel's settings.
export function RequestRow({ className, children }) {
	const ref = useRef(null);
	useFocusHandOn(ref, '[data-request] button', ['[data-requests] button', '[data-suggest-input]', '[data-room-settings]']);
	return <div ref={ref} data-request="" className={className}>{children}</div>;
}

RequestRow.propTypes = {
	className: PropTypes.string,
	children: PropTypes.node,
};

// The cover, the title over the artist, and who suggested it: a request reads
// like a row of the playlist. One for another version than the music video
// says so: the host decides about what will play, a still cover as a rule. As
// in the playlist, the row opens what else can be done about the song and the
// person (onOpen); the three dots say so. `stillClass`: how wide the still of
// a video from YouTube is (VideoStill.jsx); `coverClass`: the size of a cover
// from Apple Music, which may appear with playback or playlists, and
// reviewing what enters the queue is managing the playlist.
export function RequestSummary({ track, t, coverClass, stillClass, onOpen }) {
	const suggester = suggesterLabel(track, t) || t('pending.unknown');
	const summary = (
		<>
			{!isAppleKey(track.videoId) ? (
				<VideoStill src={track.thumbnail || undefined} className={stillClass} />
			) : track.thumbnail ? (
				<CoverImage
					src={track.thumbnail}
					alt={track.title}
					className={`${coverClass} flex-shrink-0 rounded-lg`}
				/>
			) : (
				<span className={`${coverClass} block flex-shrink-0 rounded-lg bg-raised`} aria-hidden="true" />
			)}
			<span className="block min-w-0 flex-1">
				<span dir="auto" className="cv-bidi line-clamp-2 break-words text-[15px] font-medium leading-5 text-ink" title={track.title}>{track.title}</span>
				<span dir="auto" className="cv-bidi block truncate text-[13px] leading-5 text-ink-2">{track.artist}</span>
				<span className="flex min-w-0 items-center gap-1 text-xs leading-5 text-ink-3">
					<UserRound size={12} className="flex-none" aria-hidden="true" />
					<span dir="auto" className="cv-bidi truncate">{suggester}</span>
					{onOpen && (
						<>
							<Ellipsis size={16} className="ms-1 flex-none text-ink-2 transition-colors duration-150 group-hover:text-ink" aria-hidden="true" />
							<span className="sr-only">{t('safety.more')}</span>
						</>
					)}
				</span>
				{track.versionOf && <span className="block break-words text-xs leading-4 text-ink-3">{t('track.otherVersion')}</span>}
			</span>
		</>
	);
	const row = 'flex min-w-0 flex-1 items-center gap-3';
	if (!onOpen) return <div className={row}>{summary}</div>;
	return (
		<button type="button" onClick={onOpen} aria-haspopup="dialog" className={`group -my-2 rounded-lg py-2 text-left focus-visible:-outline-offset-2 ${row}`}>
			{summary}
		</button>
	);
}

RequestSummary.propTypes = {
	track: PropTypes.object.isRequired,
	t: PropTypes.func.isRequired,
	coverClass: PropTypes.string.isRequired,
	stillClass: PropTypes.string.isRequired,
	onOpen: PropTypes.func,
};
