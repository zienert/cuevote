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

  it('says of every refused programme why, and not only that it was not saved', () => {
    const codes = new Set([...`${source('Room.js')}${source('programme.js')}`.matchAll(/(?:\bfail\(|\breturn )["'](PROGRAMME_[A-Z_]+)["']/g)].map(([, code]) => code));
    assert.ok(codes.size > 7, `only ${codes.size} codes found`);
    codes.delete('PROGRAMME_INVALID');
    const plain = page.participationErrorKey('PROGRAMME_INVALID');
    assert.deepEqual([...codes].filter((code) => page.participationErrorKey(code) === plain), []);
  });

  it('has a text for every sentence without a code', () => {
    const sentences = new Set(['index.js', 'Room.js']
      .flatMap((file) => [...source(file).matchAll(/type: ?["'](?:error|info)["'],\s*message: ?(?:"([^"]+)"|'([^']+)'|`([^`]+)`)/g)])
      .map(([, double, single, template]) => (double ?? single ?? template).replace(/\$\{[^}]+\}/g, '7'))
      .filter((sentence) => !OWN_PAGE.test(sentence)));
    assert.ok(sentences.size > 20, `only ${sentences.size} sentences found`);
    // The text itself, not its key: a key without one would come back as itself.
    const without = [...sentences].filter((sentence) => {
      const says = page.serverText({ message: sentence }, (key) => `text: ${english(key) || ''}`);
      return !/^text: ./.test(says);
    });
    assert.deepEqual(without, []);
  });

  it('says how long a video may be', () => {
    const says = page.serverText(
      { code: 'VIDEO_TOO_LONG', message: 'Video is too long. Max duration is 10 minutes.' },
      (key, values) => `${english(key)} ${JSON.stringify(values)}`,
    );
    assert.match(says, /\{minutes\}.* \{"minutes":"10"\}$/);
  });

  // The apps drop what is longer, and show these while the page is not there
  // (ShareTicket.kt, ShareTicket.swift).
  it('gives the apps their sentences for a shared video in every language, within their limits', async () => {
    const { shareTexts } = await load('utils/shareTexts.js');
    const languages = fs.readdirSync(path.join(PAGE, 'contexts/translations/locales'));
    assert.ok(languages.length > 30, `only ${languages.length} languages found`);
    for (const file of languages) {
      const words = (await load(`contexts/translations/locales/${file}`)).default;
      const texts = shareTexts((key, values = {}) => key.split('.').reduce((at, part) => at?.[part], words)
        ?.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder));
      const entries = Object.entries(texts);
      assert.ok(entries.length <= 40, `${file}: ${entries.length} sentences`);
      for (const [code, text] of entries) {
        assert.match(code, /^[A-Za-z_]{1,40}$/);
        assert.ok(text?.length > 0 && text.length <= 200, `${file} ${code}: ${text}`);
      }
      for (const code of ['queued', 'waiting']) assert.match(texts[code], /\{title\}/, `${file} ${code}`);
      for (const code of ['queued', 'waiting', 'refused']) assert.match(texts[code], /\{channel\}/, `${file} ${code}`);
      assert.match(texts.VIDEO_TOO_LONG, /\{minutes\}/, file);
    }
  });

  it('offers the reasons for a report that the server takes, each with a text', async () => {
    const { REPORT_REASONS } = await load('constants/safety.js');
    // Read, not loaded: moderation.js opens the database in this folder.
    const [, inUse] = source('moderation.js').match(/^const REPORT_REASONS = Object\.freeze\((\[.*\])\);$/m);
    assert.deepEqual(REPORT_REASONS, JSON.parse(inUse.replaceAll("'", '"')));
    const { ReportPayload } = require('../schemas');
    for (const reason of REPORT_REASONS) {
      assert.ok(ReportPayload.safeParse({ kind: 'room', roomId: 'r1', reason }).success, reason);
      assert.equal(typeof english(`safety.reason.${reason}`), 'string', reason);
    }
  });

  it('tells an owner why a channel is not in the lobby, with the name and the reasons', () => {
    const t = (key, params = {}) => english(key).replace(/\{(\w+)\}/g, (gap, param) => params[param] ?? gap);
    const says = (notice) => page.lobbyNoticeText('Late {reasons}', notice, t);
    assert.match(says({ kind: 'name' }), /^Your channel “Late \{reasons\}” is not in the lobby\. .* its name contains a word /);
    assert.match(
      says({ kind: 'reports', reasons: ['illegal', 'spam'] }),
      /^Your channel “Late \{reasons\}” is not in the lobby right now\. .* Reasons given: Breaks the law \(for example copyright infringement\) · Spam or scam\. /,
    );
  });

  it('calls somebody a guest in a list only when they are one', () => {
    // The four shapes of nameFields in moderation.js.
    const says = (item) => page.personLabel(item, english);
    assert.equal(says({ name: 'Mia' }), 'Mia');
    assert.equal(says({ name: null, guestTag: 'AB12' }), 'Guest AB12');
    assert.equal(says({ name: null, nameNotKept: true }), 'Name no longer stored');
    assert.equal(says({ name: null }), 'Name not shown');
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
