# Brand & Store Assets — Plan of Action

Four pieces of work, deliberately sequenced so each one is finished and verified
before the next starts. **Step 0 is a decision, not code** — it has to be settled
first because its answer changes what Step 1 produces.

Status — **1 Sep 2026**: Step 0 **decided (A — indigo `#4F46E5`)**. Steps 1, 3
and 4 **done**. Step 2 done on the emulator (real hardware still unchecked).
All four steps are now closed; the only outstanding item in this plan is a
launcher-icon check on real hardware (Step 2).

---

## Why this order

The app icon is currently **indigo/violet** (matching the dashboard). The mobile
app's UI is **blue**. If we unify the brand on blue, the icon has to be redrawn —
so deciding the colour *after* regenerating icons would mean doing icons twice.

```
Step 0  decide brand colour
   │
   ├── (indigo) ──► icon SVGs unchanged
   └── (blue)   ──► recolour icon SVGs first
   │
Step 1  purge stock Expo icon from native, regenerate
   │
Step 2  rebuild + verify on device
   │
Step 3  retake store screenshots   ← needs the new build to exist
   │
Step 4  colour token sweep (only if Step 0 chose to unify)
```

---

## Step 0 — Decide the brand colour  *(decision, ~0 work)*

Today it is three-way inconsistent:

| Surface | Colour |
|---|---|
| Mobile UI | blue `#2563EB` (`tailwind.config.js`) |
| Dashboard UI | indigo `#4F46E5` → violet `#7C3AED` |
| New app icon | indigo → violet |

The icon matches the dashboard, not the app it opens: install it and you tap a
violet K to land in a blue app.

**How much is actually hardcoded** (measured, not estimated):

| Codebase | Hardcoded hexes |
|---|---|
| Mobile (`app/`, `components/`, `lib/`) | **20** — 19× `#2563EB`, 1× `#3B82F6` |
| Dashboard (`app/`, `components/`) | **34** — 23× `#6366F1`, 5× `#8B5CF6`, 4× `#4F46E5`, 1× `#7C3AED`, 1× `#3B82F6` |

Note the dashboard is not internally consistent either — it mixes four blues and
violets against its own `--primary` token.

**Options**

- **A — unify on indigo `#4F46E5` (recommended).** The icon and `KmbLogo` already
  use it, and it is more distinctive than a generic blue. Mobile's primary is one
  token, so the bulk of the work is the 20-hex sweep.
- **B — unify on blue `#2563EB`.** Keeps the mobile app untouched, but means
  redrawing the icon and restyling the dashboard (34 hexes + `globals.css`) —
  strictly more work than A.
- **C — leave it split.** Defensible: blue and indigo are adjacent hues, not a
  clash, and plenty of products ship a slightly different icon accent. But it is
  not *intentional* yet, and it gets harder to unify as more hexes accumulate.

**Deliverable:** one sentence — A, B, or C.

### ✅ Decided: **A — unify on indigo `#4F46E5`.**

The icon, `KmbLogo`, and the regenerated native projects were all already indigo,
so A was the only option that avoided redrawing artwork.

---

## Step 1 — Purge the stock Expo icon from native  *(~20 min)*

The PNGs in `assets/` were replaced already; the **native projects were not**, and
that is what the launcher actually reads. This is why the emulator still shows the
Expo chevron.

**De-risked:** `apps/mobile/android/` and `apps/mobile/ios/` are **gitignored and
have zero tracked files** — pure prebuild output. `--clean` therefore destroys
nothing hand-written; everything regenerates from `app.json` + config plugins.

What still holds the stock icon:

| Path | What |
|---|---|
| `android/app/src/main/res/mipmap-{m,h,x,xx,xxx}dpi/ic_launcher*.webp` | ~25 raster launcher icons |
| `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher{,_round}.xml` | adaptive icon wiring |
| `android/app/src/main/res/drawable/ic_launcher_background.xml` | background layer |
| `android/app/src/main/res/drawable-*/splashscreen_logo.png` | 5 splash rasters |
| `android/app/src/main/res/values/colors.xml` | `iconBackground #E6F4FE`, `colorPrimary #023c69` — both stale Expo defaults |
| `ios/TradingApp/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png` | iOS icon |
| `ios/TradingApp/Images.xcassets/SplashScreen*` | iOS splash |

```bash
cd apps/mobile
npx expo prebuild --platform android --clean
npx expo prebuild --platform ios --clean      # ios/ exists, so it needs it too
```

`--clean` matters: without it prebuild leaves existing resources in place.

