// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Tickets for the share target of the apps. Somebody in a channel taps Share
// in another app, chooses CueVote, and the video goes into that channel. The
// phone has no open socket then: CueVote is in the background, and on an
// iPhone the share target is a program of its own that knows no sign-in.
//
// So the page asks for a ticket while it shows the channel (GET_SHARE_TICKET)
// and hands it to the app. Whoever holds it can do one thing: suggest videos
// into this channel as this person, for twelve hours at most. It opens no
// session and shows nothing of the account or the channel.
//
// They live in memory only. After a restart the page gets a new one as soon as
// it is back in its channel.

const crypto = require('node:crypto');
const guest = require('./guest');

const TTL_MS = 12 * 60 * 60 * 1000;
// Far more than people with the app in a channel at one time. Should it ever
// be reached, the oldest ticket goes: its holder opens the app once more.
const MAX_TICKETS = 50000;
const PRUNE_MS = 60 * 1000;

// ticket -> its holder, in the order of their expiry
const tickets = new Map();
// person and channel -> ticket
const issued = new Map();
let prunedAt = 0;

const keyOf = (userId, roomId) => JSON.stringify([userId, roomId]);

function drop(ticket) {
  const holder = tickets.get(ticket);
  if (!holder) return;
  tickets.delete(ticket);
  issued.delete(keyOf(holder.user.id, holder.roomId));
}

function prune(now) {
  if (now - prunedAt < PRUNE_MS) return;
  prunedAt = now;
  for (const [ticket, { expiresAt }] of tickets) {
    if (expiresAt > now) return;
    drop(ticket);
  }
}

/**
 * The ticket for whoever this socket speaks for, in the channel it is in:
 * { ticket, expiresAt }. A person has one per channel, so that the phone and
 * the tablet do not take it from each other. Asking again starts its time anew
 * and takes over what the socket accepted since.
 */
function issue(ws) {
  const now = Date.now();
  prune(now);
  const key = keyOf(ws.user.id, ws.roomId);
  const before = find(issued.get(key));
  const ticket = before ? issued.get(key) : crypto.randomBytes(32).toString('base64url');
  drop(ticket);
  if (tickets.size >= MAX_TICKETS) drop(tickets.keys().next().value);
  const holder = {
    // An account is read again whenever its ticket is used: it may have another
    // name by then, or be gone. Its address and the rest have no place here.
    user: guest.hasAccount(ws) ? { id: ws.user.id, created_at: ws.user.created_at } : ws.user,
    roomId: ws.roomId,
    // The rules a guest accepted count for the socket (moderation.acceptTerms).
    caps: ws.caps,
    termsVersion: ws.termsVersion,
    termsFor: ws.termsFor,
    lastSuggestionTime: before?.lastSuggestionTime ?? null,
    expiresAt: now + TTL_MS,
  };
  tickets.set(ticket, holder);
  issued.set(key, ticket);
  return { ticket, expiresAt: holder.expiresAt };
}

/** Who holds a ticket and for which channel, or null once it has ended. */
function find(ticket) {
  const holder = tickets.get(ticket);
  if (!holder) return null;
  if (holder.expiresAt > Date.now()) return holder;
  drop(ticket);
  return null;
}

/** The account was deleted, or Apple ended its sessions (gdpr.js). */
function forgetUser(userId) {
  for (const [ticket, { user }] of tickets) {
    if (user.id === userId) drop(ticket);
  }
}

module.exports = { issue, find, drop, forgetUser, TTL_MS, MAX_TICKETS };
