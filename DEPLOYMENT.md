# CueVote Deployment Guide

This guide details the steps to set up CueVote on a fresh Debian server.

## 1. System Requirements & Dependencies

Run the following commands as `root` or with `sudo`.

### Update System
```bash
sudo apt update && sudo apt upgrade -y
```

### Install Core Dependencies
Use `curl` to set up the Node.js 20 repository (Debian 12/Bookworm example):
```bash
sudo apt install -y curl git build-essential python3 nginx
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

### Install Process Manager
Install PM2 to keep the server running.
```bash
sudo npm install -g pm2
```

## 2. Project Setup

If using `/var/www`, use `sudo` to clone and then fix permissions:

```bash
# Clone directly to /var/www/cuevote
sudo git clone https://github.com/zienert/cuevote.git /var/www/cuevote

# Fix permissions so you own it
sudo chown -R $USER:$USER /var/www/cuevote

# Enter directory
cd /var/www/cuevote
```



## 3. Backend Setup (cuevote-server)

```bash
cd cuevote-server
npm install
```

### Environment Configuration
Create a `.env` file **inside the `cuevote-server` directory** (`nano .env`):
```ini
PORT=8080
YOUTUBE_API_KEY=your_actual_youtube_api_key
GOOGLE_CLIENT_ID=your_actual_google_client_id_web
GOOGLE_IOS_CLIENT_ID=your_actual_google_client_id_ios
ALLOWED_ORIGINS=https://cuevote.com,https://www.cuevote.com
URL=https://cuevote.com
NODE_ENV=production
# Optional Configuration
ACTIVE_CHANNEL_DAYS=60
# LOG_LEVEL=info
#
# Google ID tokens from the apps must carry a one-time nonce from this server.
# Set a date only if pages that sign in with the web client's own ID tokens
# without a nonce are still open somewhere: until that date such tokens are
# accepted, after it they are refused. Unset: refused from now on.
# GOOGLE_WEB_NONCE_REQUIRED_FROM=2027-02-01
#
# The YouTube Data API quota per day; YouTube resets it at midnight Pacific
# Time. Searches have a pot of their own (default 100 calls a day); every other
# call shares the daily units (default 10000, a metadata lookup costs 1).
# Searches stop when their pot is spent; links and playback checks keep
# working until the daily units are spent as well. Set these only if Google
# granted the project more.
# YOUTUBE_SEARCH_DAILY_CALLS=100
# YOUTUBE_DAILY_UNITS=10000
#
# Signing secret for guest identities (people who vote without an account).
# Optional: when unset the server generates one on first start and keeps it in
# the database, which is correct for a single instance. Set it explicitly if you
# run more than one server process, or you want guest identities to survive a
# database restore — a changed secret signs every existing guest out. Minimum
# 32 characters; shorter values are ignored with a warning.
# GUEST_TOKEN_SECRET=generate_a_long_random_secret
#
# Admin API for the cuevote-mcp ops server (Phase 1b). Disabled unless
# ADMIN_TOKEN is set. Binds to 127.0.0.1 only — do NOT expose this port via
# nginx or any public reverse proxy.
# ADMIN_TOKEN=generate_a_long_random_secret
# ADMIN_PORT=8081
# ADMIN_HOST=127.0.0.1
#
# Report notification. Set it at the release and try it out (section 10,
# "Reports need somebody who hears of them"): while it is unset, the server
# tells nobody that a report came in. A new report sends one POST
# with JSON {event: "report", id, kind, reason, openReports, hiddenFromLobby,
# text}. When somebody reports the same thing again as breaking the law, that
# reason takes the place of their first one, and the message has it as
# "replaces". At most one message a minute: reports that arrive within that
# minute are sent together as {event: "reports", count, hiddenFromLobby, text},
# with nowIllegal for how many earlier ones now say that it breaks the law. When
# 2000 reports of guests and new accounts are open, the server refuses more of
# them and says so at most once an hour, unless your decisions cleared half of
# them since: as {event: "reports_full", openUnverified, text}, or as
# reportsFull: true in the message about reports that wait too. A restart
# drops what is still waiting, and a call that fails is logged, not repeated.
# list_reports has every report the app confirmed. No names, ids, notes or
# channel names. Works with Slack-style incoming webhooks (they read "text").
# http or https only; redirects are refused. The URL itself is a secret: keep
# it out of logs and the repo.
# REPORT_WEBHOOK_URL=https://hooks.example.com/your-secret-path
#
# Public remote DJ MCP (cuevote-mcp/DESIGN-remote-dj.md). MCP_SESSION_SECRET
# enables the localhost internal "mint a WS session for a user" route used by
# the OAuth-authenticated DJ service. Leave unset until you deploy that service.
# MCP_SESSION_SECRET=generate_a_long_random_secret
# MCP_SESSION_TTL=3600
# CUEVOTE_OAUTH_FINALIZE_SECRET=generate_a_long_random_secret  # = MCP value; enables the consent bridge
# MCP_INTERNAL_URL=http://127.0.0.1:8082                       # where the remote DJ MCP listens
#
# Apple Music (MusicKit on the Web). Off unless all three are set; while off,
# /api/apple-music/developer-token answers 404. Team ID (Membership) and Key ID
# (Keys) are the 10-character values from developer.apple.com. The key needs
# Media Services (MusicKit) enabled, can be downloaded only once, and belongs
# outside the repo, readable only by the server user (chmod 600). Tokens are
# signed for 24 hours and limited to ALLOWED_ORIGINS; the server's own catalog
# requests (guest suggestions) sign without an origin. See "Apple Music
# (optional)" in section 5.
# APPLE_MUSIC_TEAM_ID=ABCDE12345
# APPLE_MUSIC_KEY_ID=FGHIJ67890
# APPLE_MUSIC_PRIVATE_KEY_PATH=/etc/cuevote/AuthKey_FGHIJ67890.p8
#
# Sign in with Apple (iOS app). Required for every iOS release: without it the
# iOS app shows no sign-in at all, since App Review refuses an app whose only
# sign-in is Google (Guideline 4.8); people can still take part as guests. Off
# unless the first four are set; while off, the app shows no sign-in button and
# the server refuses Apple sign-ins. The web and Android clients do not use
# it. The key
# is a separate key with "Sign in with Apple" enabled (Keys), stored like the
# MusicKit key. APPLE_BUNDLE_ID is the iOS app's bundle ID; APPLE_SERVICES_ID
# only for a later sign-in on the website. Refresh tokens are stored encrypted
# with a key derived from this private key. After a key change, set
# APPLE_SIWA_PREVIOUS_KEY_PATH to the old key file until a start has moved the
# stored tokens to the new key ("Changing the Sign in with Apple key" in
# section 5). See "Sign in with Apple and universal links (required for the
# iOS app)" in section 5.
# APPLE_TEAM_ID=ABCDE12345
# APPLE_SIWA_KEY_ID=KLMNO12345
# APPLE_SIWA_PRIVATE_KEY_PATH=/etc/cuevote/AuthKey_KLMNO12345.p8
# APPLE_BUNDLE_ID=com.cuevote.app
# APPLE_SERVICES_ID=com.cuevote.web
# APPLE_SIWA_PREVIOUS_KEY_PATH=/etc/cuevote/AuthKey_PQRST67890.p8
```

The file holds keys, so only the server user may read it (the server does the
same for its database by itself):
```bash
chmod 600 .env
```

> **MCP ops server (optional):** rather than setting `ADMIN_TOKEN` by hand, run
> `./setup-mcp.sh` from the repo root after deploying — it generates the token,
> builds the MCP, sets the admin keys in `cuevote-mcp/.env` (every other line
> there stays), verifies the admin API, and prints the client command. Running
> it again is safe. See [cuevote-mcp/README.md](cuevote-mcp/README.md).

### Start Backend
```bash
pm2 start index.js --name cuevote-server
```

### Enable Auto-Start on Reboot
This is a **two-step process**. Skipping the second step means PM2 will NOT restart the server after a reboot.

```bash
# Step 1: Generate the systemd service command
pm2 startup systemd
```

PM2 will print a `sudo env PATH=... pm2 startup systemd -u <user> --hp /home/<user>` command. **Copy and run that exact command** — only this step actually creates the systemd service.

```bash
# Step 2: Save the current process list so it gets restored on boot
pm2 save
```

Verify the service is active:
```bash
systemctl status pm2-$USER
# Should show "active (running)"
```

### Configure Log Rotation

PM2 stores logs in `~/.pm2/logs/` and does **not** rotate them by default — over time they grow until the disk fills. Install `pm2-logrotate` and set sensible limits:

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 14
pm2 set pm2-logrotate:compress true
pm2 set pm2-logrotate:rotateInterval '0 0 * * *'   # daily at midnight
```

