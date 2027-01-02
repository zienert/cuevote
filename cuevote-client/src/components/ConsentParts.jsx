// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Check } from "lucide-react";
import { Consent } from "../contexts/ConsentContext";
import { Language } from "../contexts/LanguageContext";
import { LEGAL_DATES, inWords } from "../constants/legalDates";
import { useTooSoon } from "../hooks/useTooSoon";
import { mayTakeFocus, showsFocus } from "../utils/arrowFocus";
import { isIOSApp } from "../utils/nativeBridge";

// The small print of the cards that ask, grey on the card at 7:1. 12 px on a
// phone, where every line more hides more of the page behind, 13 px from
// there on; both grow with the text size of the browser.
export const SMALL_PRINT = "text-xs leading-[1.4] text-ink-2 sm:text-[0.8125rem]";
// The keys on an orange button: the app's orange ring does not stand out
// against it, least of all from a sofa. There the ring is light.
export const LIGHT_RING = "focus-visible:outline-ink";
// One of its lines, in the direction of its own language, the dot on that side.
const LINE = "ms-4 list-disc marker:text-ink-3";

// A text with links in it: each {name} becomes the link that `links` holds
// for it.
function WithLinks({ text, links }) {
	return text.split(/(\{\w+\})/).map((part, index) => {
		const link = links[part.slice(1, -1)];
		return link
			? <a key={index} href={link.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 transition-colors duration-150 hover:text-ink">{link.label}</a>
			: part;
	});
}

/**
 * What loading YouTube means for the visitor, a line for each thing: what
 * Google gets, that videos start by themselves, and how to take it back. The
 * iOS app loads less from Google, and the player without personalized ads
 * (utils/youtubePlayer.js).
 */
export function YouTubeDetails({ id, className = "" }) {
	const { t } = Language.useLanguage();
	return (
		<ul id={id} className={`space-y-1 text-start ${SMALL_PRINT} ${className}`}>
			<li dir="auto" className={LINE}>
				<WithLinks
					text={t(isIOSApp() ? 'consent.detailsIOSApp' : 'consent.details')}
					links={{ googlePolicy: { href: 'https://policies.google.com/privacy', label: t('consent.googlePolicy') } }}
				/>
			</li>
			<li dir="auto" className={LINE}>{t('consent.autoplay')}</li>
			<li dir="auto" className={LINE}>{t('consent.withdraw')}</li>
		</ul>
	);
}

YouTubeDetails.propTypes = {
	id: PropTypes.string,
	className: PropTypes.string,
};

/**
 * What it means that YouTube loads, and under it the box that lets it, empty
 * at first. Apart from the button: whoever presses a button to take part does
 * not consent to anything else with it (CJEU C-673/17). `optional`: the button
 * works without.
 *
 * A real checkbox in the app's colours. Its whole row takes the tap, and wears
 * the ring when the keys reach it. Nothing lies between it and the button
 * below: from a TV remote that is tick, one step down, Enter. `takesFocus`:
 * the keys start here. `ref.ask()`: a button that waits for the box points at
 * it, and never ticks it. `labelId` names the sentence beside the box, for
 * such a button to say what it waits for.
 */
export function YouTubeBox({ ref, checked, onChange, optional = false, takesFocus = false, labelId }) {
	const { t } = Language.useLanguage();
	const details = useId();
	const input = useRef(null);
	const [ringed, setRinged] = useState(false);
	const [asked, setAsked] = useState(false);
	const isTooSoon = useTooSoon();

	useImperativeHandle(ref, () => ({
		ask() {
			setAsked(true);
			input.current?.focus();
		},
	}), []);

	useEffect(() => {
		if (takesFocus && mayTakeFocus()) input.current?.focus({ preventScroll: true });
	}, [takesFocus]);

	const tick = (value) => {
		if (isTooSoon()) return;
		setAsked(false);
		onChange(value);
	};

	// The ring follows the browser's own: none while the mouse or a finger has
	// brought the focus here, one from the first key on.
	const ring = (event) => setRinged(showsFocus(event.target));

	return (
		<div className="space-y-2.5 sm:space-y-3">
			<YouTubeDetails id={details} />
			<label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border bg-page px-3.5 py-2.5 text-start transition-[border-color,box-shadow] duration-150 ${ringed || asked ? "border-accent ring-2 ring-accent" : "border-line"}`}>
				<span className="relative mt-px flex h-5 w-5 flex-none">
					<input
						ref={input}
						type="checkbox"
						checked={checked}
						onChange={(event) => tick(event.target.checked)}
						// A remote has no space bar. A key still held from the
						// button before ticks nothing.
						onKeyDown={(event) => {
							ring(event);
							if (event.key !== 'Enter') return;
							event.preventDefault();
							if (!event.repeat) tick(!checked);
						}}
						onKeyUp={ring}
						onFocus={ring}
						onBlur={() => {
							setRinged(false);
							setAsked(false);
						}}
						aria-describedby={details}
						className="peer h-5 w-5 scroll-my-6 cursor-pointer appearance-none rounded-md border-2 border-ink-2 transition-colors focus-visible:outline-none duration-150 checked:border-accent checked:bg-accent forced-colors:appearance-auto"
					/>
					<Check size={14} strokeWidth={3.5} className="pointer-events-none absolute inset-0 m-auto text-accent-ink opacity-0 transition-opacity duration-150 peer-checked:opacity-100 forced-colors:hidden" aria-hidden="true" />
				</span>
				<span id={labelId} dir="auto" className="min-w-0 flex-1 text-[0.9375rem] leading-snug text-ink [overflow-wrap:anywhere]">
					{t('consent.box')}{optional && <span className="text-ink-2"> {t('consent.optional')}</span>}
				</span>
			</label>
		</div>
	);
}

YouTubeBox.propTypes = {
	ref: PropTypes.oneOfType([PropTypes.func, PropTypes.object]),
	checked: PropTypes.bool.isRequired,
	onChange: PropTypes.func.isRequired,
	optional: PropTypes.bool,
	takesFocus: PropTypes.bool,
	labelId: PropTypes.string,
};

/**
 * For someone who agreed to the texts before they changed: what is new. A
 * note of its own, not a part of the question about YouTube. `className`: its
 * ground, darker or lighter than what it lies on.
 */
export function TermsChanged({ className = "" }) {
	const { t, language } = Language.useLanguage();
	const { isReturning } = Consent.useConsent();
	if (!isReturning) return null;
	return (
		<p dir="auto" className={`rounded-xl border border-line px-3.5 py-2.5 text-start ${SMALL_PRINT} ${className}`}>
			{t('consent.changed', { date: inWords(LEGAL_DATES.terms, language) })}
		</p>
	);
}

TermsChanged.propTypes = {
	className: PropTypes.string,
};

const AGREE_BY = { join: 'consent.agreeByJoining', accept: 'consent.agreeByAccepting', signIn: 'consent.agreeBySigningIn' };

/** What else a press on the button means. `words`: "join", "accept" or "signIn", as the button says. */
export function AgreeLine({ words, className = "" }) {
	const { t } = Language.useLanguage();
	return (
		<p dir="auto" className={`${SMALL_PRINT} ${className}`}>
			<WithLinks
				text={t(AGREE_BY[words])}
				links={{
					terms: { href: '/legal?tab=terms', label: t('consent.terms') },
					policy: { href: '/legal?tab=privacy', label: t('consent.policy') },
				}}
			/>
		</p>
	);
}

AgreeLine.propTypes = {
	words: PropTypes.oneOf(Object.keys(AGREE_BY)).isRequired,
	className: PropTypes.string,
};
