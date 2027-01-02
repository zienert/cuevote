// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import { Plus, Headphones, Check } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { VideoStill } from './VideoStill';
import { RequestAction as Action } from './RequestParts';

// Videos related to a title: a strip of stills with their titles. A still
// from YouTube stays as it is (VideoStill.jsx): nothing lies on it, and a
// video that is added keeps its picture in full color. So what can be done
// with a video stands under its words: listen in, and add it. A press on the
// still listens in too, where that is allowed; elsewhere it does nothing.
// Without `onAdd` this viewer cannot add titles now (the queue window of a
// programme): the videos show without the plus.
export function Suggestions({ suggestions, onAdd, onPreview, queueVideoIds }) {
	const { t } = Language.useLanguage();

	// Local state to track added videos to prevent duplicates/spam
	const [addedIds, setAddedIds] = React.useState(new Set());

	if (!suggestions || suggestions.length === 0) return null;

	const handleAdd = (e, videoId) => {
		e.stopPropagation();
		if (!onAdd || addedIds.has(videoId)) return;

		const success = onAdd(videoId);
		// If handler returns explicit false, do not mark as added
		if (success !== false) {
			setAddedIds(prev => new Set(prev).add(videoId));
		}
	};

	return (
		<ul className="custom-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth px-1 pb-3">
			{suggestions.map((video) => {
				const isAdded = queueVideoIds?.has(video.videoId);
				const still = <VideoStill src={video.thumbnail || undefined} className="w-full" />;
				return (
					// The row's click opens and closes the row: not from in here.
					// 152 px wide: on a phone of 390 px the third still shows its
					// edge, which says that the strip goes on.
					<li key={video.videoId} className="flex w-[9.5rem] flex-none snap-start flex-col" onClick={(e) => e.stopPropagation()}>
						{onPreview ? (
							// The button under the words does the same and says so:
							// this one is for the pointer and the finger alone.
							<button
								type="button"
								tabIndex={-1}
								aria-hidden="true"
								onClick={() => onPreview(video)}
								className="block w-full cursor-pointer"
							>
								{still}
							</button>
						) : still}
						<h4 dir="auto" title={video.title} className="cv-bidi mt-2 line-clamp-2 break-words text-[13px] font-medium leading-[18px] text-ink">
							{video.title}
						</h4>
						<p dir="auto" className="cv-bidi mb-2 mt-0.5 truncate text-xs leading-4 text-ink-2">
							{video.artist}
						</p>
						{/* At the card's foot: the buttons of a strip stand in one
						    line, whether a title has one line or two. */}
						{isAdded ? (
							<p className="mt-auto flex h-9 items-center gap-1.5 text-[13px] font-medium text-ink-2 animate-in fade-in duration-200 motion-reduce:animate-none">
								<Check size={16} className="flex-none text-accent" aria-hidden="true" />
								<span className="min-w-0 truncate">{t('suggest.added')}</span>
							</p>
						) : (onPreview || onAdd) && (
							<div className="mt-auto flex h-9 items-center gap-2">
								{onPreview && <Action icon={Headphones} label={t('track.preview')} onClick={() => onPreview(video)} />}
								{onAdd && <Action icon={Plus} label={t('track.add')} tone="accept" onClick={(e) => handleAdd(e, video.videoId)} />}
							</div>
						)}
					</li>
				);
			})}
		</ul>
	);
}
