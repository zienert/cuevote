# CueVote Android Wrapper

This is a native Android wrapper for the CueVote web application.

## Purpose
- **Screen on in a channel**: Keeps the screen on only while a channel is open (the page asks with `keepAwake`); in the lobby the screen turns off as usual.
- **Autoplay Fix**: Disables the "User Gesture Requirement" so videos play automatically.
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

## Release build (Google Play)

The release build is signed with the upload key and shrunk with R8. Put the
signing values in `~/.gradle/gradle.properties`, never in this repository:

```properties
CUEVOTE_KEYSTORE_FILE=/absolute/path/to/upload-keystore.jks
CUEVOTE_KEYSTORE_PASSWORD=...
CUEVOTE_KEY_ALIAS=...
CUEVOTE_KEY_PASSWORD=...
```

Then build the bundle for Play and an APK for direct installs:

```sh
./gradlew bundleRelease assembleRelease
```

- Bundle: `app/build/outputs/bundle/release/app-release.aab` (it carries the R8 mapping for Play's crash reports)
- APK: `app/build/outputs/apk/release/app-release.apk`
- Fingerprints of the signing key: `./gradlew signingReport`

Sign in with Google needs an **Android** OAuth client in the same Google Cloud
project as the web client, with package name `com.cuevote.wrapper` and the
SHA-1 of every key that signs the installed app: the upload key, and with Play
App Signing also Play's app signing key (shown in Play Console on the page
"App integrity"). The app asks for tokens issued to the web client ID,
`CUEVOTE_GOOGLE_WEB_CLIENT_ID` in `gradle.properties`.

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
adb shell am start -n com.cuevote.wrapper/.MainActivity --es devUrl http://10.0.2.2:5173
```
