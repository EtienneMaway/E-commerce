# Play Store Release — Flow Guide (Android)

How **KMB-Talk** (`com.kmb.mobile`) gets from this repo onto Google Play.

Written against the actual state of `apps/mobile` — this is not the generic
"run `./gradlew bundleRelease`" checklist. That advice is for a bare Android
Studio project and **does not apply here**: `apps/mobile/android/` is generated,
gitignored, and currently stale (its manifest still says `scheme="trading-app"`
while `app.json` says `kmb-app`, and it has `expo.modules.updates.ENABLED=false`).
Anything built from it locally differs from what ships. **All release builds go
through EAS.**

Status of this document: **27 Aug 2026** — nothing has been submitted to Play yet.
Step 3a is done; Steps 0, 1, 2 and 3b are the open work.

---

## What is already done

| Piece | Where it lives | State |
|---|---|---|
| Play Console account | — | created + verified |
| EAS project | `app.json` → `extra.eas.projectId` | `e13f95c5-…46f5`, owner `etienne_mw` |
| Production build profile | `eas.json` → `build.production` | `app-bundle`, `autoIncrement: true`, `appVersionSource: "remote"` |
| Upload keystore | `~/kmb-android-signing-backup/release.keystore` | wired via `credentials.json` (`credentialsSource: "local"`), alias `kmb-release` |
| Submit profile | `eas.json` → `submit.production` | track `internal`, `releaseStatus: "draft"` |
| App icon (in-app + launcher) | `apps/mobile/assets/` | regenerated 27 Aug 2026, indigo `#4F46E5` |
| Listing icon 512×512 | `apps/mobile/play-store/icon-512.png` | ready (RGB, no alpha) |
| Feature graphic 1024×500 | `apps/mobile/play-store/feature-graphic-1024x500.png` | ready |
| Phone screenshots ×3 | `apps/mobile/play-store/screenshots/` | retaken 1 Sep 2026 from the current build, 1200×2400 RGB |
| Privacy policy text | `PRIVACY_POLICY.md` | written, **not hosted**, see Step 1 |
| Location permission stripped | `apps/mobile/plugins/with-bt-no-location.js` | done 27 Aug 2026, see Step 3 |

Related docs: `BRAND_AND_STORE_ASSETS_PLAN.md` (asset provenance and regeneration),
`apps/mobile/play-store/README.md` (exact specs + `rsvg-convert` commands),
`VPS_DEPLOYMENT.md` / `DEPLOYMENT.md` (the backend the app talks to).

---

## The flow

```
0. Check production-access rules  ← do this FIRST, it may set a 14-day clock
      │
1. Host the privacy policy at a public HTTPS URL
      │
2. Retake the store screenshots  (done 1 Sep 2026)
      │
3. Manifest hygiene: location permission (done) + cleartext traffic (open)
      │
4. eas build --profile production   →  .aab
      │
5. Create the app in Play Console   (package name is permanent)
      │
6. Upload the first .aab MANUALLY   (the API cannot create a new app's first release)
      │
7. Complete the declarations: data safety, app access, content rating, target audience
      │
8. Closed testing → production rollout
      │
9. Later releases: eas build && eas submit  (needs the service-account JSON from Step 6b)
```

---

### Step 0 — Check the production-access requirement *(do this first)*

If the Play account is a **personal** account (not an organisation) created after
November 2023, Google requires a closed test with roughly **12 testers opted in
for 14 continuous days** before production access is granted. Organisation
accounts are exempt. Open the **Production access** card in Play Console — it is
the authority for this account, and the threshold has moved before (it was 20
testers before dropping to 12).

**The two conditions hold at the same time.** The 14-day clock effectively starts
the day the 12th tester opts in. Days spent at 8 testers bank no partial credit,
and if someone opts out and drops the count to 11, the run is at risk. So:

- **Recruit 14–16, not 12** — insurance against dropouts, not greed.
- **Use a Google Group as the tester list** rather than pasting addresses. People
  can then be added or removed in the group without cutting a new release.
- There is no "publish now, add testers later" path. Production access *is* the
  thing being gated; the closed test is the gate, not a parallel track.

**How Google counts a tester: opted-in Google accounts, not devices.** This
matters because of the POS rollout:

- One Google account signed in on 12 POS terminals counts as **1 tester**.
- Sideloaded APKs — `eas-apk-link.sh`, `adb install`, the `preview` profile —
  count for **zero**. The install has to arrive through Play, on the track, under
  an account that accepted the opt-in link.
