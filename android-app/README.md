# CueVote Android Wrapper

This is a native Android wrapper for the CueVote web application.

## Purpose
- **Screen on in a channel**: Keeps the screen on only while a channel is open (the page asks with `keepAwake`); in the lobby the screen turns off as usual.
- **Autoplay Fix**: Disables the "User Gesture Requirement" so videos play automatically.
- **Full screen**: The full-screen button of YouTube's player shows the video over the whole screen, which a WebView cannot do by itself. Back ends it.
- **Sign in with Google**: Google's sign-in does not run inside a WebView, so the app signs in natively with Credential Manager and hands the page an ID token.
- **QR scanner**: Opens CueVote links from a QR code.

The page talks to the app over `window.CueVoteAndroid`, a message bridge that exists only on https://cuevote.com and https://www.cuevote.com (see `installBridge` in `MainActivity.kt` and `cuevote-client/src/utils/nativeBridge.js`).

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
