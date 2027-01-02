// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

import { TEXTS_VERSION } from '../constants/legalDates';

// What the visitor has said on this device: that YouTube may load, on its own
// that Apple may, and that they agree to the terms and the privacy policy.
export const YOUTUBE_CONSENT = 'cuevote_cookie_consent';
export const APPLE_CONSENT = 'cuevote_apple_consent';
export const AGREEMENT = 'cuevote_agreement';
// For the start page, which says once that the consent is withdrawn.
const WITHDRAWN = 'cuevote_consent_withdrawn';
// "Not now" on the card of the start page: it stays away until the tab closes.
const LATER = 'cuevote_consent_later';
// What our server has to keep a proof of (unprovenConsents).
const PROOFS = 'cuevote_consent_proofs';
// What this site stores itself. Everything else under its address comes from
// the scripts of YouTube, Google and Apple, such as the sign-in to Apple Music.
const OURS = /^cuevote_/;

// A full store takes nothing more. What the visitor has said still holds in
// this page then, and the next one asks again.
const keep = (store, key, value) => {
	try {
		store.setItem(key, value);
	} catch {
		/* full */
	}
};

const read = (key) => {
	try {
		return JSON.parse(localStorage.getItem(key));
	} catch {
		return null;
	}
};

// The proofs of the consents given here (GDPR Art. 7(1); Google's EU User
// Consent Policy asks for them): { id, to, version, at, withdrawnAt, told }[].
// Each goes to our server under a random number of its own, without a word on
// who it is, and stays here until the consent is withdrawn and the server knows
// that as well. A new one, as after a change of our texts, leaves the one before
// it as it was: a withdrawal ends them all.
const proofs = () => {
	const list = read(PROOFS);
	return Array.isArray(list) ? list : [];
};
const keepProofs = (list) => {
	if (list.length > 0) keep(localStorage, PROOFS, JSON.stringify(list.slice(-20)));
	else localStorage.removeItem(PROOFS);
};
const GIVEN_TO = { [YOUTUBE_CONSENT]: 'youtube', [APPLE_CONSENT]: 'apple' };

// An older browser, or a page without HTTPS, has no crypto.randomUUID.
const randomNumber = () => crypto.randomUUID?.()
	?? '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (d) => (d ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (d / 4)))).toString(16));

/** Puts it on record: when, and to which version of our texts. */
export const putOnRecord = (key) => {
	const said = { version: TEXTS_VERSION, at: new Date().toISOString() };
	keep(localStorage, key, JSON.stringify(said));
	if (GIVEN_TO[key]) keepProofs([...proofs(), { id: randomNumber(), to: GIVEN_TO[key], ...said }]);
};

// The version of our texts it was given for. Until December 2026 only the word
// "true" was stored, by a card that had no box to tick and did not say that a
// consent can be withdrawn: that is older than any version.
const versionOf = (key) => read(key)?.version || '';
/** Whether it was given for the texts of today. After a change the visitor is asked once again. */
export const isOnRecord = (key) => versionOf(key) >= TEXTS_VERSION;
/** Someone who agreed to our texts before they changed: they are told what is new (Digital Services Act Art. 14(2)). */
export const knowsOlderTexts = () => !isOnRecord(AGREEMENT) && [AGREEMENT, YOUTUBE_CONSENT].some((key) => !!localStorage.getItem(key));

// By this device's own clock, which may be wrong: so the server hears how long
// ago it was, not when.
const secondsSince = (at) => Math.max(0, Math.round((Date.now() - Date.parse(at)) / 1000)) || 0;

/** What our server has not stored yet. */
export const unprovenConsents = () => proofs().filter(({ told }) => !told).map(({ id, to, version, at, withdrawnAt }) => (
	{ id, to, version, givenAgo: secondsSince(at), ...(withdrawnAt && { withdrawnAgo: secondsSince(withdrawnAt) }) }
));

/** The server has stored it, and with it perhaps the withdrawal (`withdrawn`). */
export const isProven = ({ id, withdrawn }) => keepProofs(proofs()
	.filter((proof) => proof.id !== id || !withdrawn)
	// The withdrawal came after this answer was on its way.
	.map((proof) => (proof.id === id && !proof.withdrawnAt ? { ...proof, told: true } : proof)));

const dropAll = (store) => {
	for (const key of Object.keys(store)) if (!OURS.test(key)) store.removeItem(key);
};

/**
 * Takes back both consents on this device, with what those scripts have stored
 * here, and starts over on the start page: a script stays in a page until the
 * page goes. The other tabs load anew by themselves (isWithdrawal).
 */
export function withdrawConsent() {
	const withdrawnAt = new Date().toISOString();
	keepProofs(proofs().map((proof) => (proof.withdrawnAt ? proof : { ...proof, withdrawnAt, told: false })));
	localStorage.removeItem(YOUTUBE_CONSENT);
	localStorage.removeItem(APPLE_CONSENT);
	dropAll(localStorage);
	dropAll(sessionStorage);
	for (const cookie of document.cookie.split('; ')) {
		const name = cookie.split('=')[0];
		if (!name || OURS.test(name)) continue;
		for (const domain of ['', `; domain=${window.location.hostname}`]) document.cookie = `${name}=; max-age=0; path=/${domain}`;
	}
	keep(sessionStorage, WITHDRAWN, '1');
	window.location.assign('/');
}

/** Whether another tab has just put an answer on record. */
export const isAnswer = ({ key, newValue }) => [AGREEMENT, YOUTUBE_CONSENT, APPLE_CONSENT].includes(key) && !!newValue;

/** Whether another tab has just withdrawn a consent this one may still use. */
export const isWithdrawal = ({ key, oldValue, newValue }) => [YOUTUBE_CONSENT, APPLE_CONSENT].includes(key) && !!oldValue && !newValue;

export const askLater = () => keep(sessionStorage, LATER, '1');
export const asksLater = () => sessionStorage.getItem(LATER) === '1';

export const justWithdrawn = () => sessionStorage.getItem(WITHDRAWN) === '1';
export const forgetWithdrawn = () => sessionStorage.removeItem(WITHDRAWN);
