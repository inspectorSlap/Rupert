# The phone app

Take Rupert with you. The Android app sends readings to [Life](../agents/life/README.md), brings alerts back to your phone and lets you talk to Rupert through Android Auto. Each installation connects one person’s phone.

- **Sends readings.** Steps, heart rate, sleep, weight and location, and the status of a Prusa 3D printer on your home network.
- **Shows pushes** from Life, opens the right page of the web app when you tap one, and lets you confirm or skip a booking.
- **Chat** with Rupert on the phone.
- **Android Auto.** Hear recent insights and messages, talk to Rupert, and answer alerts by voice.

You build it yourself with your own settings and install it from your computer. It isn't in an app store, and there is no version for iPhone.

## What you need

| | |
| --- | --- |
| **A phone** | Android 10 or later, with Health Connect. Android 14 and later has it built in. One Samsung phone on Android 16 is the only one it has been used on |
| **An app that fills Health Connect** | Samsung Health, your ring's app or your scale's app, for example |
| **Life**, deployed | Its address, and its secret `BRIDGE_APP_SECRET` |
| **On your computer** | Java 17 or later and the Android SDK with platform 35. Android Studio brings both |
| **A Prusa printer** | Optional. One with PrusaLink, on the same Wi-Fi as the phone |
| **An ElevenLabs key and voice** | Optional. Without them Rupert doesn't speak in the car, and a conversation there won't start. You can still answer an alert by voice, and his reply comes as a message |