This keeps 14 rotated files of max 10 MB each, compressed. Aligned with the 14-day retention window stated in the Privacy Policy.

Verify the configuration:
```bash
pm2 conf pm2-logrotate   # should print the four values you just set
pm2 status               # should list pm2-logrotate as a module, status "online"
```

**If you are installing pm2-logrotate on a server that has been running for a while**, the existing log files will not be touched by the rotation policy and may already be huge. Check and truncate them safely (PM2 keeps writing into the same file descriptor, so this works without restart):

```bash
du -sh ~/.pm2/logs/cuevote-server-*
sudo truncate -s 0 ~/.pm2/logs/cuevote-server-out.log
sudo truncate -s 0 ~/.pm2/logs/cuevote-server-error.log
```

From the next rotation onwards, log files are bounded automatically.

> **The MCP audit log is separate.** `cuevote-mcp` writes `mcp-audit.log`
> directly rather than through PM2, so `pm2-logrotate` does not touch it. It
> rotates itself each month and at `CUEVOTE_AUDIT_MAX_BYTES` (default 10 MB),
> keeps at most `CUEVOTE_AUDIT_KEEP` old files (default 13), and deletes an old
> file once its first entry is a year old: no entry is kept longer than a year,
> as the privacy policy says. That year is also the longest record of which DJ
> clients were ever registered, since the registry itself is in-memory and
> empty after a restart. Accounts appear in it only as a keyed reference; the
> key is `CUEVOTE_AUDIT_KEY` or `mcp-audit.log.key` next to the log (mode 0600,
> made on first use). Keep that file where the log is; never copy it into the
> repo or a ticket. See `cuevote-mcp/README.md` (Security notes).

Nginx access logs are rotated automatically by the Debian default `logrotate` config (`/etc/logrotate.d/nginx`, daily, 14 days kept) — no extra setup needed.

## 4. Frontend Setup (cuevote-client)

```bash
cd ../cuevote-client
npm install
```

### Environment Configuration
Create a `.env` file **inside the `cuevote-client` directory** (`nano .env`):
```ini
VITE_GOOGLE_CLIENT_ID=your_google_client_id_here

# Legal & Contact Info (Optional - for Legal Page)
# If omitted, KVK/VAT sections will be hidden. A business sets the mode, too:
# without it the page shows none of the values below except the two addresses
# for contact and abuse.
VITE_LEGAL_MODE="commercial"
VITE_LEGAL_NAME="Your Official Name"
VITE_LEGAL_ADDRESS_LINE1="Street Address 123"
VITE_LEGAL_ADDRESS_LINE2="1000 AB Amsterdam"
VITE_LEGAL_EMAIL="privacy@cuevote.com"
# VITE_IMPRINT_EMAIL="hello@cuevote.com"
# VITE_ABUSE_EMAIL="abuse@cuevote.com"
# VITE_LEGAL_PHONE="+31 6 12345678"
# VITE_LEGAL_KVK="12345678"
# VITE_LEGAL_VAT="NL123456789B01"
```

### Build Client
```bash
npm run build
```
This creates a `dist` directory with the static files.

## 5. Nginx Configuration

Create a new configuration file:
```bash
sudo nano /etc/nginx/sites-available/cuevote
```