- Google expects the test to be *meaningful*: testers who actually install and
  use the app. Stacking dummy accounts is the specific thing that review
  discretion exists to catch.

The upside: **the real users are the legitimate testers.** The merchants and
employees who will run this app each have their own Google account, and enrolling
them is exactly what the policy asks for. The planned POS rollout can *be* the
closed test — each terminal signed in under its operator's own account, opted in
through the link. That also surfaces real hardware bugs before production.

#### How testers actually get in

Plain steps, because this part is easy to get wrong:

1. **Collect each tester's Google account address.** The one they are signed into
   the Play Store with on the phone they will use. Not their phone number, not a
   different email they read mail on.
2. **Create a Google Group and put those addresses in it.** The group is made at
   [groups.google.com](https://groups.google.com) — **not** in Play Console.
   Play Console only asks for the group's email address; you manage the members
   on the Groups side. If Play Console will not accept the group, check the
   group's visibility settings and try again.
3. **In Play Console:** Closed testing → your track → Testers → paste the group
   address.
4. **Upload the .aab to that track and roll it out.** Play blocks the rollout
   until the declarations in Steps 1–3 below are finished, so do those too.
5. **Copy the opt-in link** from the track's Testers tab. It looks like
   `https://play.google.com/apps/testing/com.kmb.mobile`.
6. **Send that link to the testers yourself** — WhatsApp, SMS, email, whatever
   reaches them.
7. **Each tester opens the link and taps "Become a tester", then installs the app
   from Play.** Both actions are needed.

**Google sends no invitation emails.** Uploading the .aab does not notify anybody.
Nothing reaches a tester until you send the link.

**The link is a door, not a sign-up form.** It only works for people already in
the group. If someone who is not in the group opens it, Play tells them they are
not a tester — Google does not read their address from the click and add them.
This is why you need the emails first. (The version with no email list is *open*
testing, and open testing does **not** satisfy this requirement. There is no way
around collecting the addresses.)

**Order is flexible, the outcome is not.** Testers first or .aab first, either
way. What Play counts is people who have opted in *while a release is live on the
track*. Being in the group is not opting in.

#### Leaving the test

**Uninstalling the app does not remove a tester.** The account stays opted in and
still counts.

To actually leave, a tester opens the **same link you sent them** and taps
"Leave the program". That is the only self-service exit.

You can also remove someone yourself by taking them out of the Google Group. That
is the reason to use a group instead of pasted addresses: you fix the roster
without cutting a new release.

Do not treat the uninstall gap as a loophole. Google expects a real test. Twelve
accounts that opted in and never opened the app is exactly the pattern that gets
a production-access request refused.

#### Watching the clock

There is no email saying "the countdown has started". Open the **Production
access** card in Play Console — it shows the tester count and the days elapsed,
and it is the authority on the thresholds, which have changed before.

Start recruiting immediately and do Steps 1–3 while the clock counts down.

---

### Step 1 — Host the privacy policy

Play requires a **public HTTPS URL**. A Markdown file in the repo does not count.

- Source: `PRIVACY_POLICY.md`
- Before publishing, fix the placeholder in section 1 — it still contains the
  note *"Replace the contact email above with your official support address"*.
  It currently lists `etiennemaway@gmail.com`.
- Suggested home: a `/privacy` route in the dashboard (there is no
  `apps/dashboard/app/privacy` yet) served from the `kmb-talk.com` domain, or
  GitHub Pages if you would rather not touch the app.

The URL goes into both the store listing and the Data safety form.

---

### Step 2 — Retake the store screenshots — done, 1 Sep 2026

The three files in `apps/mobile/play-store/screenshots/` now come from the current
release APK, captured on `Medium_Phone_API_36.1` signed in as `@demo_kmb` against a
**local** API, so no demo data reached production. All three defects of the 24 May
set are gone: the primary is indigo, the bottom-tab labels read "Inventory" and
"Network" whole, and the sales rows read "Qty: 14" with one colon.

Two things worth carrying forward, both now encoded in scripts under
`apps/mobile/play-store/` rather than in prose:

- **`seed-demo.sh` creates the demo account.** It did not exist — that, not the
  capture, was what made this step drag. The script registers `demo_kmb`, sets the
  rate to 2900 FC/USD and books 10 products and 12 sales, writing only its own
  user's rows. It takes `API` and `DEMO_PASS` from the environment so it cannot be
  aimed at production by accident.
- **`pad-screenshots.py` handles the 2:1 rule.** The emulator captures 1080×2400 =
  2.22:1, over Play's **2:1 maximum**, so each is padded to 1200×2400. It pads by
  replicating the outermost pixel column, *not* by filling with a flat colour: the
  full-width tab bar is lighter than the page, so a flat fill left it visibly
  stopping 60px short of each edge in the old set. (The colour that fill used,
  `#0F172A`, is also stale — after the brand token sweep the dark background is
  `#090C18`.)

Retake the set after any UI change visible on the Home, Inventory or Sales tab.

---

### Step 3 — Manifest hygiene

**a. `ACCESS_FINE_LOCATION` — done, 27 Aug 2026.** Removed by
`apps/mobile/plugins/with-bt-no-location.js` (registered in `app.json`).

`react-native-bluetooth-classic` declares the permission in its *own* library
manifest, so the merger pulled it into the APK regardless of use — and this app
never uses it. Location gates Bluetooth **discovery** (actively scanning for
nearby radios, which on Android ≤ 11 can infer position).
`lib/bluetooth-printer.ts` only calls `getBondedDevices()`; pairing happens in
the OS Bluetooth settings and reading the already-paired list needs no location
on any API level. For POS that is also the better model — the printer stays
permanently paired to the terminal.

Note `tools:node="remove"` is what blocks the merge. Simply not declaring the
permission would not have worked, since the library still declares it.

**Do not raise `minSdk` to 31** — that was the other way to drop the permission,
and it is the wrong call here. Sunmi POS terminals commonly ship Android 7.1
through 11; `minSdk 31` would lock out the target hardware. Keep Expo's default
(24). The Sunmi built-in printer path (`lib/sunmi-printer.ts`) uses Sunmi's own
SDK and never touches Bluetooth, so none of this affects it.

If in-app device *discovery* is ever added, this plugin has to go — or better,
move to **CompanionDeviceManager**, which scans through a system dialog and
returns the chosen device with no location permission at all, on any API ≥ 26.
It needs a native module; `react-native-bluetooth-classic` does not expose it.

**Also fixed:** `requestBtPermissions()` asked for `BLUETOOTH_SCAN` alongside
`BLUETOOTH_CONNECT` and required *both* to be granted, so a user declining the
scan prompt broke printing outright — for a permission the app never exercises.
It now requests `BLUETOOTH_CONNECT` alone.

**b. `usesCleartextTraffic="true"` — still open.** Needed for the dev API at
`10.0.2.2:3000`, not for production, which is `https://api.kmb-talk.com/api`.
Turn it off for release builds so the "encrypted in transit" answer on the Data
safety form is clean.

---

### Step 4 — Build the AAB

```bash
cd apps/mobile
eas build --platform android --profile production
```

- Produces an **`.aab`** (`buildType: "app-bundle"`).
- `appVersionSource: "remote"` + `autoIncrement: true` means EAS owns the
  `versionCode` — do not hand-edit it. The user-facing `version` (`1.0.0`) stays
  in `app.json`.
- Signing uses the local keystore via `credentials.json`. EAS regenerates
  `android/` in the cloud from `app.json`, so the stale local folder is ignored.
- Watch the `EXPO_PUBLIC_API_URL` baked in: the `production` profile sets
  `https://api.kmb-talk.com/api`. The `.env` value (`10.0.2.2:3000`) is dev-only.

**Keystore warning.** With `credentialsSource: "local"` that keystore is the
**upload key**. Google holds the app signing key under Play App Signing; your
keystore is what proves an upload is yours. Lose the file or its passwords and
you need an upload-key reset from Google, which takes days. Copy
`~/kmb-android-signing-backup/` somewhere off this machine before uploading.

---

### Step 5 — Create the app in Play Console

- **App name:** KMB-Talk
- **Package:** `com.kmb.mobile` — **permanent**, can never be changed once a
  release exists
- Category: Business (or Finance)
- Free, no ads
- Default language, contact details, declarations

---

### Step 6 — First upload, manually

**6a.** The Google Play Developer API cannot create the *first* release of a new
app. Upload the `.aab` by hand: **Test and release → Internal testing → Create
new release**. `eas submit` only works once at least one build exists in the
Console.

**6b.** Then wire up automation for every release after this one. `eas.json`
points `submit.production.android.serviceAccountKeyPath` at
`./play-store-service-account.json` — **that file does not exist yet**. Create a
service account in Google Cloud, grant it access under Play Console → API access,
download the JSON to `apps/mobile/play-store-service-account.json`. It is already
gitignored; never commit it.

---

### Step 7 — Declarations

| Section | What this app needs |
|---|---|
| **App access** | The app is login-gated. Supply working demo credentials or review fails immediately. |
| **Data safety** | Declare: account identity (name, phone), financial records (sales, debts, salaries, expenses), device identifiers for push. State encryption in transit (see Step 3b) and whether data can be deleted. Must match `PRIVACY_POLICY.md`. |
| **Content rating** | Questionnaire — business tool, no objectionable content. |
| **Target audience** | Adults; not designed for children. |
| **Ads** | None. |
| **Permissions** | Justify anything sensitive left after Step 3. |

---

### Step 8 — Test, then roll out

Internal testing → closed testing → open testing → production. Install the Play
build yourself first: it is the first artefact signed and processed exactly the
way users receive it, and the first real check that the production API URL,
notifications and printing all work outside the emulator.

If Step 0 flagged the tester requirement, closed testing is where the 14 days are
served.

Then: **Production → Create release → Review release → Start rollout.**

---

### Step 9 — Subsequent releases

```bash
cd apps/mobile
pnpm version:bump                                              # 1.0.0 → 1.0.1, committed
eas build   --platform android --profile production
eas submit  --platform android --profile production --latest   # track: production, status: completed
```

`pnpm version:bump` edits `expo.version` in `app.json` and nothing else. The
version name runs as an odometer — each segment 0-9, carrying left:

```
1.0.0 → 1.0.1 → … → 1.0.9 → 1.1.0 → … → 1.9.9 → 2.0.0
```

`--minor` and `--major` jump a level deliberately (a big release, a rewrite);
`--set 2.0.0` forces an exact value; `--dry-run` prints without writing. The
versionCode needs no attention — EAS increments it on every build.

Then, once the release is live on Play, tell the API about it so installed
apps show the update banner (see "Telling users to update" in
`apps/mobile/CLAUDE.md`):

```bash
# on the VPS — pass only the build number; the version name is read from app.json
cd /var/www/ecommerce/apps/api
pnpm mobile:version 6 "Faster sales screen" "Écran des ventes plus rapide"
```

That reads `expo.version` from `apps/mobile/app.json` and writes it, along with
the build number (plus the optional notes), into `apps/api/.env` as
`MOBILE_ANDROID_LATEST_VERSION` / `MOBILE_ANDROID_LATEST_BUILD`, then restarts
`kmb-api`. Full details in `VPS_DEPLOYMENT.md` → "Telling the app about a new
mobile release".

Both, because they fail differently. `expo.version` in `apps/mobile/app.json`
is a **manual** edit — it stayed `1.0.0` through versionCodes 3, 4 and 5, which
would have made those releases invisible to the update check — while the
versionCode is incremented by EAS on every build and cannot be forgotten. Bump
`expo.version` as part of preparing the release (it is the number users and
support quote, and the only one the banner can name).

Only raise `MOBILE_ANDROID_MIN_VERSION` when an older build genuinely cannot
work any more — it puts every install below it behind a full-screen, dismissal-
proof update wall.

JS-only changes can skip the store entirely — `expo-updates` is configured
(`runtimeVersion.policy: "appVersion"`, channel `production`):

```bash
eas update --branch production --message "what changed"
```

Installed apps download it in the background and the home-tab banner offers a
one-tap restart. A native change, a dependency with native code, or a version
bump still needs a new build and a new Play release.

---

## Quick reference

| Fact | Value |
|---|---|
| App name | KMB-Talk |
| Package / bundle id | `com.kmb.mobile` (permanent) |
| Expo slug | `trading-app` |
| EAS project id | `e13f95c5-e462-4ab6-9fc7-6beb8a1946f5` |
| Version | `1.0.0` (`app.json`); versionCode auto-incremented by EAS |
| Production API | `https://api.kmb-talk.com/api` |
| Upload keystore | `~/kmb-android-signing-backup/release.keystore`, alias `kmb-release` |
| Update channel | `production` |
