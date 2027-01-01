# CueVote Android Wrapper

This is a native Android wrapper for the CueVote web application.

## Purpose
- **Screen on in a channel**: Keeps the screen on only while a channel is open (the page asks with `keepAwake`); in the lobby the screen turns off as usual.
- **Autoplay Fix**: Disables the "User Gesture Requirement" so videos play automatically.
- **Sign in with Google**: Google's sign-in does not run inside a WebView, so the app signs in natively with Credential Manager and hands the page an ID token.
- **QR scanner**: Opens CueVote links from a QR code.
- **Share target**: Puts a video shared from another app, such as YouTube, into the channel the person is in (see below).

The page talks to the app over `window.CueVoteAndroid`, a message bridge that exists only on https://cuevote.com and https://www.cuevote.com (see `installBridge` in `MainActivity.kt` and `cuevote-client/src/utils/nativeBridge.js`).

## Share a video into the channel

In YouTube a person taps Share and chooses CueVote. The video goes into the
channel they are in, and they stay in YouTube: `ShareActivity` has no screen of
its own. It sends the link to `POST /api/share`, says in one toast what became
of it, and closes. The server decides which links count.

- **Only the link**: The first web address in the shared text is all that the
  app sends or keeps. Without one, a toast says so and nothing else happens.
- **Ticket**: While the page shows a channel, it passes the app a ticket for it
  and its sentences in the person's language (`shareChannel`). `ShareStore`
  keeps both on this device only, out of backups.
- **Without a channel**, or when the server no longer takes the ticket, CueVote
  opens and the link waits. The app calls `window.cuevoteShareWaits()`, and the
  page gets the link once with `takeShare`.
- **Once only**: `ShareSender` keeps a turned phone or a double tap from sending
  a video twice, and the request is never repeated by itself.
- **Waiting**: The request may take 25 seconds. After two seconds a toast says
  that the video is on its way; from then on a tap closes the invisible window.
  Back always does. The share goes on, but its result is not shown then, because
  Android drops a toast of an app in the background.

To try it on a device or the emulator without YouTube:

```sh
adb shell "am start -n com.cuevote.app/.ShareActivity -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT 'https://youtu.be/dQw4w9WgXcQ'"
```

- CueVote in the background, in a channel: a toast names the video and the
  channel. It does so as well after `adb shell am kill com.cuevote.app`, which
  ends the app the way Android does in the background.
- CueVote in the lobby, or freshly installed: CueVote opens with the video
  waiting.

A debug build sends the video to the development server that it opened last (see
Configuration).

## How to Build

Needs JDK 17. The Gradle wrapper downloads Gradle itself and checks its checksum.

1.  **Install Android Studio**
    - [Download here](https://developer.android.com/studio).

2.  **Open Project**
    - Launch Android Studio.
    - Select **Open**.
    - Navigate to this folder: `cuevote/android-app`.

3.  **Run / Debug**
    - Connect your Android device via USB (ensure Developer Options > USB Debugging is ON).
    - Or create an AVD (Emulator).
    - Click the **Run** (Green Play) button in the toolbar.

4.  **Generate APK**
    - Menu: `Build` > `Build Bundle(s) / APK(s)` > `Build APK(s)`.
    - Locate the APK in `app/build/outputs/apk/debug/app-debug.apk`.

## Release build

People download the app from cuevote.com. The website links to
`https://github.com/zienert/cuevote/releases/latest/download/app-release.apk`,
so the newest GitHub release always needs a file with exactly that name.

The release build is signed and shrunk with R8. Put the signing values in
`~/.gradle/gradle.properties`, never in this repository:

```properties
CUEVOTE_KEYSTORE_FILE=/absolute/path/to/release-keystore.jks
CUEVOTE_KEYSTORE_PASSWORD=...
CUEVOTE_KEY_ALIAS=...
CUEVOTE_KEY_PASSWORD=...
```

Then build the APK:

```sh
./gradlew assembleRelease
```

- APK: `app/build/outputs/apk/release/app-release.apk`
- Fingerprints of the signing key: `./gradlew signingReport`

Sign every release with the same key: Android only installs an update that
carries the signature of the version before it.

Versions up to 1.0.8 had the app ID `com.cuevote.wrapper`. Android installs
this app (`com.cuevote.app`) beside such a version instead of updating it, so
the notes of its first release have to say that the old app can be removed.

Sign in with Google needs an **Android** OAuth client in the same Google Cloud
project as the web client, with package name `com.cuevote.app` and the SHA-1
of the signing key. The app asks for tokens issued to the web client ID,
`CUEVOTE_GOOGLE_WEB_CLIENT_ID` in `gradle.properties`.

A store that wants a bundle gets one from `./gradlew bundleRelease`
(`app/build/outputs/bundle/release/app-release.aab`). If the store signs the
app with a key of its own, as Google Play does, the OAuth client needs the
SHA-1 of that key as well.

## Configuration
The start URL is `START_URL` at the top of `MainActivity.kt`:
```kotlin
private const val START_URL = "https://cuevote.com"
```
Change this if you need to point to a different environment. Pages outside
cuevote.com open in the system browser.

A debug build can open a web client on the development machine instead
(`DevServer.kt`; release builds ignore this). On the emulator, with the
client's `VITE_WS_URL=ws://10.0.2.2:8080` and `http://10.0.2.2:5173` in the
server's `ALLOWED_ORIGINS`:

```sh
adb shell am start -n com.cuevote.app/.MainActivity --es devUrl http://10.0.2.2:5173
```
