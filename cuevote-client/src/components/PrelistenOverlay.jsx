// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useEffect, useRef } from 'react';
import { AlertTriangle, Maximize2 } from 'lucide-react';
import { Player } from './Player';
import PlayerErrorBoundary from './PlayerErrorBoundary';
import { Spinner } from './Spinner';

// `above` and `below`: how high the header and the preview's bar are. Both lie
// over this window, and nothing may lie over YouTube's player.
export function PrelistenOverlay({ hasConsent, playbackError, playerContainerRef, playerNumber, t, isCinemaMode, above = 0, below = 0 }) {
	const containerRef = useRef(null);
	const [isTooSmall, setIsTooSmall] = useState(false);
	const [CookieBlockedPlaceholderComponent, setCookieBlockedPlaceholder] = useState(null);
	useEffect(() => {
		import('./CookieBlockedPlaceholder').then((m) => setCookieBlockedPlaceholder(() => m.CookieBlockedPlaceholder));
	}, []);
	useEffect(() => {
		if (!containerRef.current) return;

		const resizeObserver = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const { width, height } = entry.contentRect;
				// Check if smaller than 200x200
				const tooSmall = width < 200 || height < 200;
				setIsTooSmall(tooSmall);
			}
		});

		resizeObserver.observe(containerRef.current);

		return () => {
			resizeObserver.disconnect();
		};
	}, []);

	// Optimize padding for Mobile Landscape (CinemaMode) where Header is hidden
	const paddingTop = isCinemaMode ? 'pt-4' : 'pt-20';
	// Back to Radio bar is smaller in landscape/mobile usually, but let's be safe. 
	// pb-24 (96px) is safe for standard, pb-20 (80px) for tight landscape.
	const paddingBottom = isCinemaMode ? 'pb-20' : 'pb-24';
	// That is the room for a header and a bar of their usual height. An open
	// suggest field with its answer, or large text, makes them higher: then the
	// player ends half a rem before them, or where they begin, in a window too
	// low for more than its 200 px.
	const roomFor = (edge, usual) => `calc(${edge}px + clamp(0px, (100dvh - ${above + below + 200}px) / 2, max(0.5rem, ${usual} - ${edge}px)))`;

	return (
		<div
			className={`fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-start justify-center ${paddingTop} ${paddingBottom} px-4 animate-fadeIn`}
			style={{ paddingTop: roomFor(above, isCinemaMode ? '1rem' : '5rem'), paddingBottom: roomFor(below, isCinemaMode ? '5rem' : '6rem') }}
		>
			<div
				ref={containerRef}
				// Square corners: round ones would cut off the player's own. In the
				// middle, and right under the header where not even 200 px fit.
				className="relative my-auto aspect-video max-h-full min-h-[200px] w-full max-w-5xl bg-black shadow-2xl ring-1 ring-line"
			>
				{isTooSmall ? (
					<div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black p-4 text-center animate-fadeIn">
						<Maximize2 size={20} className="mb-3 text-accent" aria-hidden="true" />
						<h2 className="mb-1 text-sm font-semibold text-ink">{t('app.windowTooSmall')}</h2>
						<p className="text-xs text-ink-2">{t('app.windowTooSmallMessage')}</p>
					</div>
				) : (
					<PlayerErrorBoundary>
						{hasConsent ? (
							playbackError ? (
								<div className="flex h-full w-full flex-col items-center justify-center space-y-3 bg-card p-6 text-center">
									<AlertTriangle size={24} className="text-ink-2" aria-hidden="true" />
									<div>
										<p className="mb-1 font-medium text-ink">
											{playbackError === 100 ? t('player.errorNotFound') : (playbackError === 101 || playbackError === 150 ? t('player.errorRestricted') : t('player.errorGeneric'))}
										</p>
									</div>
								</div>
							) : (
								<Player
									key={playerNumber}
									playerContainerRef={playerContainerRef}
								/>
							)
						) : (CookieBlockedPlaceholderComponent ? <CookieBlockedPlaceholderComponent /> : <div className="absolute inset-0 flex items-center justify-center bg-black"><Spinner /></div>)}
					</PlayerErrorBoundary>
				)}
			</div>
		</div>
	);
}
