// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useId, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Language } from "../contexts/LanguageContext";
import { AgreeLine, LIGHT_RING, SMALL_PRINT, TermsChanged, YouTubeBox } from "./ConsentParts";
import { useTooSoon } from "../hooks/useTooSoon";
import { isCovered, isFocusNowhere, stepFocus } from "../utils/arrowFocus";
import { deviceDetection } from "../utils/deviceDetection";

// Both buttons of the card: one size in one row, whatever their words. A long
// word breaks before it makes its button the wider one.
const BUTTON = "cv-btn h-auto min-h-11 min-w-0 px-2 py-2 [overflow-wrap:anywhere]";

// `forSignIn`: a sign-in button has opened the card, in a room too, because the
// first screen of an Apple channel does not ask for it.
export function CookieConsent({ onAccept, onLater, forSignIn = false }) {
	const { t } = Language.useLanguage();
	const [allowed, setAllowed] = useState(false);
	const title = useId();
	const boxLabel = useId();
	const card = useRef(null);
	const box = useRef(null);
	const isTooSoon = useTooSoon();

	// Closed, the card hands the focus back to the button that opened it.
	const [opener] = useState(() => (document.activeElement?.matches('button, a[href]') ? document.activeElement : null));
	useEffect(() => () => {
		if (isFocusNowhere() && opener?.isConnected) opener.focus({ preventScroll: true });
	}, [opener]);

	// With the focus nowhere, an arrow key leads to the box. The page behind
	// has arrow keys of its own (Lobby.jsx): while the card is open they do
	// not move anything behind it. A field somebody writes in and a button
	// that Tab has reached keep their keys. The button that opened the card
	// has no use for Escape: a finger's press may leave the focus on it. Under
	// a dialog they stay with the dialog.
	useEffect(() => {
		const onKey = (event) => {
			if (isCovered(card.current)) return;
			const isNowhere = isFocusNowhere();
			if (event.key === 'Escape' && (isNowhere || document.activeElement === opener)) onLater();
			else if (!isNowhere || !stepFocus(card.current, event, card.current?.querySelector('input'))) return;
			event.stopPropagation();
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [onLater, opener]);

	return (
		<div className="fixed bottom-0 left-0 right-0 z-[100] animate-in slide-in-from-bottom-4 fade-in duration-300 motion-reduce:animate-none md:bottom-4 md:left-auto md:right-6 md:w-[25rem] md:max-w-[calc(100vw-3rem)]">
			{/* Never higher than the screen: on a low one it scrolls in itself.
			    On a narrow phone its sides give the text a few pixels, which
			    saves lines. The keys stay in the card while the focus is in
			    it: the page behind has arrow keys of its own (Lobby.jsx). */}
			<div
				ref={card}
				role="dialog"
				aria-labelledby={title}
				onKeyDown={(event) => {
					if (isCovered(card.current)) return;
					event.stopPropagation();
					if (event.key === 'Escape') onLater();
					else stepFocus(card.current, event, card.current?.querySelector('input'));
				}}
				className="max-h-screen space-y-2.5 overflow-y-auto overscroll-contain rounded-t-2xl border border-line bg-card p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] max-[379px]:px-3 shadow-2xl shadow-black/50 supports-[height:100dvh]:max-h-[100dvh] md:max-h-[calc(100vh-2rem)] md:space-y-3 md:rounded-2xl md:p-5"
			>
				<TermsChanged className="bg-page" />
				<h3 id={title} dir="auto" className="text-base font-semibold leading-snug text-ink">{t(forSignIn ? 'header.signIn' : 'cookie.title')}</h3>
				{/* Whoever signs in is named to the others in a channel. */}
				{forSignIn && <p dir="auto" className={SMALL_PRINT}>{t('cookie.signInName')}</p>}
				{/* The box takes the focus when a sign-in button has opened the
				    card, and on a TV, which has no other way in. On a page that
				    has just opened nothing points at it: no ring asks for a
				    consent nobody has to give. */}
				<YouTubeBox ref={box} checked={allowed} onChange={setAllowed} takesFocus={forSignIn || deviceDetection.isTV()} labelId={boxLabel} />
				{/* Saying no is as easy as saying yes: one press, right beside
				    it, the same size. */}
				<div className="grid grid-cols-2 gap-2">
					<button type="button" onClick={onLater} className={`${BUTTON} cv-btn-quiet`}>
						{t('cookie.later')}
					</button>
					{/* With the box empty it stays in reach, and a press on it
					    points at the box. */}
					<button
						type="button"
						aria-disabled={!allowed}
						aria-describedby={allowed ? undefined : boxLabel}
						onClick={(event) => {
							if (isTooSoon(event)) return;
							if (allowed) onAccept();
							else box.current?.ask();
						}}
						className={`${BUTTON} font-semibold ${allowed ? `cv-btn-accent border border-transparent ${LIGHT_RING}` : "cv-btn-waiting"}`}
					>
						{t('cookie.accept')}
					</button>
				</div>
				<AgreeLine words="accept" />
			</div>
		</div>
	);
}

CookieConsent.propTypes = {
	onAccept: PropTypes.func.isRequired,
	onLater: PropTypes.func.isRequired,
	forSignIn: PropTypes.bool,
};
