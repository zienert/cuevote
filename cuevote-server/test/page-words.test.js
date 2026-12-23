// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The server answers in English, and the page says it in the reader's language
// (cuevote-client/src/utils/participation.js): some answers it knows by their
// code, the others by their words. One that is new or worded anew here would
// show in English without a word from anyone, so this reads both sides.

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SERVER = path.join(__dirname, '..');
const PAGE = path.join(SERVER, '..', 'cuevote-client', 'src');

// Answers that never show: the page that connects an AI has its own words, and
// the page of a channel is gone before its deletion could be read there.
const OWN_PAGE = /^(AI connection|Authorization expired|Could not complete the AI|Processing deletion)/;
const OWN_PAGE_CODES = ['NOT_LOGGED_IN'];
// To the operator's tools only (admin.js).
const OPERATOR_CODES = ['UNKNOWN_PERSON'];

const source = (file) => fs.readFileSync(path.join(SERVER, file), 'utf8');
const load = (file) => import(pathToFileURL(path.join(PAGE, file)).href);

describe("the page's words for the server's answers", () => {
  let page;
  let english;

  before(async () => {
    page = await load('utils/participation.js');
    const texts = (await load('contexts/translations/locales/en.js')).default;
    english = (key) => key.split('.').reduce((at, part) => at?.[part], texts);
  });

  it('has a text for every code', () => {
    const codes = new Set(['index.js', 'Room.js', 'moderation.js']
      .flatMap((file) => [...source(file).matchAll(/(?:\bcode: ?|\bfail\()["']([A-Z][A-Z_]+)["']/g)])
      .map(([, code]) => code)
      .filter((code) => ![...OWN_PAGE_CODES, ...OPERATOR_CODES].includes(code)));
    assert.ok(codes.size > 15, `only ${codes.size} codes found`);
    const without = [...codes].filter((code) => !english(page.participationErrorKey(code) || ''));
    assert.deepEqual(without, []);
  });

  it('has a text for every sentence without a code', () => {
    const sentences = new Set(['index.js', 'Room.js']
      .flatMap((file) => [...source(file).matchAll(/type: ?["'](?:error|info)["'],\s*message: ?(?:"([^"]+)"|'([^']+)'|`([^`]+)`)/g)])
      .map(([, double, single, template]) => (double ?? single ?? template).replace(/\$\{[^}]+\}/g, '7'))
      .filter((sentence) => !OWN_PAGE.test(sentence)));
    assert.ok(sentences.size > 30, `only ${sentences.size} sentences found`);
    // The text itself, not its key: a key without one would come back as itself.
    const without = [...sentences].filter((sentence) => {
      const says = page.serverText({ message: sentence }, (key) => `text: ${english(key) || ''}`);
      return !/^text: ./.test(says);
    });
    assert.deepEqual(without, []);
  });

  it('knows its own messages from an announcement of the operator', () => {
    const own = ['index.js', 'Room.js']
      .flatMap((file) => [...source(file).matchAll(/type: ?["']info["'],\s*message: ?["']([^"']+)["']/g)])
      .map(([, sentence]) => sentence);
    assert.ok(own.includes('Submitted'));
    assert.deepEqual(own.filter((message) => page.isAnnouncement({ type: 'info', message })), []);
    assert.equal(page.isAnnouncement({ type: 'info', message: 'Database maintenance at 23:00.' }), true);
    assert.equal(page.isAnnouncement({ type: 'error', message: 'Database error' }), false);
  });
});