Paste the following configuration (replace `your-domain.com`):

```nginx
server {
    listen 80;
    # Replace with your actual domain. Both hosts: the iOS app's universal
    # links and ALLOWED_ORIGINS cover the apex and www, and Apple fetches the
    # association file from each without following a redirect.
    server_name your-domain.com www.your-domain.com;

    # Security: Point root to the built artifacts directory (dist)
    # ensuring source files are not exposed.
    root /var/www/cuevote/cuevote-client/dist;
    index index.html;

    # Security: Deny access to all hidden files (starting with .)
    # Exception: Allow .well-known (for SSL challenges)
    location ~ /\.(?!well-known) {
        deny all;
        access_log off;
        log_not_found off;
    }

    # Security headers
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    # HSTS: force HTTPS for the next 2 years incl. subdomains. preload is
    # the strongest signal to browsers; only enable once HTTPS is stable.
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains; preload" always;
    # CSP: lock script/connect/frame sources to first-party + the third
    # parties CueVote actually uses (Google OAuth, YouTube IFrame Player,
    # gstatic for the player JS). Tighten further once you can confirm
    # nothing inline survives the build. In the iOS app YouTube's player
    # comes from youtube-nocookie.com (PRIVACY_PLAYER in utils/youtubePlayer.js).
    # Apple Music channels (section 5, "Apple Music") add: MusicKit from
    # js-cdn.music.apple.com, the catalog API, cover art from *.mzstatic.com,
    # streams, licences and play reports from *.itunes.apple.com, and blob:
    # for the video element MusicKit feeds. Guests' previews play straight
    # from audio-ssl and video-ssl.itunes.apple.com, hence that host in
    # media-src. Checked against music videos and songs in Chrome on macOS
    # (Nov. 2026).
    add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com https://www.youtube.com https://www.gstatic.com https://js-cdn.music.apple.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com https://accounts.google.com; img-src 'self' data: https://*.ytimg.com https://*.googleusercontent.com https://*.mzstatic.com; media-src 'self' blob: https://*.itunes.apple.com; worker-src 'self' blob:; connect-src 'self' wss: https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://api.music.apple.com https://*.itunes.apple.com https://*.mzstatic.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'self'" always;
    # Permissions-Policy: deny everything CueVote does not use. QR
    # scanning runs in the native Android/iOS shells, not the web client.
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # Health check endpoint
    location /health {
        proxy_pass http://localhost:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # RFC 9116 security.txt — proxied to the Node app so `Expires` is computed
    # per request and never lapses. Exact match (=) so /.well-known/acme-challenge/
    # (Certbot HTTP-01 cert renewal) stays on the origin, untouched.
    location = /.well-known/security.txt {
        proxy_pass http://localhost:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # Universal links for the iOS app. Apple's CDN fetches this file from
    # both hosts in the app's entitlements (apex and www): HTTPS, no
    # redirect, JSON. Exact match, so /.well-known/acme-challenge/ stays as
    # it is. The file comes with the client build (public/.well-known/).
    # If www has a server block of its own that redirects to the apex, copy
    # this location (with the root line above) into that block, before its
    # redirect.
    location = /.well-known/apple-app-site-association {
        types { }
        default_type application/json;
        try_files $uri =404;
    }

    # Proxy WebSocket connections
    location /ws {
        proxy_pass http://localhost:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "Upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

Enable the site and restart Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/cuevote /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

### Connections for large events

Debian's `/etc/nginx/nginx.conf` allows 768 connections per worker process (`worker_connections` in `events {}`), and `worker_processes auto` starts one worker per CPU core. Every guest in a room holds two connections: the guest to nginx, and nginx to the server. The default therefore ends at about 380 guests per core at most, for all rooms together, and a venue with 500 guests in one Wi-Fi needs more. Raise the limit once:

```bash
sudo bash /var/www/cuevote/scripts/nginx-connections.sh
```

The script shows the current values and the number of CPU cores, keeps a copy of `nginx.conf`, and raises `worker_connections` to 8192 and `worker_rlimit_nofile` to 16384 or to twice the connections, whichever is more. A value that is higher already stays. It checks the result with `nginx -t` and reloads nginx; when the check fails, or the run stops before the check passed, it puts the copy back. Every run checks and reloads, so running it again after a failed reload is safe; a second run changes no file. `bash scripts/test-nginx-connections.sh` tests it on a copy, without root. The server process needs one open file per guest as well; the systemd unit that `pm2 startup` writes sets `LimitNOFILE=infinity`, and the script prints the limit it finds.

### Apple Music (optional)

Apple Music channels are a separate, free channel type: the host picks "Apple
Music" when creating a channel and plays music videos and songs in their own
browser with their own Apple Music subscription (MusicKit on the Web); guests
suggest through the server, which searches Apple's catalog in the host's
country. Without the setup below the lobby offers no Apple Music option, and
existing Apple Music channels refuse suggestions.

1. Copy the MusicKit key (`AuthKey_<KEY_ID>.p8`, Media Services) outside the
   repo, owned by the server user, `chmod 600`: `/etc/cuevote/` where you have
   root, otherwise the server user's `~/.config/cuevote/` (directory
   `chmod 700`).
2. Set `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and
   `APPLE_MUSIC_PRIVATE_KEY_PATH` (section 3). `ALLOWED_ORIGINS` must list
   both apex and `www`: browser tokens are only valid on those origins.
3. Forward the developer-token endpoint to Node inside the `server` block,
   next to `/health`:

```nginx
    # Apple Music developer token (MusicKit on the Web). Exact match, so
    # nothing else under /api/ reaches Node. 127.0.0.1: Node listens on IPv4.
    location = /api/apple-music/developer-token {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
```

4. Keep the Apple hosts in the CSP above, then `sudo nginx -t` and reload.
5. Restart the server and check:
   `curl -sI https://your-domain.com/api/apple-music/developer-token` answers
   `200` with `application/json` (`404` means the `APPLE_MUSIC_*` values are
   not all set; `text/html` means nginx answers with the app because the
   location from step 3 is missing), and the lobby shows "Music source" when
   creating a channel.

