// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Reports, blocks and the terms, as the server knows them (moderation.js).

// Raise together with the server's TERMS_VERSION when people must agree again,
// and set the date of the terms (legalDates.js) to a new day with it: whoever
// agrees to the texts of that day has accepted these rules too (SafetyProvider).
export const TERMS_VERSION = 1;

// In the order of the report sheet.
export const REPORT_REASONS = ['illegal', 'hateful', 'sexual', 'violent', 'harassment', 'spam', 'other'];

// The server keeps the first 300 characters of a note.
export const REPORT_NOTE_MAX = 300;

// The server's cap on a block list.
export const MAX_BLOCKS = 300;

// This device: whether a guest accepted the terms here (never an account: a
// party tablet is shared), and the people a guest blocked (sealed tokens the
// server hands out, with the name it showed). A new key, because early test
// builds also stored an account's acceptance under the old one.
export const TERMS_KEY = 'cuevote_guest_terms';
export const BLOCKS_KEY = 'cuevote_blocks';
