// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Words that may not appear in text people type for others to see: channel
// names and descriptions, and account names where a room shows them. The
// matching lives in content-filter.js; this file is only the list.
//
// Spelled as people write them. content-filter.js folds every entry the same
// way it folds the text it checks (case, accents, look-alike letters), so
// "Hurensöhne" here also catches "HURENSOHNE" and "hurensöhne".
//
// What is left out, on purpose: words that are also names, places or everyday
// words somewhere CueVote is used. A false hit blocks an honest channel name
// and nobody can appeal it; a miss is caught by a report. Examples of words
// that stay out: dick, cock, ass, bitch, pussy (names, bands, animals); fagot
// (Polish and Russian for bassoon); rape (rapeseed; French "râpe", a grater);
// pedo (Spanish for fart); fick (Swedish for "got"); huren (Dutch for "to
// rent"); kanker (Dutch for cancer); negro (Spanish and Portuguese for black);
// pedal, troia, suka, mongool, chink, spic, coon, tranny, retard, nazi, kike
// (a Spanish first name, short for Enrique).
//
// Song titles are never checked: they come from YouTube's and Apple's catalogs,
// and a list like this one would block much of rap's canon.

const WORDS = Object.freeze({
    en: [
        // Slurs
        'nigger', 'niggers', 'nigga', 'niggas', 'niggaz',
        'faggot', 'faggots',
        'wetback', 'wetbacks',
        'gook', 'gooks',
        'raghead', 'ragheads', 'towelhead', 'towelheads',
        // Sexual and strong profanity
        'fuck', 'fucks', 'fucked', 'fucker', 'fuckers', 'fucking', 'fuckin',
        'motherfucker', 'motherfuckers', 'motherfucking',
        'cunt', 'cunts',
        'cumshot', 'cumshots', 'blowjob', 'blowjobs', 'handjob', 'handjobs',
        'gangbang', 'bukkake', 'deepthroat', 'creampie',
        'porn', 'porno', 'pornhub', 'xvideos', 'childporn',
        'rapist', 'rapists',
        'pedophile', 'pedophiles', 'paedophile', 'paedophiles',
        // Hate
        'kkk', '1488',
    ],
    de: [
        'neger', 'negern',
        'kanake', 'kanaken',
        'schwuchtel', 'schwuchteln',
        'spast', 'spasti',
        'judensau', 'judenschwein', 'untermensch', 'untermenschen',
        'kinderficker',
        'fotze', 'fotzen', 'votze',
        'wichser',
        'hurensohn', 'hurensöhne',
        'arschloch', 'arschlöcher',
        'ficken', 'ficker', 'fickt', 'gefickt',
        'schlampe', 'schlampen',
        'nutte', 'nutten',
        'missgeburt', 'missgeburten',
    ],
    nl: [
        'nikker', 'nikkers',
        'kankerlijer', 'kankerlijers', 'tyfuslijer',
        'hoer', 'hoeren', 'kankerhoer',
        'neuken', 'neukt', 'geneukt',
        'kutwijf',
    ],
    fr: [
        'nique', 'niquer',
        'salope', 'salopes',
        'pute', 'putes',
        'enculé', 'enculés', 'enculer',
        'connard', 'connards', 'connasse',
        'bougnoule', 'bougnoules',
        'tafiole',
        'youpin', 'youpins',
    ],
    es: [
        'puta', 'putas', 'puto', 'putos', 'hijoputa',
        'maricón', 'maricones',
        'sudaca', 'sudacas',
        'follar',
        'gilipollas',
    ],
    it: [
        'cazzo',
        'puttana', 'puttane',
        'frocio', 'froci', 'ricchione',
        'vaffanculo',
        'stronzo', 'stronzi',
    ],
    pt: [
        'caralho',
        'buceta',
        'viado', 'viados',
        'foder',
    ],
    pl: [
        'kurwa', 'kurwy',
        'chuj', 'chuja',
        'jebać', 'jebany', 'jebana',
        'pierdolić', 'pierdolony',
        'pizda',
        'cwel',
    ],
    tr: [
        'orospu',
        'siktir',
    ],
    ru: [
        'хуй', 'хуя',
        'пизда', 'пиздец',
        'блядь', 'бляди',
        'ебать', 'ёбаный', 'ебаный',
        'пидор', 'пидоры', 'пидорас', 'пидарас',
        'жид', 'жиды',
    ],
});

// Several words that only mean something together. Matched as whole words in a
// row, so "Siegheil" is a word of its own and is not found this way.
const PHRASES = Object.freeze([
    'sieg heil',
    'heil hitler',
    'white power',
    'gas the jews',
    '14 88',
]);

// The worst slurs and slogans, also found inside a longer word ("NiggerParty",
// "HeilHitler"). Kept short on purpose: inside other words, most entries above
// would hit honest text.
const SUBSTRINGS = Object.freeze([
    'nigger', 'nigga', 'faggot',
    'heilhitler', 'siegheil',
    'judensau', 'kinderficker', 'childporn',
]);

// Honest words that contain one of the SUBSTRINGS. They are taken out of a
// word before it is searched.
const SUBSTRINGS_ALLOWED = Object.freeze([
    'snigger', 'niggard',
]);

module.exports = { WORDS, PHRASES, SUBSTRINGS, SUBSTRINGS_ALLOWED };