The CSP lists the Apple hosts even while Apple Music is off; nothing loads
from them then.

A channel needs a country (storefront) to search Apple's catalog. The host's
player reports the one of their Apple account; until it has, the server takes
the country of the owner's connection from Cloudflare's `CF-IPCountry` header
(Cloudflare: Network → IP Geolocation on; nginx passes the header on as it
is). Without that header a new Apple channel refuses suggestions until its
host has connected Apple Music on a computer once.

An Apple channel plays only while the owner's player can play: with no player
for 15 s it holds its position and waits (guests see that), and goes on when
the player is back. After deploying a new client, reload the host's tab.

### Sign in with Apple and universal links (required for the iOS app)

Set this up before any iOS release. The iOS app offers Sign in with Apple next
to Google only while the server has the `APPLE_*` values. Without them it
shows no sign-in at all, because App Review refuses an app whose only sign-in
is another company's (App Store Review Guideline 4.8); people can still take
part as guests. Universal links let the
app open channel links (`/room/<id>`) directly. The web and Android clients
work without any of this.

1. In Apple Developer: the App ID of the iOS app (`APPLE_BUNDLE_ID`) has the
   capabilities Sign in with Apple and Associated Domains. Create a key with
   Sign in with Apple enabled for that App ID (Keys) and download it once.
2. Copy the key like the MusicKit key (step 1 above) and set `APPLE_TEAM_ID`,
   `APPLE_SIWA_KEY_ID`, `APPLE_SIWA_PRIVATE_KEY_PATH` and `APPLE_BUNDLE_ID`
   (section 3). Restart the server: the log shows no `[Apple]` warning.
3. Add the `apple-app-site-association` location from the server block above.
   If the bundle ID or team changes, change `appIDs` in
   `cuevote-client/public/.well-known/apple-app-site-association` too.
4. Check both hosts:
   `curl -sI https://your-domain.com/.well-known/apple-app-site-association`
   and the same for `www.` answer `200` with `application/json`, no redirect.
   Apple's CDN caches the file; after a change,
   `https://app-site-association.cdn-apple.com/a/v1/your-domain.com` shows
   what Apple has.
5. Forward Apple's server-to-server notifications to Node inside the `server`
   block, next to `/health`:

```nginx
    # Sign in with Apple: Apple's server-to-server notifications (account
    # deleted at Apple, consent revoked, relay mail on or off). Exact match,
    # so nothing else under /api/ reaches Node. 127.0.0.1: Node listens on IPv4.
    location = /api/apple/server-notifications {
        client_max_body_size 64k;
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
```

   Cloudflare must let Apple's POST through: no challenge, Bot Fight Mode or
   rate limit on this path. `sudo nginx -t`, reload, and check:
   `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -d '{}' https://your-domain.com/api/apple/server-notifications`
   prints `400` (`404`: the `APPLE_*` values or the location are missing;
   `403` or a challenge page: Cloudflare blocks it).
6. In Apple Developer, Certificates, Identifiers & Profiles → Identifiers →
   the App ID of the iOS app → Sign in with Apple → Edit (Configure): set
   Server-to-Server Notification Endpoint to
   `https://your-domain.com/api/apple/server-notifications` (for CueVote:
   `https://cuevote.com/api/apple/server-notifications`) and save.
7. Same place → Services → Sign in with Apple for Email Communication →
   Configure → Email Sources: add the address, or the domain, that mail to
   account holders is sent from. Whoever hides their address gets a relay
   address of Apple, and Apple returns mail to it from any sender that is not
   listed there. The table shows whether the sender passes SPF.

Apple's notifications: `account-delete` (the person deleted their Apple
account) erases the CueVote account of that Apple ID as a deletion in the app
does; `consent-revoked` (they stopped using Sign in with Apple with CueVote)
ends every session of the account, also of an AI assistant they connected, and
drops its stored refresh token, and the account stays until they sign in again
or delete it; `email-disabled` and `email-enabled` store whether Apple forwards
mail to their private relay address. The log names the type and what was done,
never an id. Without the endpoint Apple cannot tell the server: an account
deleted at Apple stays in CueVote.

Deleting an account revokes its Apple refresh token at Apple: the token waits,
still encrypted, in the table `apple_revocations` and is tried at once. When
Apple does not confirm, it is tried again after 1 min, 5 min, 30 min, 2 h and
12 h, then daily, and at every start of the server. A try that fails 29 days or
more after the deletion is the last: the token goes, with an error in the log,
so none is kept longer than 30 days. The log says how many went through, and
warns when a deleted Apple account had no token to revoke (the app sent no
sign-in code, or Apple gave no token). While the `APPLE_*` values are missing,
nothing is revoked and every start warns how many tokens wait.

**Before an iOS release**, on the production server:

1. Steps 1 to 6 above are done, and the checks of steps 4 and 5 pass.
2. The start of the server logs no `[Apple]` warning or error.
3. On a device with the release build: Sign in with Apple works, and deleting
   that test account in the app logs `Revoked 1 Sign in with Apple token(s) of
   deleted accounts`.
4. The site's `Content-Security-Policy` lets the app's YouTube player in
   (section 10).

**Changing the Sign in with Apple key.** The stored refresh tokens are
encrypted with a key derived from the private key, so the server needs the old
key once to move them to the new one:

1. In Apple Developer, create a new key with Sign in with Apple enabled for the
   same App ID (Keys) and download it. Copy it next to the old one (step 2
   above); keep the old file.
2. Set `APPLE_SIWA_KEY_ID` and `APPLE_SIWA_PRIVATE_KEY_PATH` to the new key and
   `APPLE_SIWA_PREVIOUS_KEY_PATH` to the old key file (section 3). Restart the
   server.
3. The log says `Encrypted <n> stored Sign in with Apple token(s) again under
   the current key` (nothing when none were stored). A warning that tokens
   `open with neither` key means the previous key path names the wrong file:
   correct it and restart.
