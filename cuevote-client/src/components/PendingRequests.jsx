// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

import React from 'react';
import { Check, X, Clock, ChevronLeft, Ban, Headphones } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { useSafety } from '../hooks/useSafety';
import { YouTubeLogo } from './YouTubeLogo';
import { OwnDataNote } from './OwnDataNote';
import { isAppleKey } from '../utils/trackKeys';
import { RequestAction as Action, RequestRow as Row, RequestSummary as Request } from './RequestParts';

// Reporting a request, blocking whoever made it or removing them from the
// channel. Not for the host's own.
const moreFor = (safety, track) => (safety && !track.mine ? () => safety.openEntry(track) : undefined);

// Who suggested a title stands next to titles and pictures from YouTube: each
// list of requests says that this is CueVote's (OwnDataNote). Not in an Apple
// Music channel, whose requests come from Apple Music.
const fromYouTube = (requests) => !requests.some((track) => isAppleKey(track.videoId));

// Single export with inline components so bundler cannot reorder and cause TDZ.
export const PendingRequestsExports = {
	// cardRef and videoTop: the video above keeps clear of this card (RoomBody.jsx)
	// and is never lower than 200 px. videoTop: where the video begins, in pixels.
	// bottom: how far above the bottom edge the card stands, in pixels: clear of
	// the playback controls, however high they are. column: how wide the list's
	// column beside the video is, if there is one; the card stands in it then.
	// logo: the title row carries YouTube's logo, for a phone's header that has
	// no room for it while the card is there. Next to the logo a phone's card
	// has room for the sign and the number only: the words stay for a screen
	// reader, and show from 28rem.
	PendingRequests({ requests, onApprove, onReject, onBan, onPreview, onClose, cardRef, bottom, videoTop = null, column = null, logo = false }) {
		const { t } = Language.useLanguage();
		const safety = useSafety();
		if (!requests || requests.length === 0) return null;
		return (
		<div
			ref={cardRef}
			data-requests=""
			className="fixed left-3 right-3 z-30 flex flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-2xl shadow-black/60 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:left-auto sm:right-6 sm:w-[450px]"
			// Clear of the room's bar at the bottom of a phone.
			style={{
				bottom: `${bottom}px`,
				marginBottom: 'var(--bottom-bar-h, 0px)',
				maxHeight: videoTop === null ? undefined : `calc(100dvh - ${bottom}px - 0.5rem - var(--bottom-bar-h, 0px) - ${videoTop + 200}px)`,
				...(column && { right: '0.75rem', width: `calc(${column}px - 1.5rem)` }),
			}}
		>
			<div className={`flex flex-none items-center justify-between gap-2 border-b border-line pl-3 pr-1.5 [container-type:inline-size] ${logo ? "" : "py-1.5"}`}>
				<h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ink">
					<Clock size={16} className="flex-none text-accent" aria-hidden="true" />
					<span className={`truncate ${logo ? "[@container(max-width:27.99rem)]:sr-only" : ""}`}>{t('pending.pendingReview')}</span>
					<span className={`flex-none tabular-nums ${logo ? "[@container(min-width:28rem)]:font-normal [@container(min-width:28rem)]:text-ink-3" : "font-normal text-ink-3"}`}>{requests.length}</span>
				</h3>
				{/* The logo's free room is the row's: nothing in it comes closer. */}
				{logo && <YouTubeLogo className="-me-2 ms-auto" />}
				<button
					onClick={onClose}
					title={t('header.close')}
					aria-label={t('header.close')}
					className="cv-hit flex h-8 w-8 flex-none items-center justify-center rounded-lg text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
				>
					<X size={16} aria-hidden="true" />
				</button>
			</div>

			{/* The card is as low as the player lets it be, and shows only where
			    one request is whole (RoomBody.jsx). So the sentence about whose
			    the names are stands under the requests, inside what scrolls: it
			    never takes the room of a request. */}
			<div className="custom-scrollbar max-h-[clamp(6.25rem,24vh,15rem)] min-h-0 overflow-y-auto overscroll-contain">
				{requests.map((track) => (
					<Row key={track.id} className="flex items-center gap-3 border-b border-line px-3 py-2 last-of-type:border-b-0">
						<Request track={track} t={t} coverClass="h-10 w-10" stillClass="w-12" onOpen={moreFor(safety, track)} />
						<div className="flex flex-none items-center gap-1">
							{onPreview && <Action icon={Headphones} label={t('pending.preview')} onClick={() => onPreview(track)} />}
							<Action icon={Ban} label={t('pending.ban')} tone="danger" onClick={() => onBan(track.id)} />
							<Action icon={X} label={t('pending.decline')} tone="danger" onClick={() => onReject(track.id)} />
							<Action icon={Check} label={t('pending.accept')} tone="accept" onClick={() => onApprove(track.id)} />
						</div>
					</Row>
				))}
				{fromYouTube(requests) && <OwnDataNote className="border-t border-line px-3 py-2" />}
			</div>
		</div>
		);
	},
	// showYouTubeAttribution: off in Apple Music channels, which play nothing from YouTube.
	PendingRequestsPage({ requests, onApprove, onReject, onBan, onManageBanned, onPreview, onClose, showYouTubeAttribution = true }) {
		const { t } = Language.useLanguage();
		const safety = useSafety();
		return (
		<div data-requests="" className="fixed inset-0 z-[60] flex flex-col bg-page text-ink animate-in fade-in duration-200">
			{/* With large text the button takes a row of its own. YouTube's logo
			    ends the bar; on a phone it takes the next row. */}
			<div className="flex flex-wrap items-center justify-end gap-3 border-b border-line px-3 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] sm:px-6">
				<div className="flex min-w-0 grow items-center gap-3 [flex-basis:min-content]">
					<button
						onClick={onClose}
						className="cv-hit -ml-1 flex h-10 flex-none items-center gap-1 rounded-lg pl-1 pr-3 text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
					>
						<ChevronLeft size={18} aria-hidden="true" />
						{t('header.back')}
					</button>
					<div className="h-5 w-px flex-none bg-line" aria-hidden="true" />
					<h1 className="min-w-0 break-words text-base font-semibold text-ink">
						{t('pending.title')}{'\u00a0'}
						<span className="ms-1 whitespace-nowrap font-normal tabular-nums text-ink-3">{requests.length}</span>
					</h1>
				</div>
				<button
					onClick={onManageBanned}
					title={t('pending.bannedVideos')}
					aria-label={t('pending.bannedVideos')}
					className="cv-btn cv-btn-quiet cv-hit h-10 flex-none px-3"
				>
					<Ban size={16} className="text-ink-2" aria-hidden="true" />
					<span className="max-sm:hidden">{t('pending.bannedVideos')}</span>
				</button>
				{showYouTubeAttribution && <YouTubeLogo className="-my-1" />}
			</div>

			<div className="custom-scrollbar flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
				{(!requests || requests.length === 0) ? (
					<div className="mt-16 text-center">
						<p className="text-base font-medium text-ink">{t('pending.empty')}</p>
						<p className="mt-1.5 text-sm text-ink-2">{t('pending.emptySubtitle')}</p>
					</div>
				) : (
					<div className="mx-auto w-full max-w-3xl space-y-1">
						{showYouTubeAttribution && fromYouTube(requests) && <OwnDataNote className="px-3 pb-2" />}
						{requests.map((track) => (
							<Row key={track.id} className="rounded-xl bg-card px-3 py-2.5">
								<div className="flex items-center gap-3">
									<Request track={track} t={t} coverClass="h-12 w-12" stillClass="w-16 sm:w-20" onOpen={moreFor(safety, track)} />
									{/* From a tablet up the actions sit in the row. */}
									<div className="flex flex-none items-center gap-1.5 max-sm:hidden">
										{onPreview && <Action icon={Headphones} label={t('pending.preview')} onClick={() => onPreview(track)} />}
										<Action icon={Ban} label={t('pending.ban')} tone="danger" onClick={() => onBan(track.id)} />
										<Action icon={X} label={t('pending.decline')} tone="danger" withLabel onClick={() => onReject(track.id)} />
										<Action icon={Check} label={t('pending.accept')} tone="accept" withLabel onClick={() => onApprove(track.id)} />
									</div>
								</div>
								{/* On a phone they get a line of their own: nothing is cut off,
								    and accepting carries its word. */}
								<div className="mt-2.5 flex items-center justify-between gap-2 sm:hidden">
									<div className="flex items-center gap-1.5">
										{onPreview && <Action icon={Headphones} label={t('pending.preview')} onClick={() => onPreview(track)} />}
										<Action icon={Ban} label={t('pending.ban')} tone="danger" onClick={() => onBan(track.id)} />
										<Action icon={X} label={t('pending.decline')} tone="danger" onClick={() => onReject(track.id)} />
									</div>
									<Action icon={Check} label={t('pending.accept')} tone="accept" withLabel onClick={() => onApprove(track.id)} />
								</div>
							</Row>
						))}
					</div>
				)}
			</div>
		</div>
		);
	},
};