**If steps [start your morning brief](../agents/life/README.md#choose-what-starts-the-brief)**, as they do by default, Life counts only the steps Health Connect itself counts with the phone's sensor, not those from a ring or from Samsung Health. Check that yours does: in Health Connect, under Steps, one of the sources should be the phone itself.

## Build it

1. **Add the app in Firebase.** In the console of Life's Firebase project, add an Android app and give it an id you choose, such as `com.yourname.rupert`. Firebase offers a file called `google-services.json`. You only need four values from it.
2. **Fill in the settings.** From the `phone` folder:

   ```sh
   cp local.properties.example local.properties
   ```

   Then edit `local.properties`. The file explains each setting. Git ignores it.
3. **Build.**

   ```sh
   ./gradlew assembleDebug
   ```

   The app is `app/build/outputs/apk/debug/app-debug.apk`. If a setting is missing, the build stops and names it.

**Keep the built app to yourself.** Your keys are inside it, and anyone who has the file can take them out.

### Samsung Health

You don't need this. Without it the app reads everything from Health Connect, and Samsung Health can copy its data there.

The app can also read sleep and heart rate straight from Samsung Health, with a library that only Samsung gives out. To use it, download the [Samsung Health Data SDK](https://developer.samsung.com/health/data/overview.html) 1.1.0, put `samsung-health-data-api-1.1.0.aar` in `app/libs`, and build again. Git ignores that folder.

Samsung Health then has to accept your app. Samsung [asks for a partner request](https://developer.samsung.com/health/data/process.html), or its developer mode for testing. Until it accepts the app, the app uses Health Connect.

## Install it

With the phone connected and USB debugging on:

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

**To update**, build and install again. Android accepts an update only with the same `APP_ID` and the same signing key. A debug build is signed with `debug.keystore` in the `.android` folder of your home folder, so back that file up. Without it you have to uninstall the app first, which loses its permissions.

## First run

1. **Open the app and allow what it asks for.** Android shows one request at a time and drops the rest, so close the app and open it again until it asks for nothing more. For location, choose "Allow all the time".
2. **Allow the microphone**, if you want to talk to Rupert in the car. The app never asks for it. On the phone: Settings, Apps, the app, Permissions.
3. **For Android Auto**, turn on unknown sources: in Android Auto's settings, tap the version ten times, then open the developer settings.
4. **Check it.** In Life's web app, open Data and press **Sync**. A minute later, reload the page: it should say when the phone last synced.

### What each permission is for

| Permission | Why |
| --- | --- |
| Health Connect: steps, heart rate, resting heart rate, heart rate variability, sleep, weight, body fat | Sent to Life |
| Health Connect: bone, lean and water mass, basal metabolic rate | Read and written to the phone's own log. Not sent |
| Health Connect in the background | Syncing while the app is closed. Without it only a sync that Life asks for works |
| Samsung Health | Only with Samsung's library |
| Location, all the time | Stops, trips and whether you are home |
| Physical activity | Noticing that you have set off, so that it checks more often |
| Notifications | Pushes |
| Microphone | Talking to Rupert in the car |
| Ignore battery optimization | Android would otherwise delay the syncs |
| Wi-Fi multicast | Finding the printer while the screen is off |
| Start at boot, foreground services, exact alarms | Keeping the schedule after a restart, and finishing a sync with the screen off |

## What it does by itself

| | When |
| --- | --- |
| Steps, heart rate, sleep | Every 30 minutes |
| Weight and body fat | Every 30 minutes, the last 30 days each time |
| Printer | Every 5 minutes, on Wi-Fi |
| Location, when you stay put | Every 2 minutes for the first 20 minutes, every 10 up to an hour, then every 15 |
| Location, on the move | Checked every minute, sent every 5, and when you leave or arrive |
| Everything at once | When Life asks with a push. The app then tells Life which sources worked |

Android can delay any of these.

## What leaves the phone

| Goes to | What |
| --- | --- |
| **Your Life project** | The readings above, exact coordinates, the names of the apps that counted steps, printer status and print names, what you say to Rupert, your booking answers, the phone's model and its push token |
| **ElevenLabs** | Every text Rupert reads aloud in the car, including alerts and answers about client data. Nothing if you leave its key empty |
| **Google** | Pushes pass through Firebase. Location and activity come from Google Play services. The phone's speech service turns your voice into text, and on most phones that is Google's. If Android's backup is on, it includes the app's saved state: the last place, and the last few turns of the car chat |
| **The printer** | Its own password, over your home network without encryption. That is the only address the app may reach without it |

The app doesn't touch Life's database. Every call to Life carries your secret.

**Client data.** When an answer is about client data, Life marks it as temporary. The app keeps that turn in memory only, doesn't put it in a notification, and forgets it with the conversation. In the car the sound file of the last answer stays in the app's cache until the next one.

## Good to know

- **Tick**, on the Director page, does nothing: Life accepts it only from the signed-in web app. The page still says "Tick complete".
- **The 90 days of heart rate history** that the app sends once are usually missed on a new install. It looks for them before you have allowed Health Connect, finds none, and doesn't look again.
- **In Chat, the message box and Send can sit under the phone's own navigation bar** until the keyboard opens. Seen on Android 16.
- **The phone's log holds exact coordinates**, your home's among them, along with push texts and what you say in the car. Other apps can't read it, but a computer connected for debugging can, and so can anyone you send a bug report to.
- **Weight doesn't sync** on a phone whose language writes decimals with a comma.
- Rupert's name and the word Director are part of the screens. Only the name under the icon is a setting.

## What was tested

The build and the unit tests, with and without Samsung's library. The tests cover the settings, the two calls that register the phone and report a sync, finding the printer, and reading around a broken step record.

**In daily use** on one Samsung phone with Android 16 since December 24, 2026, built from this folder. Health readings, weight, location and the printer's status reach Life, and pushes reach the phone. **The car** hasn't been checked since the app moved here. On another phone, check each of these yourself.

## Work on it

```sh
scripts/check-agent.sh phone   # from the repository's root
```

It builds the app and runs its tests with the settings in `local.properties`, or with the invented ones if there is no such file. The first time it downloads Gradle and the libraries.

| | |
| --- | --- |
| `app/src/main/java/rupert/phone` | The app. `Config.kt` has every address, schedule and distance |
| `LifeCalls.kt` | Registering the phone, and reporting a sync |
| `HealthSyncWorker.kt`, `BodySyncWorker.kt`, `PrusaSyncWorker.kt` | One file for each source |
| `LocationTracker.kt` | Leaving, moving, arriving and staying put |
| `RupertMediaBrowserService.kt` | The car |
| `app/src/samsung`, `app/src/withoutSamsung` | With and without Samsung's library. The build picks one |

- Everything has to work with the app closed. Put ongoing work in a scheduled worker or a receiver, never in a screen.
- Keep a worker's class name. Android remembers scheduled jobs by it, across updates.