4. Remove `APPLE_SIWA_PREVIOUS_KEY_PATH`, restart, and delete the old key file.
   Revoke the old key in Apple Developer only after this step.

If the key was changed without `APPLE_SIWA_PREVIOUS_KEY_PATH`, every start
warns that tokens open with neither key, and deletions cannot revoke them.
They wait in `apple_revocations` (up to 30 days) and go through at the first
start with the old key set as previous key.

## 6. SSL Setup (Optional but Recommended)

install certbot:
```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com -d www.your-domain.com
```

## 7. Firewall Setup (UFW)

It is highly recommended to enable a firewall.

```bash
# Install UFW (Uncomplicated Firewall)
sudo apt install ufw

# 1. ALLOW SSH FIRST (Critical, otherwise you lock yourself out!)
sudo ufw allow ssh

# 2. Allow Web Traffic (HTTP & HTTPS)
sudo ufw allow "Nginx Full"

# 3. Enable Firewall
sudo ufw enable
```

Check status with:
```bash
sudo ufw status
```

> **Do not open 8080 (or 8081/8082).** The backend binds `0.0.0.0`, so the only
> thing keeping it behind nginx is the firewall. Reached directly, a client
> skips TLS, nginx's access log and everything Cloudflare filters.

## 8. Security Hardening (Recommended)

### Prevent Brute Force Attacks (Fail2Ban)
Even with a strong password, bots will attack port 22. Install `fail2ban` to automatically ban them after too many failed attempts.

```bash
sudo apt install fail2ban
sudo systemctl enable fail2ban
sudo systemctl start fail2ban
```
It works automatically out of the box for SSH.

### Automatic Security Updates (unattended-upgrades)
A server that never updates becomes vulnerable to known exploits within weeks. Install `unattended-upgrades` to apply security patches automatically.

```bash
sudo apt install -y unattended-upgrades
```

Enable the automatic schedule (daily check, daily install):
```bash
sudo tee /etc/apt/apt.conf.d/20auto-upgrades > /dev/null <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
```

The default policy in `/etc/apt/apt.conf.d/50unattended-upgrades` only installs from the `${distro_id}:${distro_codename}-security` archive — i.e. **security updates only**, no feature upgrades that could break Node.js, nginx, or PM2.

**Auto-reboot (enabled on the production VM since 2026-07).** A kernel update only becomes active after a reboot — a patched kernel on disk protects nothing while the old one keeps running. Since the whole boot chain recovers on its own (PM2 resurrects via its systemd unit, nginx is enabled), the production VM reboots itself at night, but only when an update requires it (`/var/run/reboot-required` exists). Configured via a drop-in so the packaged default file stays pristine. The same drop-in also widens the allowed origins to NodeSource, whose Release metadata has a broken `Origin` field — match by `site` instead:

```bash
sudo tee /etc/apt/apt.conf.d/52unattended-upgrades-local > /dev/null <<'EOF'
Unattended-Upgrade::Origins-Pattern:: "site=deb.nodesource.com";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
```

If you prefer never rebooting unattended, leave the two reboot lines out — but then check for `/var/run/reboot-required` regularly.

Verify the configuration with a dry run:
```bash
sudo unattended-upgrade --dry-run --debug
```

Check what was actually upgraded later:
```bash
cat /var/log/unattended-upgrades/unattended-upgrades.log
```

### Keeping npm Dependencies Patched

`unattended-upgrades` only covers **apt packages**. The app's npm dependencies are pinned by `package-lock.json`, and `npm ci` (used by `update_server.sh`) installs exactly those pinned versions — a deploy never bumps anything by itself. That is deliberate (reproducible builds), but it means a known vulnerability in a dependency stays on the server until someone acts:

```bash
# check (run in cuevote-server/, cuevote-client/ and cuevote-mcp/)
npm audit --omit=dev

# fix within semver ranges, then prove the project still passes
npm audit fix && npm ci

# then, per project:
npm run build              # cuevote-client
npm run lint && npm test   # cuevote-server (it has no build step)
npm test && npm run build  # cuevote-mcp
```

Commit the resulting `package-lock.json`, merge, then deploy with `bash update_server.sh` as usual. Run the audit on a schedule (monthly works), and keep Dependabot alerts and Dependabot security updates enabled on the repository (Settings → Code security), so new advisories reach you instead of waiting to be discovered. `.github/dependabot.yml` points Dependabot at all three npm projects and limits it to security updates.

### Use SSH Keys (Best Practice)
For maximum security, disable password login entirely and use SSH keys.
1. Generate a key on your local machine: `ssh-keygen -t ed25519`
2. Copy it to server: `ssh-copy-id user@your-server-ip`
3. Once verified working, disable `PasswordAuthentication` in `/etc/ssh/sshd_config`.

## 9. Remote DJ MCP — public OAuth service (optional)

The **public** "AI DJ" endpoint (`cuevote-mcp/src/http.ts`, served at
`mcp.cuevote.com`) lets any CueVote user connect an AI assistant via OAuth. See
`cuevote-mcp/DESIGN-remote-dj.md`. This is **separate** from the stdio ops MCP.

> ⚠️ **Switched off until YouTube has agreed.** YouTube's Developer Policies
> (III.I.15) forbid an API service of one's own for its data. Whether an
> assistant that reads a channel's queue and suggests videos is one, only YouTube
> can say: the application for more quota asks it. Until there is a written yes,
> `CUEVOTE_PUBLIC_DJ` stays unset. The service then answers `/health` only (so
> deploys still check it), and everything else with 503; nobody can connect an
> assistant, and none connected before has access. This switch does not touch the
> operator's own stdio MCP. To switch it on: set `CUEVOTE_PUBLIC_DJ=on`, restart
> the service, and take the sentence "switched off" out of the privacy policy
> (`legalContent.js`, AI DJ, English and Dutch).

