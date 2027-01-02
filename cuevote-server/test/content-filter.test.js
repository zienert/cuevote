// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { findObjectionable, isObjectionable, forgetNames, publicName } = require('../content-filter');

describe('content filter', () => {
  it('finds a listed word in any case', () => {
    assert.equal(findObjectionable('Fuck Mondays'), 'fuck');
    assert.equal(findObjectionable('FUCK MONDAYS'), 'fuck');
  });

  it('finds words in several languages', () => {
    for (const text of ['Hurensöhne Party', 'Kurwa disco', 'Salope', 'Vaffanculo night', 'пидор', 'Neuken!', 'maricón']) {
      assert.ok(isObjectionable(text), text);
    }
  });

  it('folds accents and full-width letters', () => {
    assert.ok(isObjectionable('HURENSOHNE'));
    assert.ok(isObjectionable('ｆｕｃｋ'));
    assert.ok(isObjectionable('jebac'));
  });

  it('sees through digits and signs used as letters', () => {
    assert.ok(isObjectionable('f@ggot'));
    assert.ok(isObjectionable('n1gger'));
    assert.ok(isObjectionable('p0rn night'));
  });

  it('sees through long letters, spelled-out words and hidden characters', () => {
    assert.ok(isObjectionable('fuuuuck'));
    assert.ok(isObjectionable('f u c k'));
    assert.ok(isObjectionable('F.U.C.K this'));
    assert.ok(isObjectionable('fu\u200Bck'));
    assert.ok(isObjectionable('fu\u0441k')); // Cyrillic с inside a Latin word
  });

  it('finds phrases made of harmless words', () => {
    assert.ok(isObjectionable('SIEG-HEIL'));
    assert.ok(isObjectionable('sieg   heil'));
    assert.ok(isObjectionable('white power hour'));
    assert.ok(isObjectionable('1488'));
  });

  it('matches whole words only', () => {
    for (const text of [
      'Scunthorpe Disco',
      "Assassin's Creed soundtrack",
      'Dick Dale surf night',
      'Cocktail hour',
      'Technique',
      'Niggle',
      'The Cure: Pornography',
      'Heil und Segen',
    ]) {
      // An album of The Cure: only "porn" and "porno" are listed.
      assert.equal(findObjectionable(text), null, text);
    }
  });

  it('lets the Spanish first name Kike through', () => {
    assert.equal(findObjectionable('Kike'), null);
    assert.equal(findObjectionable('Kike Pérez Birthday'), null);
  });

  it('finds the worst slurs inside a longer word', () => {
    assert.equal(findObjectionable('NiggerParty'), 'nigger');
    assert.equal(findObjectionable('N1ggaNight'), 'nigga');
  });

  it('finds slogans written as one word', () => {
    assert.equal(findObjectionable('HeilHitler'), 'heilhitler');
    assert.equal(findObjectionable('SiegHeil Club'), 'siegheil');
  });

  it('sees through a doubled vowel', () => {
    assert.equal(findObjectionable('fuuck'), 'fuck');
    assert.equal(findObjectionable('cuunt'), 'cunt');
  });

  it('lets honest words through that contain a slur', () => {
    for (const text of ['Sniggering', 'Niggardly tips', 'Snigger Fest']) {
      assert.equal(findObjectionable(text), null, text);
    }
  });

  it('lets honest words with doubled letters through', () => {
    for (const text of ['Cannon Fodder', 'Puttee', 'Coffee Lovers', 'Bookkeeper', 'Mississippi']) {
      assert.equal(findObjectionable(text), null, text);
    }
  });

  it('finds no slur inside words that only start like one', () => {
    for (const text of ['Niggle', 'Heil und Segen', 'Hitlist']) {
      assert.equal(findObjectionable(text), null, text);
    }
  });

  it('leaves out words that are harmless in another language', () => {
    for (const text of [
      'Kanker Strike',        // Dutch: cancer
      'Fagot solo',           // Polish: bassoon
      'Rapeseed fields',
      'Râpe à fromage',       // French: grater
      'Jag fick en låt',      // Swedish: "I got a song"
      'Pedal steel jam',
      'Musica negra y blues',
      'Suka suka',            // Indonesian: "like"
      'Wij huren een zaal',   // Dutch: "we rent a hall"
      'Top 40 Hits 2024',
      'Bitch Better Have My Money',
    ]) {
      assert.equal(findObjectionable(text), null, text);
    }
  });

  it('ignores empty and non-text input', () => {
    assert.equal(findObjectionable(''), null);
    assert.equal(findObjectionable('   '), null);
    assert.equal(findObjectionable(undefined), null);
    assert.equal(findObjectionable(42), null);
  });

  it('answers the same however often and about however many names it is asked', () => {
    const names = Array.from({ length: 2500 }, (_, n) => `Channel ${n + 2000}`);
    for (let round = 0; round < 2; round++) {
      assert.deepEqual(names.filter(isObjectionable), []);
      for (const text of ['HURENSOHNE', `${'a '.repeat(300)}fuck`]) assert.equal(isObjectionable(text), true);
    }
  });

  // Every sign-in and every channel asks for it, so it is remembered by the text.
  it('keeps no name in memory once an account is deleted', (t) => {
    const read = t.mock.method(String.prototype, 'normalize');
    const looksAgain = () => {
      const before = read.mock.callCount();
      assert.equal(isObjectionable('Person Who Leaves'), false);
      return read.mock.callCount() > before;
    };
    assert.deepEqual([looksAgain(), looksAgain()], [true, false]);
    forgetNames();
    assert.deepEqual([looksAgain(), looksAgain()], [true, false]);
  });

  describe('publicName', () => {
    it('shows an ordinary account name', () => {
      assert.equal(publicName({ id: 'u1', name: 'Ada Lovelace' }), 'Ada Lovelace');
    });

    it('hides an account name that is objectionable', () => {
      assert.equal(publicName({ id: 'u1', name: 'Fuck Face' }), null);
    });

    it('keeps the name the server made for a guest', () => {
      assert.equal(publicName({ id: 'guest:x', name: 'Guest AB12', isGuest: true }), 'Guest AB12');
    });

    it('has no name for nobody', () => {
      assert.equal(publicName(null), null);
    });
  });
});