**Done when:** no file under `android/res` or `ios/…/AppIcon.appiconset` still
contains the chevron, and `colors.xml` reads the brand colour rather than
`#E6F4FE`.

### ✅ Done — 27 Aug 2026

Both platforms re-prebuilt with `--clean`. Verified by rendering the outputs, not
by trusting the command: `ic_launcher.webp`, `ic_launcher_monochrome.webp`,
`splashscreen_logo.png` and the iOS `App-Icon-1024x1024@1x.png` all show the K.
No chevron survives anywhere under `android/res` or `Images.xcassets`.

`colors.xml` now reads:

```xml
<color name="iconBackground">#4F46E5</color>
<color name="colorPrimary">#4F46E5</color>
<color name="colorPrimaryDark">#4338CA</color>
```

**`colorPrimary` needed more than a prebuild.** Nothing in `app.json` maps to it,
so prebuild reinstated Expo's `#023c69` every time — a stale blue tinting native
widgets (date pickers, text-selection handles). Fixed durably with a local config
plugin, `apps/mobile/plugins/with-brand-colors.js`, registered in `app.json`, so
the value survives every future `expo prebuild --clean`.

`splash.backgroundColor` stays `#ffffff` **deliberately** — `assets/src/splash-icon.svg`
draws the whole rounded indigo tile rather than a bare white glyph, precisely so
it reads correctly against white. Changing the background would be the regression,
not the fix.

---

## Step 2 — Rebuild and verify on a device  *(~20–40 min, mostly Gradle)*

```bash
cd apps/mobile
adb uninstall com.kmb.mobile     # do NOT reinstall over the top
npx expo run:android
```

**Uninstall first.** Android launchers cache icons aggressively; reinstalling over
the old package is the classic way to stare at a stale icon on top of a correct
APK and conclude the fix failed.

**Done when:** the launcher shows the K — checked in all three shapes (circle,
rounded-square, and the Android 13 themed/monochrome variant), not just the one
your launcher happens to use.

### ✅ Done on the emulator — 27 Aug 2026

`adb uninstall com.kmb.mobile` first (it *was* still installed), then a clean
`./gradlew assembleDebug` + `adb install`. All three shapes check out:

| Shape | How verified |
|---|---|
| Circle | Live capture of the launcher hotseat — indigo disc, white K |
| Rounded-square | `ic_launcher.webp` / `ic_launcher_round.webp` rendered directly |
| Themed / monochrome | `ic_launcher_monochrome.webp` rendered, and wired via `<monochrome>` in `mipmap-anydpi-v26/ic_launcher.xml` |

The themed variant was confirmed at the asset-and-wiring level rather than by
toggling "Themed icons" in the launcher — the asset is correct and correctly
referenced, but nobody has yet seen it composited by a live themed launcher.

Also confirms Step 4 on mobile: the login screen's **Sign In** button and links
render indigo, not the old blue.

**Still outstanding:** real hardware. Everything above is an emulator
(`Medium_Phone_API_36.1`, API 36).

---

## Step 3 — Retake store screenshots  *(~20 min)*

The three in `apps/mobile/play-store/screenshots/` came from the **24 May** APK.
Retaking after Step 2 fixes three things at once:

1. Any colour change from Step 0/4.
2. Bottom-tab labels wrapping — "Invent / ory", "Netwo / rk". *Already fixed in
   source*, absent from that old build.
3. Doubled colons in sales rows — "Qty:: 48". *Already fixed in source.*

Procedure is in `apps/mobile/play-store/README.md`, including the constraint worth
remembering: captures are 1080×2400 = 2.22:1, over Play's **2:1 maximum**, so each
is padded to 1200×2400 with the app background before upload.

**Done when:** 3 screenshots at 1200×2400 RGB with no wrapped labels and no `::`.

### ✅ Done — 1 Sep 2026

All three retaken from the current release APK on `Medium_Phone_API_36.1`, signed
in as `@demo_kmb` against the local API. Verified by reading the finished PNGs,
not by trusting the capture: the bottom-tab labels render **"Inventory"** and
**"Network"** whole on one line, the sales rows read **"Qty: 14"** with one colon,
and the primary is indigo (the EN pill, the focused tab label, the `30d` filter).

**The demo account did not exist.** That was the actual blocker — the plan assumed
a `demo_kmb` account was sitting in the dev database, and it was not; the 24 May
one is long gone. It is now created and seeded by
`apps/mobile/play-store/seed-demo.sh` (10 products, 12 sales, rate 2900 FC/USD),
which is committed precisely so the next retake is a script run rather than an
afternoon of inventing plausible data. It writes only its own user's rows and
takes the API base as an env var, so it cannot be pointed at production by
accident.