**1. Server env** (`cuevote-server/.env`) — then restart the server:
```ini
MCP_SESSION_SECRET=<random>                 # NEW; setup-mcp.sh does not set it
CUEVOTE_OAUTH_FINALIZE_SECRET=<random>      # NEW; the MCP must use the same value
MCP_INTERNAL_URL=http://127.0.0.1:8082      # where the remote MCP listens
```
Generate each `<random>` with `openssl rand -hex 32`. `setup-mcp.sh` creates
only `ADMIN_TOKEN`.
```bash
pm2 restart cuevote-server
```

**2. Remote-MCP env** (`cuevote-mcp/.env`, the file `setup-mcp.sh` also writes;
a re-run of it changes only its three admin keys and keeps these):
```ini
# CUEVOTE_PUBLIC_DJ=on                      # only with YouTube's written yes, see above
CUEVOTE_HTTP_HOST=127.0.0.1
CUEVOTE_HTTP_PORT=8082
CUEVOTE_PUBLIC_URL=https://mcp.cuevote.com
CUEVOTE_HTTP_ALLOWED_HOSTS=mcp.cuevote.com  # DNS-rebinding protection
CUEVOTE_OAUTH_CONSENT_URL=https://cuevote.com/connect-ai
CUEVOTE_OAUTH_FINALIZE_SECRET=<same as server>
CUEVOTE_MINT_SECRET=<= server MCP_SESSION_SECRET>
CUEVOTE_WS_URL=ws://127.0.0.1:8080
CUEVOTE_WS_ORIGIN=https://cuevote.com
# CUEVOTE_OAUTH_DEV_USER must be EMPTY in production (it bypasses login).
```

**3. Run the service under PM2** (localhost-bound; not public yet):
```bash
cd /var/www/cuevote/cuevote-mcp && npm run build   # ensure dist/http.js is current
pm2 start dist/http.js --name cuevote-mcp-dj
pm2 save
curl -fsS http://127.0.0.1:8082/health             # -> {"status":"ok","public":false,...}
```
The consent page is already served at `https://cuevote.com/connect-ai` by the
existing SPA (no nginx change needed for it).

**4. nginx vhost — PUBLIC EXPOSURE (serves only with the switch on).** `sudo nano /etc/nginx/sites-available/cuevote-mcp`:
```nginx
server {
    listen 80;
    server_name mcp.cuevote.com;
    location / {
        proxy_pass http://127.0.0.1:8082;
        proxy_http_version 1.1;
        proxy_set_header Host $host;                 # forwards mcp.cuevote.com -> ALLOWED_HOSTS check
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```
```bash
sudo ln -s /etc/nginx/sites-available/cuevote-mcp /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl restart nginx
sudo certbot --nginx -d mcp.cuevote.com            # TLS
```

**5. Cloudflare — PUBLIC EXPOSURE (serves only with the switch on).** Add a DNS record for `mcp`
pointing at the VPS and **orange-cloud it** (proxied) so the origin IP stays
hidden, like the apex domain.

**6. Connect.** In an MCP client (Claude, …) add the remote server
`https://mcp.cuevote.com/mcp`; it discovers OAuth via
`/.well-known/oauth-authorization-server`, the user signs in on `/connect-ai`,
and the `cv_*` DJ tools become available. From then on `update_server.sh`
rebuilds, restarts and health-checks the service on every deploy (section 10).

---

## 10. Deploying updates (`update_server.sh`)

Routine deploys run from the checkout on the server:

```bash
bash update_server.sh
```

The script is not just "pull and restart": nothing goes live before the tests
have passed, and it refuses to leave a broken version serving.

| Step | What it does | On failure |
|---|---|---|
| 1 | Refuses a checkout with uncommitted changes or with commits `origin/main` lacks, records the deployed commit, then `git reset --hard origin/main` | stops; nothing changed (3) |
| 2 | `npm ci` + client build into `cuevote-client/dist.next`; nginx keeps serving `dist` | stops and puts the checkout back on the recorded commit; nothing changed (3) |
| 3 | `npm ci` + MCP build into `cuevote-mcp/dist.next` | same (3) |
| 4 | `npm ci` + **`npm test`** for the server | same (3) |
| 5 | `pm2 reload` of the server (falls back to `restart`), or a fresh start from this checkout when pm2 runs it from another path | **rolls back** (1) — a wedged pm2 no longer ends the script before the rollback can run |
| 6 | **Polls the server's `/health` for up to 15 s** | **rolls back** (1) |
| 7 | Publishes the client: `dist` becomes `dist.prev`, `dist.next` becomes `dist` | **rolls back** (1) |
| 8 | Publishes the MCP build the same way, restarts `cuevote-mcp-dj`, polls its `/health` for up to 15 s | **rolls back** (1) if the MCP was serving before the deploy; if it was not, the site stays on the new version (4) |

A rollback puts everything back on the recorded commit: the checkout, the
server's and the MCP's dependencies where the deploy changed them, the client
and the MCP build (from `dist.prev`, no rebuild); then it restarts the server
and the MCP and checks both again.

Exit codes tell the outcomes apart, so monitoring can tell a recovered deploy
from a dead server:

| Code | Meaning |
|---|---|
| 0 | Deployed and healthy |
| 1 | Deploy failed after going live, **rolled back — the previous version is serving** |
| 2 | **The site needs you**: the server is unhealthy after the rollback, there was no rollback target (worktree mode), the checkout could not be put back, or the script stopped unexpectedly |
| 3 | **Nothing changed**: stopped before anything went live — not a usable checkout (see below), local work in the way of the reset, `git fetch`, an install, a build or the tests failed, or `pm2`/`curl` missing. The running processes and the served client are untouched, and the checkout is back on the recorded commit, so a restart or reboot runs what ran before |
| 4 | **Partial**: the site is up, the MCP is not — it was already down before the deploy, did not come back after the rollback, or worktree mode has nothing to roll back to |

A rollback restores the server, not the branch: `origin/main` still points at the
bad commit, and the next run of this script will deploy it again. Revert or fix
main before re-running.

