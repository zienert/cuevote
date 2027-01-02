// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The legal page (cuevote-client/src/constants/legalContent.js). The Dutch
// texts have to say what the English ones say: a section, a period or a link
// that is in only one of them is a mistake. And both have to call the buttons
// what the app calls them.

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PAGE = path.join(__dirname, '..', '..', 'cuevote-client', 'src');

// Vite fills in who runs the service; here it is written into the file.
async function load(phone) {
  const source = fs.readFileSync(path.join(PAGE, 'constants/legalContent.js'), 'utf8');
  const profile = { entityName: 'Example', addressLines: ['Street 1', '1000 AA City'], phone, controllerEmail: 'privacy@example.test', contactEmail: 'hello@example.test', abuseEmail: 'abuse@example.test' };
  const alone = source.replace("import { legalProfile } from './legalProfile';", `const legalProfile = ${JSON.stringify(profile)};`);
  assert.notEqual(alone, source, 'the import of the profile is where it was');
  return (await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(alone)}`)).LEGAL_CONTENT;
}

const DOCUMENTS = ['terms', 'privacy'];
const text = (part) => (typeof part === 'string' ? part : part.text);
/** Every piece of a section with its place, so that a difference says where it is. */
const pieces = (section) => [
  ...(section.intro ? [['intro', section.intro]] : []),
  ...(section.content ? [['content', section.content]] : []),
  ...(section.list || []).map((item, i) => [`list ${i + 1}`, text(item)]),
  ...(section.listSimple || []).map((item, i) => [`list ${i + 1}`, text(item)]),
];
const links = (html) => [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href).sort();
const bare = (html) => html.replace(/<[^>]+>/g, ' ');
const numbers = (html) => (bare(html).match(/\d+(?:[./]\d+)*/g) || []).sort();

describe('the legal texts', () => {
  let en;
  let nl;
  let words;

  before(async () => {
    ({ en, nl } = await load('+31 20 000 0000'));
    words = {};
    for (const language of ['en', 'nl']) {
      const locale = (await import(pathToFileURL(path.join(PAGE, `contexts/translations/locales/${language}.js`)).href)).default;
      words[language] = (key) => key.split('.').reduce((at, part) => at?.[part], locale);
    }
  });

  it('have the same sections in Dutch as in English, numbered in order', () => {
    for (const name of DOCUMENTS) {
      const shape = (content) => content[name].sections.map((section) => [section.id, pieces(section).map(([place]) => place)]);
      assert.deepEqual(shape(nl), shape(en), name);
      for (const content of [en, nl]) {
        assert.deepEqual(content[name].sections.map((section) => parseInt(section.title, 10)), en[name].sections.map((_, i) => i + 1), name);
      }
    }
    assert.ok(nl.privacy.sections.some((section) => section.id === 'delete-account'), 'the app stores link there');
    assert.ok(nl.terms.sections.some((section) => section.id === 'content-rules'), 'the sheets with the rules link there');
  });

  it('name the same links, periods and numbers in Dutch as in English', () => {
    for (const name of DOCUMENTS) {
      en[name].sections.forEach((section, i) => {
        const dutch = pieces(nl[name].sections[i]);
        pieces(section).forEach(([place, english], at) => {
          const where = `${name}, ${section.title}, ${place}`;
          assert.deepEqual(links(dutch[at][1]), links(english), where);
          assert.deepEqual(numbers(dutch[at][1]), numbers(english), where);
        });
      });
    }
  });

  it('call the buttons what the app calls them', () => {
    const phrases = {
      en: (says) => ({
        terms: [`tap ${says('safety.report')},`, `use ${says('safety.reportChannel')} in`, `use ${says('safety.report')} in the app`, `tap ${says('safety.blockAction')}.`],
        privacy: [`choose ${says('lobby.deleteAccount')} and`, `“${says('connectAi.title')}” page`, `use “${says('cookie.withdraw')}” at`],
      }),
      nl: (says) => ({
        terms: [`tik op ${says('safety.report')},`, `gebruik ${says('safety.reportChannel')} in`, `ook ${says('safety.report')} in de app`, `tik op ${says('safety.blockAction')}.`],
        privacy: [`kies ${says('lobby.deleteAccount')} en`, `pagina “${says('connectAi.title')}”`, `u “${says('cookie.withdraw')}” aan`],
      }),
    };
    for (const [language, content] of Object.entries({ en, nl })) {
      // The button under a song names the person ("Block Anna"), or says
      // whom it means. The word that the texts use has to be in both.
      const says = words[language];
      for (const button of ['safety.blockNamed', 'safety.blockLabel']) assert.ok(says(button).toLowerCase().includes(says('safety.blockAction').toLowerCase()), `${language}: ${says(button)}`);
      for (const [name, list] of Object.entries(phrases[language](says))) {
        const all = bare(content[name].sections.flatMap((section) => pieces(section).map(([, html]) => html)).join(' ')).toLowerCase();
        for (const phrase of list) assert.ok(all.includes(phrase.toLowerCase()), `${language}, ${name}: ${phrase}`);
      }
    }
  });
});
