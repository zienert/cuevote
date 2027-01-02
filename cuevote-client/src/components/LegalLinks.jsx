// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";
import { Link } from "react-router-dom";
import { Scale } from "lucide-react";
import { Consent } from "../contexts/ConsentContext";
import { Language } from "../contexts/LanguageContext";

// The quiet last line of a page: the terms, the privacy policy, and the way
// back out of a consent. The policy has an entry of its own: it has to be easy
// to reach at any time (YouTube's Developer Policies III.A.2.a, GDPR Art. 13).
// Taking it back has to be as easy as giving it was (GDPR Art. 7(3)): one tap,
// no question, always at the same place. That place is the end of the lobby
// and the end of a channel's list, where nothing ever lies over a player. The
// last entry shows only while there is a consent to take back.
//
// Each entry is 44 px high in the page itself, not only for the finger: two
// of them side by side or one above the other never share a touch area.
//
// The lobby moves through the page with the arrow keys of a TV remote. It
// rings the entry those have reached (`marked`).
export function LegalLinks({ newTab = false, marked = null, className = "" }) {
	const { t } = Language.useLanguage();
	const { canWithdraw, withdrawConsent } = Consent.useConsent();

	const entry = (name) => ({
		className: `inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg px-2 text-center text-sm font-medium transition-colors duration-150 hover:text-ink active:text-ink ${marked === name ? "text-ink ring-2 ring-accent" : "text-ink-2"}`,
	});
	// In a channel they open beside it: the music goes on.
	const page = (name, to, label) => (newTab
		? <a href={to} target="_blank" rel="noopener noreferrer" {...entry(name)}>{label}</a>
		: <Link to={to} {...entry(name)}>{label}</Link>);

	return (
		<div className={`flex flex-wrap items-center justify-center gap-x-4 border-t border-line py-3 ${className}`}>
			{page('terms', '/legal', (
				<>
					<Scale size={16} className="flex-none" aria-hidden="true" />
					<span>{t('lobby.terms')}</span>
				</>
			))}
			{page('privacy', '/legal?tab=privacy', <span>{t('lobby.privacyPolicy')}</span>)}
			{canWithdraw && (
				<button type="button" onClick={() => withdrawConsent()} {...entry('withdraw')}>
					{t('cookie.withdraw')}
				</button>
			)}
		</div>
	);
}

LegalLinks.propTypes = {
	newTab: PropTypes.bool,
	marked: PropTypes.oneOf(['terms', 'privacy', 'withdraw']),
	className: PropTypes.string,
};