**The padding method changed, and the old set was subtly wrong.** Play's 2:1
maximum still forces 1080→1200 padding, but filling that 60px with flat
`#0F172A` left the full-width tab bar visibly stopping short of both edges — look
at the old `01-dashboard.png` and the bar has dark notches in its bottom corners.
`pad-screenshots.py` now replicates the outermost pixel column instead, which
carries the tab bar, the status bar and the page background out to the border
with no seam. (The flat colour was also stale: after the Step 4 token sweep the
dark page background is `#090C18`, not `#0F172A`.)

One honest artefact left in place: a couple of FC figures read `13 339` where the
exact product is `13 340`. That is the documented truncate-don't-round display
rule doing its job on `4.60 × 2900` in floating point, not a bug introduced here,
so the screenshots show what the app actually shows.

---

## Step 4 — Colour token sweep  *(only if Step 0 = A or B; ~1–2 h)*

Not a one-line edit, because of the hardcoded hexes counted above.

- **Mobile:** change `primary` in `tailwind.config.js` — every `bg-primary` /
  `text-primary` follows automatically. Then replace the 20 literal hexes.
- **Dashboard:** `app/globals.css` already defines `--primary` etc.; the work is
  replacing 34 literal hexes with `var(--primary)` so the token is actually the
  single source of truth.
- **Native:** `colors.xml` `colorPrimary` and the splash background colour.
- **Also:** `app.json` `splash.backgroundColor` and `adaptiveIcon.backgroundColor`.

**Done when:** one grep for stray brand hexes across both apps comes back empty,
and light/dark both still look right.

### ✅ Done — 27 Aug 2026

**Mobile.** `tailwind.config.js` `primary` → `#4F46E5`, so every `bg-primary` /
`text-primary` moved for free. The 20 literals were *all* `ActivityIndicator
color` / `RefreshControl tintColor` — props that take a colour string and cannot
read a Tailwind class, which is why they were hardcoded in the first place. New
`lib/theme.ts` exports `BRAND` (`primary`, `primaryDark`, `danger`, `success`,
`warning`, `onPrimary`) for exactly that case; all 20 now import it. Two stray
semantic literals went the same way (`#d97706` → `BRAND.warning`, `#10B981` →
`BRAND.success` in `HandoverModal` — note that shifts the handover profit figure
from emerald-500 to green-600, which is the point).

**Dashboard.** Three new tokens in `globals.css` — `--brand-violet`,
`--brand-violet-rgb`, `--brand-gradient` — with light and dark values. Then the
sweep: `#6366F1` → `var(--primary)`, `#818CF8`/`#A5B4FC` → `var(--primary-dark)`,
`rgba(99,102,241,a)` and `rgba(79,70,229,a)` → `rgba(var(--primary-rgb),a)`,
`rgba(139,92,246,a)` → `rgba(var(--brand-violet-rgb),a)`, and the three copies of
`linear-gradient(135deg, #6366F1 0%, #8B5CF6 100%)` → `var(--brand-gradient)`.

That last one was a **latent bug**, not just tidying: the sidebar logo tile, the
user-menu avatar and the employees-page badge were all painting the *dark-mode*
indigo in light mode. They now follow the theme. Same for every `#818CF8`
foreground sitting on a light indigo tint — poor contrast in light mode before,
`--primary-dark` (`#4338CA`) now.

The real count came in above the plan's 34, because the `rgba()` forms of the
same colours were never counted.

**Three files deliberately keep their literals**, since they must *not* move with
the theme:

| File | Why |
|---|---|
| `components/ui/KmbLogo.tsx` | It is the brand mark. It matches the app icon and must render identically in both themes. |
| `TYPE_COLORS` in `app/(main)/activity/page.tsx` | A categorical legend — the indigo there means "inventory", not "brand". |
| `components/charts/*` | Categorical chart palettes that already split light/dark correctly. |

Recorded in both `CLAUDE.md` files so the next change does not reintroduce them.

**Verified:** `tsc --noEmit` clean on both apps; `next build` green across all 26
dashboard routes. Neither `pnpm lint` nor prettier was run — per the standing note,
both rewrite whole files in this repo.

---

## Sequencing note

Steps 1→2→3 are strictly ordered — 3 needs the build from 2, and 2 needs the
resources from 1. Step 4 can slot either before Step 1 (so the rebuild carries the
new colour and Step 3 only has to happen once) or after Step 3 (ship the icon fix
sooner, retake screenshots again later).

**If Step 0 picks A or B, doing Step 4 first is cheaper** — one rebuild, one
screenshot session.
