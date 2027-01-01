// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// POST /api/share { ticket, text }: a video shared with CueVote from another
// app goes into the channel its ticket is for (share-tickets.js). The apps send
// the shared text as it is. Which link in it counts is decided here, so a
// further source needs no new app.
//
// It takes the way of a suggestion from the page, with every rule of the
// channel (Room.handleSuggestSong). What the room would tell the page's socket
// becomes the answer:
//   200 { ok: true, code: 'queued' or 'waiting', title, channel }
//   401 { ok: false, code: 'void' }, the app opens and its page takes over
//   422 { ok: false, code: 'noLink' }
//   422 { ok: false, code: 'refused', reason, minutes }, `minutes` for a limit
//   429 { ok: false, code: 'tooSoon', retryAfter }
//   503 { ok: false, code: 'offline' } when the channel cannot be read just now

const { readBody } = require('./http-body');
const { addressIn, youTubeVideoIn } = require('./links');
const { SharePayload } = require('./schemas');
const shareTickets = require('./share-tickets');

const PATH = '/api/share';
// A thousand characters, each written as an escape, and the ticket.
const MAX_BODY = 8 * 1024;

// The person has something to do or to read on the page first: accept the
// rules, sign in, or see that they are banned.
const FOR_THE_PAGE = new Set(['NO_IDENTITY', 'LOGIN_REQUIRED', 'TERMS_REQUIRED', 'BANNED', 'IDENTITY_CHANGED']);

/**
 * @param {object} options
 * @param {object} options.db db.js
 * @param {Map} options.rooms the loaded rooms
 * @param {Function} options.wakeRoom loads a sleeping room by its id, or null
 * @param {object} options.logger
 * @returns {(req, res) => Promise<void>}
 */
function setup({ db, rooms, wakeRoom, logger }) {
  // The person as they are now, or null when the account is gone. An account
  // made anew under the same id is another one.
  function holderNow({ user }) {
    if (user.isGuest) return user;
    const account = db.getUser(user.id);
    return account && account.created_at === user.created_at ? account : null;
  }

  async function suggest(holder, link) {
    const user = holderNow(holder);
    if (!user || db.isRoomClosed(holder.roomId)) return { code: 'void' };
    const room = rooms.get(holder.roomId) || wakeRoom(holder.roomId);
    // A deleted channel stays loaded for a moment.
    if (!room || room.deleted || room.isShutOut(user.id)) return { code: 'void' };

    // Stands in for the page's socket, and keeps what the room tells it.
    const told = [];
    const sender = {
      user,
      roomId: room.id,
      readyState: 1,
      caps: holder.caps,
      termsVersion: holder.termsVersion,
      termsFor: holder.termsFor,
      // The pause between two suggestions holds from one share to the next.
      get lastSuggestionTime() { return holder.lastSuggestionTime; },
      set lastSuggestionTime(time) { holder.lastSuggestionTime = time; },
      send: (message) => told.push(JSON.parse(message)),
    };
    const track = await room.handleSuggestSong(sender, { query: link });
    const answer = told.at(-1);
    if (track) return { code: answer.type === 'success' ? 'queued' : 'waiting', title: track.title, channel: room.name };
    // Nothing was said when the channel was deleted or the person removed from
    // it during the lookup.
    if (!answer || FOR_THE_PAGE.has(answer.code)) return { code: 'void' };
    if (answer.code === 'LINK_NOT_SUPPORTED') return { code: 'noLink' };
    if (answer.code === 'SUGGESTED_TOO_SOON') return { code: 'tooSoon', retryAfter: answer.retryAfter };
    return { code: 'refused', reason: answer.code, minutes: answer.minutes };
  }

  const STATUS = { queued: 200, waiting: 200, void: 401, noLink: 422, refused: 422, tooSoon: 429, offline: 503 };

  return async function handle(req, res) {
    const reply = (status, body, headers = {}) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (req.method !== 'POST') return reply(405, null, { Allow: 'POST' });

    const body = await readBody(req, MAX_BODY);
    if (body === null) return reply(413, null, { Connection: 'close' });
    let sent = null;
    try { sent = JSON.parse(body); } catch { /* refused below */ }
    const parsed = SharePayload.safeParse(sent);
    if (!parsed.success) return reply(400);

    const { ticket, text } = parsed.data;
    const holder = shareTickets.find(ticket);
    const videoId = youTubeVideoIn(text);
    const link = videoId ? `https://www.youtube.com/watch?v=${videoId}` : addressIn(text);
    let outcome;
    try {
      if (!holder) outcome = { code: 'void' };
      else if (!link) outcome = { code: 'noLink' };
      else outcome = await suggest(holder, link);
    } catch (err) {
      logger.error({ err }, '[Share] A shared video was not handled');
      outcome = { code: 'offline' };
    }
    if (outcome.code === 'void') shareTickets.drop(ticket);
    const status = STATUS[outcome.code];
    return reply(status, { ok: status === 200, ...outcome });
  };
}

module.exports = { setup, PATH };
