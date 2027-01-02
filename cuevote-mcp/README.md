<!--
SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
Copyright (c) 2026 Julian Zienert
-->

# cuevote-mcp

MCP (Model Context Protocol) server for **CueVote**. It runs in **two modes**:

- **stdio — ops console** (`dist/index.js`): for the operator. Read-only insight
  (rooms, users, history, stats) + live moderation (skip, ban, approve, delete,
  GDPR). Runs on the server, driven over SSH from your machine. Architecture: [DESIGN.md](DESIGN.md).
- **HTTP — public AI DJ** (`dist/http.js`): a hosted, OAuth-protected remote MCP
  so **any CueVote user** can connect an AI assistant and control CueVote *as
  themselves* (suggest, vote, now-playing, skip own rooms). Architecture:
  **[DESIGN-remote-dj.md](DESIGN-remote-dj.md)**; deployment: `DEPLOYMENT.md` §9.

Every tool group activates only when its configuration is present — you can run a
pure read-only console without ever touching the live server.

## Tools (gated by configuration)

| Group | Mode | Needs |
|---|---|---|
| **Read-only ops** — `list_rooms`, `get_room`, `get_room_history`, `platform_stats`, `db_health` | stdio | read access to `cuevote.db` (defaults to the sibling server DB) |
| **Live ops / moderation** — `list_active_rooms`, `get_live_room`, `skip_track`, `ban_video`, `approve_suggestion`, `delete_room`, `gdpr_delete_user`, `run_maintenance`, … | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **Reports and bans** — `list_reports`, `get_report`, `resolve_report`, `dismiss_unverified_reports`, `ban_user`, `unban_user`, `list_bans`, `list_ban_markers`, `lift_ban_marker` | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **One channel** — `unlist_channel`, `relist_channel`, `close_channel`, `reopen_channel`, `stop_programme` | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **One video in every channel** — `block_video`, `unblock_video`, `list_blocked_videos` | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **AI DJ** — `cv_list_rooms`, `cv_join_room`, `cv_now_playing`, `cv_get_queue`, `cv_suggest`, `cv_vote`, `cv_skip`, `cv_play_pause` | stdio (single-user via session token) **or** HTTP (multi-user via OAuth) | a `CUEVOTE_SESSION_TOKEN`, or the public OAuth deploy |

## Install & build

```bash
cd cuevote-mcp
npm install
npm run build
```

## Quick start on the server (both tiers, ~2 commands)

On the host that runs `cuevote-server`, from the repo root:

```bash
./setup-mcp.sh
```

It builds the MCP, enables the admin API (generates `ADMIN_TOKEN` and restarts the
server once), sets the admin keys in `cuevote-mcp/.env` (every other line there
stays), verifies the admin health endpoint, and prints the one line to run on
your Mac — typically:

```bash
claude mcp add cuevote -- ssh -T <user>@cuevote.com node /abs/path/cuevote-mcp/dist/index.js
```

Read-only **and** live-ops are then both active. Deploys rebuild and restart the
MCP through `update_server.sh`, so there is no need to re-run the script; doing
so is safe, as it changes only its own keys in `cuevote-mcp/.env`.

## Configure (manual / local)

The MCP **auto-loads a `.env` placed next to the package** (regardless of cwd, so
it works when launched over SSH). Copy `.env.example`, or pass the same vars via
your MCP client config. The only one needed for read-only use is `CUEVOTE_DB_PATH`
— and it already defaults to the sibling `../cuevote-server/cuevote.db`.

Run `cuevote_diagnostics` first — it reports which capabilities are wired up
without printing any secrets.

### Claude Desktop / Claude Code (stdio)

```jsonc
{
  "mcpServers": {
    "cuevote": {
      "command": "node",
      "args": ["/absolute/path/to/cuevote-mcp/dist/index.js"],
      "env": {
        "CUEVOTE_DB_PATH": "/absolute/path/to/cuevote-server/cuevote.db",
        "CUEVOTE_ADMIN_TOKEN": "…only for live ops…",
        "CUEVOTE_SESSION_TOKEN": "…only for DJ tools…"
      }
    }
  }
}
```

For live ops the MCP process must run **on the server host** (so it can reach the
localhost-only admin API and the DB file). The recommended setup is to launch it
over `ssh` as a stdio command from your dev machine.

## Public AI DJ (HTTP + OAuth)

`dist/http.js` is the **public** remote MCP: it exposes **only** the `cv_*` DJ
tools (never the ops/admin tools), authenticates each user via OAuth 2.1
("Connect with CueVote" → Google login on the `/connect-ai` consent page), and
acts as that user. It binds localhost and sits behind nginx + Cloudflare at
`mcp.cuevote.com`. Stand it up with **`DEPLOYMENT.md` §9**. It is **switched off**
unless `CUEVOTE_PUBLIC_DJ=on`: YouTube's policies forbid an API service of one's own
for its data (III.I.15), and only YouTube can say whether this is one. Once it has
agreed in writing and the switch is on, users add `https://mcp.cuevote.com/mcp` to
their MCP client and sign in.

