# compandra. iPhone & iPad App Setup

The iOS app is a native Capacitor shell (`ios/`) around the compandra. web app. It runs on iPhone and iPad.

## How It Works

- **Live Mode (Default):** the app opens `https://compandra.merch-labs.io` inside the native shell. Every Netlify deploy updates the app on every device. No rebuild or new TestFlight upload is needed for normal changes.
- **Offline:** the site is listed as an App-Bound Domain, which lets its service worker run inside the app, so events opened before still load without a connection. If the app has never loaded online, it shows a "No Connection" page.
- **Sign-In:** email and password, or the emailed code. Google's sign-in page refuses to run inside apps, so the Google and Apple buttons are hidden in the app (they stay on the website). Anyone who signed up with Google can set a password under Profile on the website, then use it in the app.
- **Bundled Mode (Optional):** `COMPANDRA_BUNDLED=1 npm run ios` ships the web files inside the app. Then every web change needs a new build, and invitation links need extra work. Not recommended.

Rebuild only when native pieces change: plugins, icon, splash, Info.plist, or `capacitor.config.ts`.

## Cloud Build (No Mac Needed) — Recommended

`.github/workflows/ios-testflight.yml` builds the app on a GitHub-hosted Mac and uploads it to TestFlight. It is the same workflow RipFit uses.

1. **App Store Connect → Apps → + New App:** platform iOS, name `compandra.` (Apple needs the name to be unique; try `compandra. Family Planner` if it's taken), bundle ID `io.merchlabs.compandra`, SKU `compandra`. If the bundle ID isn't in the list, create it at developer.apple.com → Certificates, IDs & Profiles → Identifiers → +.
2. **Repo secrets** (GitHub → compandra → Settings → Secrets and variables → Actions): `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_API_KEY` (full `.p8` contents). Use the same values as the RipFit repo.
3. **Run it:** GitHub → Actions → **iOS → TestFlight** → **Run workflow**. It also runs on its own when `ios/`, `capacitor.config.ts`, or the iOS asset script change on `main`.
4. **Testers:** App Store Connect → compandra. → TestFlight → Internal Testing → add people from your developer team. Each person installs **TestFlight**, accepts the invite, and taps Install.

The build number is the workflow run number. Export compliance is pre-answered (`ITSAppUsesNonExemptEncryption = NO`). TestFlight builds expire after 90 days; run the workflow again before then.

## Manual Build on a Mac (Fallback)

```bash
npm ci
cp .env.example .env    # the two VITE_ values from Netlify
npm run ios             # builds, syncs, opens Xcode
```

In Xcode: App target → Signing & Capabilities → pick your Team → Run on a plugged-in iPhone, or Product → Archive → Distribute App → App Store Connect.

## Changing the Icon or Splash

Edit `scripts/generate-ios-assets.mjs`, run `npm run ios:assets`, then commit. The workflow rebuilds automatically.

## Before a Public App Store Release

TestFlight doesn't need these, but App Review does:

- **Delete account inside the app.** Apple requires it for apps with sign-in. Today it is by email request only.
- **Sign in with Apple**, if Google sign-in is ever offered inside the app.
- Screenshots, description, and the privacy policy link (`https://compandra.merch-labs.io/privacy.html`).