**New legal texts carry the day they go live.** When a release changes something
important in a tab of the legal page, set the date of that tab in
`cuevote-client/src/constants/legalDates.js` to the day of the deploy, and say in
`consent.changed` what is new. A small fix keeps the date, or everybody would be
asked again for it. Every visitor is asked once again only when the date is later
than the one they agreed to. So two such releases cannot go live on the same day.

**The YouTube player of the iPhone app needs an address of its own.** It comes
from `https://www.youtube-nocookie.com`. When `curl -sI https://cuevote.com/`
shows a `Content-Security-Policy`, its `frame-src` has to name that address
before the deploy, as in the example in section 5: the app shows the published
page, and the player in it stays empty without it. A
`Content-Security-Policy-Report-Only` blocks nothing.

**Reports need somebody who hears of them.** People can report from the day this
version is live, and the app promises them a review. The server sends the
operator a message only when `REPORT_WEBHOOK_URL` is set (section 3): without it
a report waits in the database and nobody notices. So this belongs to the
release:

1. Put `REPORT_WEBHOOK_URL` into `cuevote-server/.env` on the server, before the
   deploy that brings reports.
2. After the deploy, open the site in a private window and report one of your
   own channels without signing in.
3. A message has to arrive within a minute. If none does, look for `[Report]` in
   the server's log: it says that the webhook answered with an error, could not
   be reached, or that the URL is not valid. If the log has only the report
   itself, the variable is missing or the server has not been restarted since.
4. Look at the test report on the server and close it. The message has its
   number:

   ```bash
   cd /var/www/cuevote/cuevote-server
   node scripts/operator.js report <number>
   read -rs ADMIN_TOKEN    # paste it from cuevote-server/.env
   curl -fsS -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
     -d '{"status":"resolved","resolution":"test"}' http://127.0.0.1:8081/admin/reports/<number>/resolve
   ```

**Mail to abuse@cuevote.com has a deadline.** The Terms promise that an intimate
picture or video is gone from CueVote at the latest 48 hours after a mail with
the details they ask for, also on weekends and holidays. So before those Terms
go live:

1. Write to the address from an account that it has never had mail from. The
   message has to land in the inbox, not in spam.
2. In that mailbox, add a rule that mail to this address never goes to spam, and
   turn on notifications for it on your phone.
3. Look into it every day, or have somebody do it while you are away.

When such a mail comes, run this on the server and paste the link to the video:

```bash
node /var/www/cuevote/cuevote-server/scripts/block-video.js
```

The video leaves every channel at once. Then write to the person that it is
gone. Try the command once after the deploy, with a video of your own; it says
how to allow it again.

**An AI as operator needs a contract first.** The tools for operators in
`cuevote-mcp` name nobody, but what they print goes to the provider of the AI
that runs them: channel names, video titles, reasons and pseudonyms, which are
personal data for whoever can match them. Before you use them, have a contract
with that provider that covers this (a data processing agreement, which plans
for private use do not have), and name the provider in section 3 of the privacy
policy, in both languages. Until then, use the admin API and
`scripts/operator.js` on the server. Run that script yourself in any case: it
prints names and mail addresses. `scripts/block-video.js` prints them only to
somebody who typed the link at a terminal. To an AI that calls it, it prints the
command that shows them.

**A decision about a person or a channel has to reach them.** Once its reports
are decided, a channel is back in the lobby. To keep one out, there are two
commands, each with its way back, as tools of the MCP server and in the admin
API (`POST /admin/rooms/<id>/…` with `{"reason": "…"}`, one of the reasons of a
report):

| Command | Effect | Back with |
|---|---|---|
| `unlist_channel` (`unlist`) | not in the lobby; everybody with the link still gets in | `relist_channel` (`relist`) |
| `close_channel` (`close`) | everybody in it leaves, and nobody gets in, not its owner either | `reopen_channel` (`reopen`) |

Neither deletes anything. Both work for channels that nobody has open, and hold
after a restart. An unused channel that is closed stays for 184 days before the
daily clean-up may remove it.

A private channel can have a programme: videos its host planned for a set time.
`get_live_room` shows them. `stop_programme` ends it (without a reason:
`POST /admin/rooms/<id>/stop-programme`): the block that runs stops at once, and
one that is still to come does not start. There is no way back. The host keeps
the list and can plan the next programme; closing the channel or a ban prevents
that. A ban also ends the programmes in all channels of that person.

One video or song can be blocked in every channel, after a notice or an order
that names it. On the server, `node scripts/block-video.js` in `cuevote-server`
asks for the link, blocks it and prints the mail to whoever had it (with
`--undo`, it allows it again). `block_video` does it as well (`POST
/admin/videos/block` with `{"video": "<link or id>", "reason": "…"}`): nobody
can suggest it, the Auto-DJ and programmes leave it out, and it leaves every
queue, also in channels that nobody has open. The answer names the accounts that
had it in a queue, a programme or a report, by pseudonym, for the mail to them
(below). `unblock_video` (`POST /admin/videos/unblock` with `{"video": "…"}`)
allows it again, and `list_blocked_videos` (`GET /admin/videos/blocked`) shows
what is blocked. A copy has an id of its own and has to be blocked as well.

When software keeps a channel out of the lobby, because of reports or a word in
its name, the app tells the owner by itself. What a person decided, you tell
them by mail. The AI tools show no names, addresses or notes, so there is a
command on the server for that. It only reads the database, sends nothing and
writes no log:

```bash
cd /var/www/cuevote/cuevote-server
node scripts/operator.js ban P-1a2b3c4d     # or the number of the report
node scripts/operator.js channel <channel id>
node scripts/operator.js programme <channel id>
node scripts/operator.js video <video id> P-1a2b3c4d   # as the answer to the block says
node scripts/operator.js report 17
node scripts/operator.js account            # asks for a mail address
```

