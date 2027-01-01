# Yapiba for Android

A small app around your own Yapiba: the site in a web view, notifications with the app closed
through [UnifiedPush](https://unifiedpush.org), and a way to the bridge sign-ins.

Tried in an Android 16 emulator with made-up data, not yet on a real phone. Registration and the
server's test notification were tried there too.

## What it does

| Part                   | How                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| The app                | `MainActivity`: your address in a web view, signed in as in a browser                      |
| First run and settings | `SettingsActivity`: the address, notifications, bridge sign-ins                            |
| Notifications          | `PushServiceImpl` hears from a UnifiedPush distributor (Google or ntfy) and shows a notice |
| Registration           | `Server.subscribe` posts the endpoint to `POST /api/push/subscribe` with your sign-in      |
| Bridge sign-ins        | A button that opens `/settings/channels/matrix`                                            |

Open **App settings** again by holding the app's icon.

The phone holds your sign-in cookie, a push endpoint and its keys. It never holds Beeper, Matrix
or bridge secrets, and it is left out of Android's backups.

### Rules it keeps

- The address must be `https`, except `localhost` (and `10.0.2.2`, the emulator's name for the
  computer running it).
- Only your Yapiba and your sign-in provider open inside the app. Other links open in the browser.
- A push that does not decrypt is dropped. A notification can only open a page on your Yapiba.

### Known limits

- Google refuses sign-in inside a web view. With Google as the provider, or to connect Google
  Contacts, use a browser; the app needs a password or another provider.
- Changing the address turns notifications off; turn them on again for the new server.

## Status

| Part                                  | State                                          |
| ------------------------------------- | ---------------------------------------------- |
| Web view, links, Back, keyboard       | Tried in the emulator                          |
| Notification with the app closed, tap | Tried in the emulator, through Google and ntfy |
| File upload and download              | Written, not tried                             |
| Sign-in with a password, and out      | Tried in the emulator                          |
| Sign-in with a provider               | Not tried                                      |
| Registering with your Yapiba, Test    | Tried in the emulator                          |
| Launcher, themed, notification icons  | Tried in the emulator                          |
| Bridge sign-ins                       | Not tried since the page was added             |

## Notifications and the server

- Delivery is either **Google (built in)**, on a phone with Play services, or a distributor app
  such as ntfy. With both, the app asks, and **App settings** can change it later. Changing it starts
  that device's notification choices afresh. No Google key or Firebase project is needed: your
  server's own push key is enough. `GoogleDistributor` stands in for the library's receiver, which
  would step aside whenever a distributor app is installed.
- The app registers with `POST /api/push/subscribe` once you are signed in, using the server's key
  from `GET /api/push`. It appears under Settings, Notifications, where its choices are made.
- Turn it off or remove it there and it stays off from the next time the app opens. Signing out ends
  it; signing in again brings it back.
- The web page inside the app can turn notifications off, not on: use **App settings** for that.
- A push is encrypted to this phone (RFC 8291): `{ title, body, url, tag, at }`.

## Icons

`art/render.py` draws them from the logo files beside it (it needs Inkscape); do not edit the PNGs.
The launcher and themed icons use the full logo, inside the middle 66 of 108dp that no launcher
cuts. The notification icon, the only one under 32px, uses the small logo. The one-colour icons
take black as solid, gray as half and white as a hole.

## Toolchain

| What                                             | Download               |
| ------------------------------------------------ | ---------------------- |
| JDK 21 (Homebrew `openjdk@21`)                   | about 200 MB           |
| Android command-line tools                       | 149 MB                 |
| Platform tools, Android 36, tools                | 162 MB                 |
| Gradle 9.9.4 (once by hand, once by the wrapper) | 270 MB                 |
| Libraries Gradle fetches                         | 0.5 to 1 GB (estimate) |

```sh
brew install openjdk@21
brew install --cask android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
SDK="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
"$SDK" --licenses # accepts Google's SDK licences
"$SDK" "platform-tools" "platforms;android-36" "build-tools;36.0.0"
```

The wrapper (`gradlew`) is already in the repository. This is how it was made, from a checked download in an empty folder:

```sh
repo="$PWD"
cd "$(mktemp -d)"
curl -fLO https://services.gradle.org/distributions/gradle-9.9.4-bin.zip
echo "b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b  gradle-9.9.4-bin.zip" | shasum -a 256 -c
unzip -q gradle-9.9.4-bin.zip
cd "$repo/android" && "$OLDPWD/gradle-9.9.4/bin/gradle" wrapper --gradle-version 9.9.4
```

Optional, to try the app without a phone (about 2.3 GB more, plus a ntfy APK):
`"$SDK" "emulator" "system-images;android-36;google_apis;arm64-v8a"`. Start it with `-gpu host`: with
software graphics, parts of the page come out blank.

## Build

With `JAVA_HOME` and `ANDROID_HOME` set as above:

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. Its version is the one in
`package.json`.

`./gradlew clean` removes what the build leaves behind.

## Install on your phone

1. On the phone, turn on Developer options (tap Build number seven times), then USB debugging.
2. Plug it in, accept the prompt, and run
   `"$ANDROID_HOME/platform-tools/adb" install -r android/app/build/outputs/apk/debug/app-debug.apk`.
3. On a phone without Google Play services, install a UnifiedPush distributor, such as ntfy.
4. Open Yapiba, give it your address, then hold its icon, **App settings**, **Turn on
   notifications**.

## Try it against practice data

The development sign-in without a password answers only this computer, so a phone using the
Mac's network address is refused. Forward the port over USB (or to the emulator) instead:

```sh
YAP_DATA_DIR=$(mktemp -d) npm run dev:sample -- --port 5201
"$ANDROID_HOME/platform-tools/adb" reverse tcp:5201 tcp:5201
```

Then give the app `http://localhost:5201`.

To try a password sign-in, serve a build (`npm run build`, then `node build` with `ORIGIN`,
`BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` set). In the emulator, pages from the
development server often stopped the web view again and again; the cause was not found.
