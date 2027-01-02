// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

// The day something important last changed in each tab of the legal page. Such a
// release sets the date of the tab to the day it goes live. With a new date of
// the terms or the privacy policy every visitor is asked once again, and reads
// what is new: write that into `consent.changed`. A small fix keeps the date.
export const LEGAL_DATES = {
	terms: '2027-01-02',
	privacy: '2027-01-02',
	imprint: '2027-01-01',
	attributions: '2027-01-02',
};

// The version of the two texts a visitor agrees to: the day the later one of
// them changed. Kept with every agreement and consent (utils/consent.js).
export const TEXTS_VERSION = LEGAL_DATES.terms > LEGAL_DATES.privacy ? LEGAL_DATES.terms : LEGAL_DATES.privacy;

/** Such a date in the words of a language. Serbian is written in Latin script
 *  here, and digits stay Latin in every language, as everywhere else in the app. */
export const inWords = (date, language) =>
	new Intl.DateTimeFormat(language === 'sr' ? 'sr-Latn' : language, { dateStyle: 'long', timeZone: 'UTC', numberingSystem: 'latn' }).format(new Date(date));
