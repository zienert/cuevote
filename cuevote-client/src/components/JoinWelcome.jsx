// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Music, PlayCircle } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { AgreeLine, LIGHT_RING, TermsChanged, YouTubeBox } from './ConsentParts';
import { Spinner } from './Spinner';
import { useTooSoon } from '../hooks/useTooSoon';
import { mayTakeFocus, stepFocus } from '../utils/arrowFocus';
import { deviceDetection } from '../utils/deviceDetection';

// The first screen of a channel for someone who has not agreed yet: the button
// to agree and join and, where YouTube plays, the box that lets it load. The
// box is optional on every device: taking part does not depend on the consent
// (GDPR Art. 7(4)). `provider` is "youtube", "apple", or null while the channel
// is checked. `onJoin` hears whether the box is ticked.
export function JoinWelcome({ provider, onJoin }) {
	const { t } = Language.useLanguage();
	const [welcomeBefore, welcomeAfter = ''] = t('join.welcome').split('{brand}');
	const [allowed, setAllowed] = useState(false);
	const screen = useRef(null);
	const button = useRef(null);
	const isTooSoon = useTooSoon();
	const isApple = provider === 'apple';

	// The arrow keys walk through the screen, from the box, and the button is
	// one step below it. On a TV, which has no other way in, the box has the
	// focus from the start, and the button where there is no box. Anywhere
	// else nothing has it until a key is pressed: a ring on the box of a page
	// that has just opened would point at a consent nobody has to give.
	useEffect(() => {
		const onKey = (event) => stepFocus(screen.current, event, screen.current?.querySelector('input'));
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);
	useEffect(() => {
		if (isApple && deviceDetection.isTV() && mayTakeFocus()) button.current?.focus({ preventScroll: true });
	}, [isApple]);

	return (
		// Lower than what it shows (a phone on its side, large text), the
		// screen scrolls, and its top stays in reach. On a low screen, as a
		// TV has it (960 x 540), the title is small, so that the box and the
		// button are in sight from the start. In the apps it keeps clear of the
		// clock above and the line below.
		<div ref={screen} className="h-screen overflow-y-auto overscroll-contain bg-page pb-[env(safe-area-inset-bottom,0px)] pt-[env(safe-area-inset-top,0px)] text-ink supports-[height:100dvh]:h-[100dvh]">
			<div className="flex min-h-full flex-col items-center justify-center p-4 sm:p-6 [@media(max-height:40rem)]:p-4">
				<div className="w-full max-w-md space-y-5 text-center sm:space-y-8 [@media(max-height:40rem)]:space-y-5">
					<div className="space-y-1.5 sm:space-y-2 [@media(max-height:40rem)]:space-y-1">
						<h1 className="text-3xl font-bold leading-tight tracking-tight sm:text-4xl md:text-5xl [@media(max-height:40rem)]:text-3xl">
							{welcomeBefore}<span className="whitespace-nowrap text-accent">CueVote</span>{welcomeAfter}
						</h1>
						<p className="text-base text-ink-2 sm:text-lg [@media(max-height:40rem)]:text-base">{t('mobile.tagline')}</p>
					</div>
					<TermsChanged className="bg-card" />
					{/* The one lit card of the screen, like the tile that creates a
					    channel in the lobby: an orange outline, the icon as a line. */}
					<div className="space-y-4 rounded-2xl border border-accent bg-card p-4 ring-2 ring-accent/50 sm:space-y-5 sm:p-7">
						<Music className="mx-auto h-7 w-7 text-accent sm:h-8 sm:w-8" strokeWidth={1.75} aria-hidden="true" />
						{/* The question has its place while the channel is checked, so that
						    nothing moves when it comes: a press meant for the button
						    must not land on the box. */}
						<div className="relative">
							<div className={`space-y-3 sm:space-y-4 ${provider ? "" : "invisible"}`}>
								<h2 dir="auto" className="text-balance text-lg font-semibold leading-snug sm:text-xl">{t(isApple ? 'join.appleTitle' : 'join.youtubeTitle')}</h2>
								{!isApple && <YouTubeBox key={provider} checked={allowed} onChange={setAllowed} optional takesFocus={deviceDetection.isTV()} />}
							</div>
							{!provider && (
								<p className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-ink-2" role="status">
									<Spinner className="h-4 w-4" />
									{t('join.checking')}
								</p>
							)}
						</div>
						{/* Grey while the channel is checked, and not dimmed: its
						    words stay readable. On a low screen the keys bring the
						    line under it into sight with it. */}
						<button
							ref={button}
							type="button"
							disabled={!provider}
							onClick={(event) => isTooSoon(event) || onJoin(allowed)}
							className={`cv-btn h-auto min-h-12 w-full scroll-mb-28 py-2.5 text-base font-semibold [overflow-wrap:anywhere] ${provider ? `cv-btn-accent ${LIGHT_RING} shadow-[0_6px_18px_-6px_rgb(249_115_22/0.7)]` : "cv-btn-waiting"}`}
						>
							<PlayCircle size={20} className="flex-none" aria-hidden="true" />
							{t('join.accept')}
						</button>
						<AgreeLine words="join" />
					</div>
				</div>
			</div>
		</div>
	);
}

JoinWelcome.propTypes = {
	provider: PropTypes.string,
	onJoin: PropTypes.func,
};
