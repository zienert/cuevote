// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The links in a text that somebody typed, pasted or shared from another app.

// A YouTube link to one video, wherever in the text it stands.
const YOUTUBE_VIDEO = /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/;

// An address up to the next space, and what a sentence puts right behind one.
const ADDRESS = /\bhttps?:\/\/[^\s<>"]+/i;
const AFTER_ADDRESS = /[.,;:!?)\]}'»“”]+$/;

/** The id of the YouTube video a text links to, or null. */
function youTubeVideoIn(text) {
  return YOUTUBE_VIDEO.exec(text)?.[1] ?? null;
}

/** The first web address in a text, or null. */
function addressIn(text) {
  return ADDRESS.exec(text)?.[0].replace(AFTER_ADDRESS, '') ?? null;
}

module.exports = { addressIn, youTubeVideoIn };
