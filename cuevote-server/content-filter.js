// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Finds objectionable words (objectionable-words.js) in text that people type
// for others to see.
//
// Whole words count, and for a short list of the worst slurs also a word that
// contains one ("NiggerParty"): "Scunthorpe", "assassin" and "Dickens" pass.
// Before
// comparing, the text is folded the way people dodge a filter:
//   - case, accents and compatibility forms: "FÜCK", "ｆｕｃｋ" (full width)
//   - letters that do not decompose: ß, ł, ø, æ, …
//   - invisible characters inside a word: "fu" + U+200B + "ck"
//   - Cyrillic look-alikes inside a Latin word: "fuсk" with a Cyrillic с
//   - digits and signs used as letters: "f@ggot", "n1gger"
//   - letters held long, or a vowel doubled: "fuuuuck", "fuuck"
//   - a word spelled out letter by letter: "f u c k", "f.u.c.k"

const { WORDS, PHRASES, SUBSTRINGS, SUBSTRINGS_ALLOWED } = require('./objectionable-words');

// Letters NFKD leaves whole, written the way a filter dodger would type them.
const LETTERS = Object.freeze({
    'ß': 'ss', 'ẞ': 'ss', 'ł': 'l', 'Ł': 'l', 'đ': 'd', 'Đ': 'd', 'ø': 'o', 'Ø': 'o',
    'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'ı': 'i', 'ħ': 'h', 'þ': 'th',
});

// Cyrillic letters that look like Latin ones. Applied only inside a word that
// also has Latin letters, so Russian words stay Russian.
const CYRILLIC_LOOKALIKES = Object.freeze({
    'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p',
    'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd',
});

// Digits and signs that stand in for letters.
const LEET = Object.freeze({
    '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g',
    '@': 'a', '$': 's', '!': 'i', '|': 'i', '€': 'e', '+': 't',
});

// Format characters that draw nothing. Combining marks (variation selectors,
// the grapheme joiner) are already gone with the accents.
const INVISIBLE = /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\u3164\uFEFF]/g;
const LATIN = /[a-z]/;
const CYRILLIC = /[Ѐ-ӿ]/;

/** Case, accents, compatibility forms, invisible characters. */
function fold(text) {
    return String(text)
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .replace(INVISIBLE, '')
        .replace(/[ßẞłŁđĐøØæÆœŒıħþ]/g, (ch) => LETTERS[ch])
        .toLowerCase();
}

function words(text) {
    return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function unmixScripts(word) {
    if (!LATIN.test(word) || !CYRILLIC.test(word)) return word;
    return word.replace(/[Ѐ-ӿ]/g, (ch) => CYRILLIC_LOOKALIKES[ch] || ch);
}

// "fuuuck" → "fuck" and "fuuck": three or more of a letter could stand for
// one or for two of it. "fuuck" → "fuck": a doubled vowel could stand for
// one. Only vowels: "fodder" and "puttee" are honest words.
function spellings(word) {
    return [
        word,
        word.replace(/(.)\1{2,}/gu, '$1'),
        word.replace(/(.)\1{2,}/gu, '$1$1'),
        word.replace(/([aeiouy])\1+/gu, '$1'),
    ];
}

const FORBIDDEN = new Set(Object.values(WORDS).flat().map((w) => fold(w)));
const FORBIDDEN_PHRASES = PHRASES.map((p) => words(fold(p)).join(' '));
const FORBIDDEN_INSIDE = SUBSTRINGS.map((w) => fold(w));
const ALLOWED_INSIDE = SUBSTRINGS_ALLOWED.map((w) => fold(w));

/** The worst slur inside a longer word, after taking out honest words that contain one. */
function slurInside(word) {
    let rest = word;
    for (const ok of ALLOWED_INSIDE) rest = rest.split(ok).join(' ');
    return FORBIDDEN_INSIDE.find((slur) => rest.includes(slur)) ?? null;
}

// The words of one reading of the text, plus every run of three or more single
// letters joined into one word ("f u c k" → "fuck").
function readingWords(folded) {
    const list = words(folded).map(unmixScripts);
    const joined = [];
    let run = [];
    for (const word of [...list, '']) {
        if ([...word].length === 1) {
            run.push(word);
            continue;
        }
        if (run.length >= 3) joined.push(run.join(''));
        run = [];
    }
    return { list, joined };
}

/**
 * The first objectionable word or phrase in `text`, in folded form, or null.
 * The match is for logs and tests; never show it back to anyone.
 */
function findObjectionable(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const folded = fold(text);
    // Read twice: as written, and with digits and signs read as letters. The
    // second reading alone would turn "1488" into a word.
    const leet = folded.replace(/[0-9@$!|€+]/g, (ch) => LEET[ch]);

    for (const reading of folded === leet ? [folded] : [folded, leet]) {
        const { list, joined } = readingWords(reading);
        for (const word of [...list, ...joined]) {
            for (const spelling of spellings(word)) {
                if (FORBIDDEN.has(spelling)) return spelling;
                const inside = slurInside(spelling);
                if (inside) return inside;
            }
        }
        const line = ` ${list.join(' ')} `;
        for (const phrase of FORBIDDEN_PHRASES) {
            if (line.includes(` ${phrase} `)) return phrase;
        }
    }
    return null;
}

// The lobby asks about the same names for every page that lists the channels:
// the answers for the last ones are kept. Only in memory, the oldest go first.
const KEPT_ANSWERS = 2000;
const answers = new Map();

function isObjectionable(text) {
    if (typeof text !== 'string' || text.length > 500) return findObjectionable(text) !== null;
    let answer = answers.get(text);
    if (answer === undefined) {
        answer = findObjectionable(text) !== null;
        if (answers.size >= KEPT_ANSWERS) answers.delete(answers.keys().next().value);
        answers.set(text, answer);
    }
    return answer;
}

/** Nothing of a deleted account stays in memory: the answers are kept by the name. */
function forgetNames() {
    answers.clear();
}

/**
 * A signed-in person's name as a room may show it to others, or null when the
 * name itself is objectionable. Names come from Google and cannot be refused at
 * sign-in; they are simply not shown. Guest names are made by the server.
 */
function publicName(user) {
    if (!user) return null;
    if (user.isGuest) return user.name || null;
    return isObjectionable(user.name) ? null : (user.name || null);
}

module.exports = { findObjectionable, isObjectionable, forgetNames, publicName, fold };
