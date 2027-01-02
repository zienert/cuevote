// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { z } = require('zod');

// LOGIN carries one Google credential: an access token (web and iOS sign-in)
// or an ID token (the Android app's sign-in through Credential Manager).
const LoginPayload = z.union([
  z.object({ token: z.string().min(1).max(4096) }),
  z.object({ idToken: z.string().min(1).max(4096) }),
  // Sign in with Apple through the iOS app (apple-sign-in.js). Apple sends
  // the name only on the first sign-in, so it is optional.
  z.object({
    apple: z.object({
      identityToken: z.string().min(1).max(8192),
      authorizationCode: z.string().min(1).max(1024).optional(),
      nonce: z.string().min(16).max(128),
      givenName: z.string().max(100).optional(),
      familyName: z.string().max(100).optional(),
    }),
  }),
]);

const ResumeSessionPayload = z.object({
  token: z.string().min(1).max(256),
});

const LogoutPayload = z.object({
  token: z.string().min(1).max(256),
});

// bcrypt silently truncates the input at 72 bytes, so anything past
// that is ignored when hashing. Enforce 72 chars (≈72 bytes for ASCII
// pass-phrases, slightly less for multibyte UTF-8) in the schema so
// the limit is visible at validation time instead of being a surprise
// hidden inside bcrypt.compareSync.
const PASSWORD_MAX = 72;

const JoinRoomPayload = z.object({
  roomId: z.string().min(1).max(200),
  password: z.string().max(PASSWORD_MAX).optional(),
});

// Asked before joining: whether the first screen asks about YouTube.
const RoomProviderPayload = z.object({
  roomId: z.string().min(1).max(200),
});

// Older clients send a description, which is dropped: the server writes the
// line under a channel's name (index.js, hostLine).
const CreateRoomPayload = z.object({
  name: z.string().min(1).max(100),
  // Whether the lobby names the host: only if they say so.
  showHost: z.boolean().optional(),
  color: z.string().max(100).optional(),
  isPrivate: z.boolean().optional(),
  // Lobby builds already in browsers send null for a public room.
  password: z.string().max(PASSWORD_MAX).nullish(),
  captionsEnabled: z.boolean().optional(),
  languageFlag: z.string().max(50).optional(),
  provider: z.enum(['youtube', 'apple']).optional(),
});

