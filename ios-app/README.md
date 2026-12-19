# CueVote for iPhone and iPad

A native shell around https://cuevote.com: the web app in a `WKWebView`, plus
what only the app can do (QR scanner, native sign-in with Apple and Google,
share sheet with the channel's QR code, haptics, screen kept on in a channel,
universal links).

## Build

1. `brew install xcodegen`
2. `cd ios-app && xcodegen generate` writes `CueVote.xcodeproj` from
   `project.yml`. The project is not versioned; change `project.yml`, not
   Xcode's settings.
3. Open `CueVote.xcodeproj`, pick a simulator, Run. Tests: Product > Test
   (`CueVoteTests` with Swift Testing; `CueVoteUITests`, see UI tests).

Settings that matter for the store live in `project.yml` (bundle ID in
`CUEVOTE_BUNDLE_ID`, version, team, signing), `CueVote/Info.plist` (no
background modes, camera text in `*.lproj/InfoPlist.strings`, encryption
answer, launch screen), `CueVote/CueVote.entitlements` (Sign in with Apple,
associated domains) and `CueVote/PrivacyInfo.xcprivacy`. The app icon is
`AppIcon.svg`, rendered with the command in that file.

## Against a local server

Debug builds load `CUEVOTE_BASE_URL` instead of https://cuevote.com when the
environment variable is set (Xcode: Scheme > Run > Arguments; simulator:
`SIMCTL_CHILD_CUEVOTE_BASE_URL=http://localhost:5173 xcrun simctl launch …`).
That origin then counts as trusted. Release builds ignore it.

## UI tests

`CueVoteUITests` drives the app on a simulator set to English. The page
alert, text size and Try again tests serve their own page; Try again is
reached through `CUEVOTE_DEBUG_STOP_PAGE`, a debug-only hook that stops
WebKit's page process. The lobby, share sheet and channel tests need a local
CueVote with a public channel `uitest`:

1. Start the server in a scratch folder (it keeps `cuevote.db` there), then
   add the channel:
   `node -e "require('<repo>/cuevote-server/node_modules/better-sqlite3')('cuevote.db').prepare(\"INSERT OR IGNORE INTO rooms (id, name, owner_id) VALUES ('uitest', 'Late Night Lounge', 'system')\").run()"`
2. Start the web client with `VITE_WS_URL` pointing at that server.
3. `TEST_RUNNER_CUEVOTE_BASE_URL=http://localhost:5173 xcodebuild test -scheme CueVote -destination …`.
   Without the variable those tests are skipped. `TEST_RUNNER_CUEVOTE_UI_SHOTS=<folder>`
   also writes the screenshots there.

On a phone `testChannelAtLargestTextSize` expects Share and Submit off the
screen until the channel fits 280 CSS pixels (see the note in the test).

## Rules the shell keeps

- The main web view loads only https://cuevote.com and https://www.cuevote.com.
  Other web links open in Safari over the app; other schemes (mail, an app's
  redirect address) only when CueVote's own page asks.
- The bridge (`window.webkit.messageHandlers.cuevote`, see
  `cuevote-client/src/utils/nativeBridge.js`) answers only CueVote's main
  frame. Requests that open a sheet (sign-in, share) need a tap first;
  popups need one too (WebKit's popup blocker is on).
- After a network drop the page reconnects its socket and stays in the
  channel; nothing reloads unless a page failed to load.
- No background modes and no Picture in Picture: YouTube does not play on
  when the app leaves the screen.
