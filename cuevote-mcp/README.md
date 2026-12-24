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
| **Read-only ops** — `list_rooms`, `get_room`, `find_user`, `platform_stats`, `db_health` | stdio | read access to `cuevote.db` (defaults to the sibling server DB) |
| **Live ops / moderation** — `list_active_rooms`, `get_live_room`, `skip_track`, `ban_video`, `approve_suggestion`, `delete_room`, `gdpr_delete_user`, `run_maintenance`, … | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **Reports and bans** — `list_reports`, `get_report`, `resolve_report`, `dismiss_unverified_reports`, `ban_user`, `unban_user`, `list_bans`, `list_ban_markers`, `lift_ban_marker` | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
| **Data requests** — `find_accounts_by_email` | stdio | server admin API + `CUEVOTE_ADMIN_TOKEN` |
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
`mcp.cuevote.com`. Stand it up with **`DEPLOYMENT.md` §9** — the public exposure
is gated on the YouTube quota review. Users then add
`https://mcp.cuevote.com/mcp` to their MCP client and sign in.

## Security notes

- The server admin API binds to `127.0.0.1` and requires `ADMIN_TOKEN`. Never
  proxy it publicly.
- The public DJ endpoint exposes **DJ tools only** (no ops/admin), is
  OAuth-protected, and acts strictly as the authenticated user (owner actions
  stay server-enforced). Set `CUEVOTE_HTTP_ALLOWED_HOSTS` and keep
  `CUEVOTE_OAUTH_DEV_USER` empty in production.
- Email (PII) is returned only by the explicit user/GDPR tools, never in lists.
- `find_accounts_by_email` answers a request about a person's data (access,
  deletion): every account an address belongs to, as account id, sign-in
  providers and what matched, `sign-in` (a keyed hash of the address the
  provider reported at the last sign-in, so an Apple account that holds a
  placeholder is found too) or `account` (the address the account holds). It
  sends the address in a request body, never in a URL, and never prints, logs
  or audits it. Several accounts can belong to different people: confirm which
  are the person's before `gdpr_delete_user`. Accounts are never joined by
  address.
- Destructive tools require `confirm: true` and are written to the audit log.
- Reports carry text other people wrote (channel names, titles, display names,
  notes). The report tools print it as JSON strings under a notice that it is
  data, but a model that reads it can still be steered by it. Keep a human
  decision in front of `ban_user`: an `ask` permission rule for it in the
  client is the simplest way. Who sent a report never leaves the server.
- The report and ban tools name people by pseudonyms the server derives with
  a key of its own: a reporter as `R-…`, the person a report or ban is about as
  `P-…` (with their shown name). Each stays the same across reports, so you see
  who keeps reporting or being reported without an account id. A note is
  printed only by `get_report`; anything shaped like an email address is taken
  out of all user text. `ban_user` takes a `reportId` (or a `userId`);
  `unban_user` takes the `P-…` that `list_bans` shows (or a `userId`).
- `list_reports` shows open reports of accounts at least a week old first and
  pages with `limit` and `offset`. The server keeps at most 2000 open reports
  from guests and new accounts and refuses more; after a flood,
  `dismiss_unverified_reports` (`confirm: true`, audit-logged) closes them all.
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
