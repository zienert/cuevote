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
associated domains, Declared Age Range) and `CueVote/PrivacyInfo.xcprivacy`.
The App ID needs the same three capabilities. The app icon is `AppIcon.svg`,
rendered with the command in that file.

## Against a local server

Debug builds load `CUEVOTE_BASE_URL` instead of https://cuevote.com when the
environment variable is set (Xcode: Scheme > Run > Arguments; simulator:
`SIMCTL_CHILD_CUEVOTE_BASE_URL=http://localhost:5173 xcrun simctl launch …`).
That origin then counts as trusted. Release builds ignore it.

## UI tests

`CueVoteUITests` starts the app in English on a simulator in any
language. The tests of a page alert, the age check, the text size, Try again, an
empty page and a server error serve their own page; Try again is reached through
`CUEVOTE_DEBUG_STOP_PAGE`, a debug-only hook that stops WebKit's page process.
The lobby, share sheet and channel tests need a local CueVote with a public
channel `uitest`:

1. Start the server in a scratch folder (it keeps `cuevote.db` there), then
   add the channel:
   `node -e "require('<repo>/cuevote-server/node_modules/better-sqlite3')('cuevote.db').prepare(\"INSERT OR IGNORE INTO rooms (id, name, owner_id) VALUES ('uitest', 'Late Night Lounge', 'system')\").run()"`
2. Start the web client with `VITE_WS_URL` pointing at that server.
3. `TEST_RUNNER_CUEVOTE_BASE_URL=http://localhost:5173 xcodebuild test -scheme CueVote -destination …`.
   Without the variable those tests are skipped. `TEST_RUNNER_CUEVOTE_UI_SHOTS=<folder>`
   also writes the screenshots there.

## Age check

Texas, California and Brazil make apps ask for a person's age. At the start,
`AgeCheck.swift` asks Apple's Declared Age Range, but only where the system
says that a law requires it. Everywhere else nobody is asked. Under 16 the app
shows a message and loads no page. Without a clear answer the person's own word
counts, as on the website: the Terms let people in from 16 on.

- The age range stays on the device. The app keeps the outcome alone,
  `notRequired`, `passed` or `tooYoung`, in a file that stays out of backups.
  Later starts then do not wait for the system. Without a clear answer nothing
  is kept, and the next start asks again.
- The system needs the network for an answer. Without one the app says that it
  is offline, and asks as soon as the connection is back.
- A system that does not say within three seconds whether a law asks, or shows
  no question within ten, keeps nobody waiting.
- After a birthday Apple goes on giving the old range until the anniversary of
  the day on which the person first stated their age, or until they update it in
  Settings. So somebody can turn 16 and stay out for some months.
- When a parent withdraws their consent, Apple keeps the app from opening.
- Before a significant change (the Terms, the privacy policy, the age rating,
  what the app can do), see Apple's
  [Significant Change API](https://developer.apple.com/support/age-assurance/):
  minors in Texas may need a parent's consent to go on.
- To try it in a debug build: `CUEVOTE_DEBUG_AGE=under16`, `over16` or
  `unknown` gives that answer, `system` asks the system's question in any place.
  With `CUEVOTE_DEBUG_OFFLINE=1` the app has no network until you leave it and
  come back. On a device with iOS 26.2 or later: Settings > Developer > Sandbox
  Apple Account > Manage > Age Assurance.

## Rules the shell keeps

- The main web view loads only https://cuevote.com and https://www.cuevote.com.
  YouTube's links, and whatever its player opens, go to the YouTube app or to
  the device's browser. Other web links open in Safari over the app; other
  schemes (mail, an app's redirect address) only when CueVote's own page asks.
- The bridge (`window.webkit.messageHandlers.cuevote`, see
  `cuevote-client/src/utils/nativeBridge.js`) answers only CueVote's main
  frame. Requests that open a sheet (sign-in, share) need a tap first;
  popups need one too (WebKit's popup blocker is on).
- After a network drop the page reconnects its socket and stays in the
  channel. The app loads the page again only when it did not come, when
  WebKit's page process stopped, or when the page stays empty (`#root` without
  content after ten seconds). It shows "Try again" instead when the process
  stops a second time within a minute, or when the page is empty again after
  that. An error page of the server shows as "CueVote can't be reached".
- YouTube plays in its privacy-enhanced mode, without personalized ads
  (`PRIVACY_PLAYER` in `cuevote-client/src/utils/youtubePlayer.js`). `PrivacyInfo.xcprivacy`
  and the answers in App Store Connect say "no tracking" because of that.
- No background modes and no Picture in Picture: YouTube does not play on
  when the app leaves the screen.
