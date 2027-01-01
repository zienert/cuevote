// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { addressIn, youTubeVideoIn } = require('../links');

const ID = 'dQw4w9WgXcQ';

describe('links in a text', () => {
  it('finds the YouTube video in what its apps and pages hand over', () => {
    for (const text of [
      `https://youtu.be/${ID}?si=AbCdEfGhIjKlMnOp`,
      `https://www.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com/watch?list=PL1234567890&v=${ID}&index=2`,
      `https://m.youtube.com/watch?v=${ID}&feature=share`,
      `https://music.youtube.com/watch?v=${ID}&si=AbCdEfGh`,
      `https://youtube.com/shorts/${ID}?feature=share`,
      `https://www.youtube.com/live/${ID}`,
      `https://www.youtube.com/embed/${ID}`,
      `Watch this: https://youtu.be/${ID} and tell me`,
      `A title\nhttps://youtu.be/${ID}`,
      `youtu.be/${ID}`,
    ]) assert.equal(youTubeVideoIn(text), ID, text);
  });

  it('finds none where there is none', () => {
    for (const text of [
      '', 'youtube', 'never gonna give you up', 'https://www.youtube.com/@somebody',
      'https://www.youtube.com/playlist?list=PL1234567890', 'https://www.tiktok.com/@somebody/video/7725553944243522846',
    ]) assert.equal(youTubeVideoIn(text), null, text);
  });

  it('takes an address out of its sentence', () => {
    const tiktok = 'https://www.tiktok.com/@somebody/video/7725553944243522846?is_from_webapp=1';
    for (const text of [tiktok, `Look: ${tiktok}`, `${tiktok}.`, `(${tiktok})`, `„${tiktok}“`, `${tiktok}\nsent from my phone`]) {
      assert.equal(addressIn(text), tiktok, text);
    }
    assert.equal(addressIn('HTTPS://EXAMPLE.COM/A'), 'HTTPS://EXAMPLE.COM/A');
  });

  it('takes a title for no address', () => {
    for (const text of ['', 'AC/DC', 'will.i.am', 'P.O.D. - Alive', 'http', 'Mr.Big/Wild World', 'What is https?']) {
      assert.equal(addressIn(text), null, text);
    }
  });
});