## Security notes

- The server admin API binds to `127.0.0.1` and requires `ADMIN_TOKEN`. Never
  proxy it publicly.
- The public DJ endpoint exposes **DJ tools only** (no ops/admin), is
  OAuth-protected, and acts strictly as the authenticated user (owner actions
  stay server-enforced). Set `CUEVOTE_HTTP_ALLOWED_HOSTS` and keep
  `CUEVOTE_OAUTH_DEV_USER` empty in production.
- What a tool prints goes to the provider of the AI that runs it. So the
  operator tools name nobody: no names, no Google ids, no mail addresses, and
  nothing people wrote in a report. Channels and videos appear by id (a
  channel's id begins with its name in short), people under a pseudonym. The
  rest is on the server: `node scripts/operator.js` in `cuevote-server`
  (section 10 of `DEPLOYMENT.md`).
- Destructive tools require `confirm: true` and are written to the audit log.
- Channel ids and the titles in a live channel are still text that other people
  chose, and a model that reads them can be steered by them. Keep a human
  decision in front of `ban_user`: an `ask` permission rule for it in the
  client is the simplest way. Who sent a report never leaves the server.
- The pseudonyms come from the server, with a key of its own: a reporter is
  `R-…`, the person a report or ban is about `P-…`. Each stays the same across
  reports, so you see who keeps reporting or being reported. `ban_user` takes a
  `reportId` or a `P-…`, `unban_user` and `gdpr_delete_user` take a `P-…`, and
  none takes an account id. For somebody who writes from their mail address,
  `node scripts/operator.js account` prints it.
- Your own notes on a ban or a decision are printed again, without anything
  shaped like a mail address. Write no names into them.
- `list_reports` shows open reports of accounts at least a week old first and
  pages with `limit` and `offset`. The server keeps at most 2000 open reports
  from guests and new accounts and refuses more; after a flood,
  `dismiss_unverified_reports` (`confirm: true`, audit-logged) closes them all.
- `unlist_channel` takes one channel out of the lobby, `close_channel`
  (`confirm: true`) closes it for everybody. Both take one of the reasons of a
  report, delete nothing and have their way back. The app does not tell the
  owner about them: you do, with the mail that `scripts/operator.js` prints on
  the server (section 10 of `DEPLOYMENT.md`).
- `stop_programme` (`confirm: true`) ends the programme of a channel, the videos
  its host planned for a set time. It has no way back, and the host can plan the
  next one. `get_live_room` shows the videos of a programme, not its name.
- `block_video` (`confirm: true`) keeps one video or song out of every channel,
  by its link or id and for one of the reasons of a report. The answer names the
  accounts that had it in a queue, a programme or a report, by pseudonym, for
  the mail to them. `unblock_video` allows it again. A copy of it has an id of
  its own. `ban_video` is the host's ban, for one channel.
- When someone deletes their account, open reports about them stay until you
  decide them, at most 30 days. `gdpr_delete_user` says how many.
- A ban outlives the deletion of the banned account as a marker: a keyed hash
  of the sign-in identity, which bans the next account of that identity again
  and ends after two years. A ban set after the deletion, from a report that
  is still open, is kept the same way. `list_ban_markers` shows them;
  `lift_ban_marker` (`confirm: true`, audit-logged) ends one at once.
- The audit log also records the OAuth lifecycle of the public DJ server:
  `oauth_client_registered`, `oauth_consent_requested`, `oauth_consent_granted`,
  `oauth_consent_failed`, `oauth_token_issued`, `oauth_token_revoked`,
  `oauth_grant_ended`, `oauth_finalize_rejected`, and `oauth_dev_bypass`. Client
  registration is open and the client/token stores are in-memory, so without
  this log a restart leaves no way to tell which clients were ever registered.
  Tokens themselves are never logged — only a 12-char SHA-256 prefix, enough to
  tie an issue to its revocation. `oauth_grant_ended` means the account that
  approved the client is gone (or was deleted and made again): every key of
  that approval ends.
- The audit log names accounts only by a keyed reference (`acct:` and 16 hex
  characters), never by id; an `email` field is written as `[removed]`.
  `audit()` does this for every entry, and at start it rewrites entries an
  older version wrote with plain ids. The key is `CUEVOTE_AUDIT_KEY`, or else
  `<log>.key` next to the log, made once with mode 0600. It is never logged.
  Keep it with the log: without it the references still hide the account, but
  you can no longer find a known account's entries. To find them, print its
  reference from `cuevote-mcp/` with the same environment:
  `node --input-type=module -e "const m = await import('./dist/audit.js'); console.log(m.accountRef(process.argv[1]))" '<account id>'`.
- The audit log keeps entries for at most a year. It starts a new file each
  month and at `CUEVOTE_AUDIT_MAX_BYTES` (default 10 MB), keeps at most
  `CUEVOTE_AUDIT_KEEP` old files (default 13), and deletes an old file once its
  first entry is a year old, whatever these are set to. A daily check covers a
  server that writes nothing for months.
- All code is PolyForm Noncommercial licensed, like the rest of CueVote.