const ListRoomsPayload = z.object({
  type: z.enum(['public', 'private', 'my_channels']).optional(),
  page: z.number().int().min(1).max(1000).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).optional();

const SuggestSongPayload = z.object({
  query: z.string().min(1).max(500),
  // Not the linked video, which YouTube shows only on its own site, but
  // another version of its song.
  otherVersion: z.boolean().optional(),
});

const VotePayload = z.object({
  trackId: z.string().min(1).max(100),
  voteType: z.enum(['up', 'down']),
});

const SeekToPayload = z.number().finite().nonnegative();

const UpdateSettingsPayload = z.object({
  suggestionsEnabled: z.boolean().optional(),
  musicOnly: z.boolean().optional(),
  maxDuration: z.number().int().min(0).max(86400).optional(),
  allowPrelisten: z.boolean().optional(),
  ownerBypass: z.boolean().optional(),
  maxQueueSize: z.number().int().min(0).max(1000).optional(),
  smartQueue: z.boolean().optional(),
  playlistViewMode: z.boolean().optional(),
  suggestionMode: z.enum(['auto', 'manual']).optional(),
  ownerPopups: z.boolean().optional(),
  duplicateCooldown: z.number().int().min(0).max(1000).optional(),
  ownerQueueBypass: z.boolean().optional(),
  votesEnabled: z.boolean().optional(),
  autoApproveKnown: z.boolean().optional(),
  autoRefill: z.boolean().optional(),
  captionsEnabled: z.boolean().optional(),
  requireLogin: z.boolean().optional(),
}).refine(obj => Object.keys(obj).length > 0, {
  message: 'At least one setting must be provided',
});

const TrackIdPayload = z.object({
  trackId: z.string().min(1).max(100),
});

const VideoIdPayload = z.object({
  videoId: z.string().min(1).max(50),
});

// videoId is the related-videos cache KEY, so its shape is a security property:
// a free-form string lets a caller pick which cache entry gets written. Pin it
// to the YouTube id format. title/artist are deliberately absent — the server
// resolves those itself (see Room.handleFetchSuggestions); anything the client
// still sends is stripped here.
const FetchSuggestionsPayload = z.object({
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
});

// A bare number is what older clients send; the object names the queue entry
// the duration belongs to, so a late report cannot land on the next track.
const DurationSeconds = z.number().finite().positive().max(86400);
const UpdateDurationPayload = z.union([
  DurationSeconds,
  // audible: the reporting player is not muted, so the room hears it.
  z.object({ duration: DurationSeconds, trackId: z.string().min(1).max(100), audible: z.boolean().optional() }),
]);

// The host's player reports why the current track failed: a YouTube IFrame
// error number, or a MusicKit error code in Apple rooms.
const PlaybackErrorPayload = z.object({
  videoId: z.string().min(1).max(50),
  errorCode: z.union([z.number().int(), z.string().max(60)]).optional(),
  // The queue entry that failed: the same song can be queued twice in a row.
  trackId: z.string().min(1).max(100).optional(),
  // Whether the failing player is one the room hears (not muted).
  audible: z.boolean().optional(),
});

const PlayPausePayload = z.boolean();

// What the owner's Apple player can do: play (playing, or ready and paused
// with the room), not (blocked: loading, signed out, waiting for a tap, an
// error), or stand by while another owner device plays.
//
// A playing player also says where it is: the seconds into the entry it
// plays (`trackId`), and the number of seeks of the room it has followed
// (`seeks`, the room's own count). The room's clock goes by that.
const ApplePlayerStatusPayload = z.object({
  state: z.enum(['playing', 'ready', 'blocked', 'standby']),
  position: z.number().finite().nonnegative().max(86400).optional(),
  trackId: z.string().min(1).max(100).optional(),
  seeks: z.number().int().nonnegative().optional(),
});

// The owner's Apple player cannot play the current music video (MusicKit JS
// plays none on Android) and asks for the song instead.
const ApplePlayAsSongPayload = z.object({
  videoId: z.string().min(1).max(50),
  trackId: z.string().min(1).max(100).optional(),
});

// The owner's whole programme, sent again after every change in the editor
// (programme.js). Points within a video are whole seconds; `end` null plays
// the video to its end. Times are ms since the epoch. `over`: the list of a
// block that is over, whose host has not set the next start: the block stays
// over. `keepsStart`: the host has set no start with this save, it has the one
// of the block it is for (Room.js handleProgrammeSave).
const ProgrammeSeconds = z.number().int().min(0).max(12 * 60 * 60);
// A programme's id. The editor picks a new one for each save, so that a stop
// or a delete can name the tab's own saves (Room.js isProgrammeTarget).
const ProgrammeId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

const ProgrammeSavePayload = z.object({
  id: ProgrammeId.optional(),
  title: z.string().max(60),
  startsAt: z.number().int().positive(),
  over: z.boolean().optional(),
  keepsStart: z.boolean().optional(),
  items: z.array(z.object({
    videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
    start: ProgrammeSeconds,
    end: ProgrammeSeconds.min(1).nullable(),
  })).max(100),
});

// A stop or a delete names the block it is meant for: the one the tab shows,
// and the tab's saves the room has not shown it yet (Room.js). A connection
// that died without closing takes some 25 saves before the client notices
// (useProgrammeSaves.js).
const ProgrammeTargetPayload = z.object({
  id: ProgrammeId.nullable().optional(),
  saves: z.array(ProgrammeId).max(50).optional(),
});

// A music video of the plan to find another version of.
const OtherVersionPayload = z.object({
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
});

// Remote DJ MCP: the web consent page sends this (over the user's authenticated
// socket) to approve an OAuth authorization. The server adds the user id and
// finalizes with the MCP server-to-server, so the finalize secret never reaches
// the browser.
const McpAuthorizePayload = z.object({
  handle: z.string().min(1).max(200),
  // What the consent page displayed. The MCP finalizes only if it matches the
  // authorization behind the handle.
  shownClient: z.string().max(1000).optional(),
  shownHost: z.string().max(300).optional(),
});

// A returning guest presents the token it was issued earlier; a first-time
// guest sends none and gets one back. 128 chars covers `<22-char id>.<43-char
// signature>` with room to spare.
const GuestSessionPayload = z.object({
  token: z.string().max(128).optional(),
}).optional();

// A report about a channel (by its id: from the lobby or from inside it), or
// about a queue entry or the person who suggested it (by the entry's id; the
// server looks up who that was, so a client never handles a person's id).
// The note is cut to 300 characters when stored; this only turns away a flood.
const REPORT_REASONS = ['illegal', 'hateful', 'sexual', 'violent', 'harassment', 'spam', 'other'];
const ReportPayload = z.union([
  z.object({
    kind: z.literal('room'),
    roomId: z.string().min(1).max(200),
    reason: z.enum(REPORT_REASONS),
    note: z.string().max(1000).optional(),
  }),
  z.object({
    kind: z.enum(['track', 'person']),
    trackId: z.string().min(1).max(100),
    reason: z.enum(REPORT_REASONS),
    note: z.string().max(1000).optional(),
  }),
]);

// A block list travels as sealed tokens (moderation.sealId), never as ids.
// A guest's device keeps its list and sends it after it has an identity; the
// name is what the device shows in its own list.
const SEALED_TOKEN_MAX = 200;
const UnblockPayload = z.object({
  token: z.string().min(1).max(SEALED_TOKEN_MAX),
});
const BlocksSyncPayload = z.object({
  items: z.array(z.object({
    token: z.string().min(1).max(SEALED_TOKEN_MAX),
    name: z.string().max(200).nullish(),
  })).max(300),
});

// An owner lifts a removal by the id of its row in their own list.
const RemovalIdPayload = z.object({
  removalId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

// A browser allowed YouTube or Apple, or took that back (migrations/020).
const ConsentPayload = z.object({
  id: z.string().uuid(),
  to: z.enum(['youtube', 'apple']),
  version: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  // In seconds before this message. A device's clock can be wrong, and our
  // server was perhaps away at that moment.
  givenAgo: z.number().int().nonnegative(),
  withdrawnAgo: z.number().int().nonnegative().optional(),
});

// The version of the terms the person was shown (moderation.TERMS_VERSION).
const AcceptTermsPayload = z.object({
  version: z.number().int().positive().max(1000),
});

const WebSocketMessage = z.object({
  type: z.string().min(1).max(50),
  payload: z.any().optional(),
  msgId: z.string().max(100).optional(),
});

module.exports = {
  LoginPayload,
  ResumeSessionPayload,
  LogoutPayload,
  JoinRoomPayload,
  RoomProviderPayload,
  CreateRoomPayload,
  ListRoomsPayload,
  SuggestSongPayload,
  VotePayload,
  SeekToPayload,
  UpdateSettingsPayload,
  TrackIdPayload,
  VideoIdPayload,
  FetchSuggestionsPayload,
  UpdateDurationPayload,
  PlaybackErrorPayload,
  ApplePlayerStatusPayload,
  ApplePlayAsSongPayload,
  PlayPausePayload,
  ProgrammeSavePayload,
  ProgrammeTargetPayload,
  OtherVersionPayload,
  McpAuthorizePayload,
  GuestSessionPayload,
  ReportPayload,
  UnblockPayload,
  BlocksSyncPayload,
  RemovalIdPayload,
  AcceptTermsPayload,
  ConsentPayload,
  WebSocketMessage,
};