`ban`, `channel` and `programme` print the address and the mail in English and
Dutch, with the date and the name filled in, and the reason where one is
stored; what you saw, you write yourself. `video` does the same for whoever had
a blocked video: those whom the answer to the block names, and those whom a
report names. A host can end a programme too, and nothing says who did: send
that mail only after you stopped it yourself. `report` shows who and what a report is about, never who sent it.
`account` finds the account of somebody who asks for its deletion by mail. It
says how they prove that the account is theirs, because an address may have
belonged to somebody else before. Then it prints the call that deletes the
account and the pseudonym that the tool `gdpr_delete_user` takes.

**Migrations do not roll back.** The new server applies its migrations when it
starts (step 5), and a rollback runs the previous code on the database as the
new version left it. Migrations only add tables and columns, so the previous
code keeps working on it. For migration 013 (reports, bans, blocks, channel
removals, rules acceptance), a rollback to an earlier version leaves:

* its tables and rows in place: the old code neither shows nor applies them,
  so reports wait, bans and blocks have no effect, and nobody is asked to
  accept the rules until the next forward deploy;
* after an account deletion under the old code, the moderation rows about that
  person: reports about them (with their shown name and the reporter's note),
  a ban under their plain account id, blocks others set on them and their
  removals from other people's channels. The users row, sessions and own
  channels go as before; their own blocks and the removals from their own
  channels go with them (foreign keys);
* after a channel deletion under the old code, its id and name in the reports
  that were filed in it.

The next start of a version with 013 clears those rows before it serves
anything, as an account deletion does: decided reports about such an account go,
open ones get their date (they wait for your decision, at most 30 days from that
start), and, where it finds the account, the reports it filed go; a ban, a block
or a removal against it stays only as a keyed-hash marker. Reports filed in a
channel that is gone lose its id and name; a report about the channel itself
keeps them. It logs counts only. Reports a deleted person filed that no other
row ties to them wait for the normal retention (30 days once decided, 90 days
open). So keep a rollback past 013 short: until the next forward deploy, those
rows stay.

For migration 014 (sign-in identities, Sign in with Apple), a rollback to an
earlier version leaves:

* its tables in place: `user_identities` (which Google or Apple sign-in opens
  which account, with Apple's refresh token encrypted and a keyed hash of the
  address the provider reported), `apple_nonces` (hashes
  of used sign-in nonces, useless minutes later) and `apple_revocations`. The
  old code has no Sign in with Apple, so new Apple sign-ins fail until the next
  forward deploy, and the old code answers Apple's server-to-server
  notifications with 404, so those sent meanwhile may be lost. Google
  accounts made under the old code get their identity row at their first
  sign-in after it;
* after an account deletion under the old code, no identity rows: they go with
  the users row (foreign key), address hashes included, and the trigger of 014
  puts an Apple refresh token into `apple_revocations`, still encrypted. The
  old code never revokes it.

The next start of a version with 014 removes identity rows whose account is
gone (a users row deleted with foreign keys off, for example by hand in the
sqlite3 shell), queueing their Apple tokens first, clears used nonces, and then
tries every waiting Apple token at Apple. It logs counts only. A token Apple
has not confirmed 29 days after the deletion is given up with an error in the
log, so keep a rollback past 014 short too.

For migration 017 (one channel out of the lobby, or closed), a rollback leaves
the decisions in the database, and the old code does not know them: such a
channel is in the lobby again, a closed one opens for everybody, and the old
clean-up deletes a closed one that was never used after a week. The next start
of a version with 017 applies them again. The same goes for migration 018 (one
video or song blocked in every channel): the old code plays it again.

Migration 019 (the daily renewal of the stored videos) marks a channel whose
library is empty only because its last videos are gone from YouTube. The old
code does not know the mark, and its daily clean-up deletes such a channel when
nobody has used it for a week. Nothing brings it back. Of migration 020 (proofs
of consent) the proofs stay, but nobody notes a new consent or a withdrawal. So
keep a rollback past 019 short too.

Once 013, 014 or one from 017 to 020 has run on the server, never edit it again:
a change goes into a new migration.

Consequences worth knowing:

* **A failing test blocks the deploy.** That is the point — but it means a red
  test suite means no deploys until it is fixed. Run `npm test` in
  `cuevote-server/` locally before pushing.
* **The checkout the script lives in decides what it does**, not the directory
  you call it from. In a linked git worktree (local testing) it deploys the
  worktree as it is and leaves git alone, so a worktree's branch is never
  reset, wherever you run it from. In the main checkout it only runs on `main`,
  and it refuses (exit 3) when the reset would throw away work: uncommitted
  changes to tracked files, or commits that `origin/main` does not have. On the
  server neither exists; anywhere else, commit or move the work first.
* **The rollback needs the commit it recorded in step 1.** In worktree mode
  there is none: an unhealthy server there stops with exit 2 and leaves the
  process for you to inspect (`pm2 logs cuevote-server`), an unhealthy MCP
  with exit 4.
* **Each process runs from the checkout being deployed.** Every checkout uses
  the pm2 names `cuevote-server` and `cuevote-mcp-dj`, and `pm2 reload` or
  `restart` re-runs the script path recorded when the process was first
  started. When pm2 runs a process from another path (another worktree, a
  checkout that moved or is gone), the script says so, deletes it and starts it
  from this checkout, then runs `pm2 save`. On the server the paths match, and
  it reloads as before.

`bash scripts/test-deploy-scripts.sh` runs the script against a throw-away
sandbox (local bare repo as `origin`, stubs for `npm`, `pm2` and `curl`) and
checks these cases.

The health checks call `http://127.0.0.1:<port>/health` directly (bypassing
nginx): `PORT` for the server, `CUEVOTE_HTTP_PORT` for the MCP. Each resolves
the way its process does — an exported variable wins over the file, because
`dotenv` does not override an existing variable and `pm2 --update-env` passes
the deployer's environment through — then falls back to `cuevote-server/.env`
(`cuevote-mcp/.env`) and finally to `8080` (`8082`). Inline comments, quotes,
`export` and spaces around `=` are all handled; anything that is not a plain
number is ignored rather than polled. It needs `curl`, which section 1 already
installs.
