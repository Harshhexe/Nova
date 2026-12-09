# NOVA

**Your beautiful browser.** NOVA is a Chromium-based browser for macOS with a slim vertical tab rail, search from anywhere, and a customizable start page.

[Download the macOS preview](https://github.com/Harshhexe/Nova/releases/tag/v1.0.0-preview.14) · [Explore NOVA](https://harshhexe.github.io/Nova/) · [Open the web dashboard](https://the-nova-web.vercel.app/)

![NOVA on macOS with the vertical tab rail, translucent navigation controls, and an aurora dashboard](docs/assets/dashboard.webp)

## Install on macOS

The preview is built for **Apple Silicon Macs running macOS 13 or later**.

1. Download [NOVA-mac-arm64.dmg](https://github.com/Harshhexe/Nova/releases/download/v1.0.0-preview.14/NOVA-mac-arm64.dmg).
2. Open the disk image and drag **NOVA** into **Applications**.
3. Launch NOVA from Applications. The first run asks what to call you and walks through the dashboard, sidebar, and gestures.

The preview is ad-hoc signed and unnotarized. macOS may block it under your security policy. You can also run NOVA from source using the commands below.

## Browse with NOVA

- **Vertical tabs.** Navigate by site icon, drag up to three sites into sidebar Favorites, and choose which controls appear in the sidebar and toolbar.
- **Search from anywhere.** Press **⌘K** for search, website addresses, recent searches, and live suggestions when enabled.
- **Trackpad gestures.** Swipe with two fingers to go back or forward. Pinch in to open Tab Overview, then hover over a tab and pinch out to open it. Toggle each gesture in Browser Settings.
- **Your dashboard.** Pick an animated wallpaper, set your weather city, and organize shortcuts into folders.
- **Browser essentials.** Use private windows, find-in-page with match navigation, download controls, per-site permissions, saved logins and autofill, or built-in ad and tracker blocking with site exceptions.
- **Updates.** In Preview 2 and later, an icon appears above Settings when a newer version is available. Click it and choose **Update and relaunch** to install.
- **Media controls.** Hover over the playing media tile above Settings for artwork, playback controls, and a seekable timeline when the site exposes them.

| Shortcut | Action |
| --- | --- |
| **⌘K** | Open search |
| **⌘T** | New tab |
| **⌘⇧N** | New private window |
| **⌘⇧S** | Toggle sidebar |
| **⌘⇧\** | Show Tab Overview |

### Passkeys in the macOS preview

NOVA can create and use local passkeys in regular tabs and installed web apps. It encrypts them with OS-backed storage and uses Touch ID when a site requests user verification and Touch ID is available. **Use another authenticator** opens Chromium’s security key flow.

If a website requires an Apple Passwords passkey, use **File → Open Page in Safari** from a regular NOVA window. Sign-in in Safari uses Safari’s own session. Browser-wide Apple Passwords support inside NOVA requires [Apple’s browser passkey entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential) and an integration with Apple's browser authentication APIs.

- **Settings → Browser Settings → Safety** groups HTTPS-only mode, phishing protection, and executable download warnings. Phishing checks happen locally against the downloaded [PhishDestroy active list](https://github.com/phishdestroy/destroylist). NOVA shows when it is still waiting for the first list.
- **File → Install This Site as an App** creates a macOS app in `~/Applications/NOVA Web Apps`. Each site opens in a separate window with its own cookies and storage. Open or remove the launcher through **File → Show Installed Web Apps**.
- **View → Translate Page** offers ten target languages. In a regular tab, NOVA asks before opening a translated copy of a public page via [Google Translate](https://support.google.com/translate/answer/2534559). Private windows use on-device translation when a language model is available.

NOVA’s saved logins are encrypted locally with Electron’s OS-backed storage. Support for Apple Passwords across websites requires [Apple’s managed browser entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential) and an implementation that uses the browser authorization APIs.

## Use the dashboard in Chrome

Install [New Tab Redirect](https://chromewebstore.google.com/detail/new-tab-redirect/icpgjfneehieebagbmdbhnlpiopdcmna?hl=en-US). In Chrome, open **Extensions → New Tab Redirect → Extension options**, set the redirect URL to `https://the-nova-web.vercel.app/`, and save. Use a single extension to control new tabs.

Dashboard shortcuts, folders, and preferences stay in the browser profile under that URL. Uploaded wallpapers are stored locally in IndexedDB. Export your setup from **Customize → Privacy & Data** before clearing site data or moving to a different browser profile. Suggestions and weather use network services when enabled.

## Run from source

Use Node.js 22 or newer. The desktop build and packaging commands require macOS with Xcode Command Line Tools.

```sh
npm ci
npm run browser       # Build and open the desktop browser
npm run package:mac   # Build a preview DMG in release/
npm test              # Run the project tests
```

Run `npm run dev` for the Vite dashboard and `npm start` for its local suggestions server. `npm run build` writes the web bundle to `dist/`. Vercel deployments use the serverless handler at `api/suggest.js` as well as the web bundle. `npm run package:extension` builds the standalone new-tab extension.

The launch site lives in `docs/` and publishes to GitHub Pages. Preview it locally with `python3 -m http.server 4181 --directory docs`.

Desktop updates use GitHub Releases. Match the release tag to the packaged version, such as `v1.0.0-preview.14`, and attach the `NOVA-mac-arm64.dmg` produced by the build.

### Widevine on macOS

NOVA uses [castLabs Electron 45.5.0+wvcus](https://github.com/castlabs/electron-releases/releases/tag/v45.5.0%2Bwvcus). Its npm dependency pins the release commit. On first launch, NOVA allows up to 15 seconds for the component updater to initialize Widevine before opening the browser. A first download can need more time. Relaunch after it finishes if protected playback is unavailable.

Production VMP signing uses [castLabs EVS](https://github.com/castlabs/electron-releases/wiki/EVS). Set up the EVS account interactively in Terminal so passwords and confirmation codes stay out of the project.

```sh
python3 -m venv ~/.venvs/nova-evs
source ~/.venvs/nova-evs/bin/activate
python3 -m pip install castlabs-evs
python3 -m castlabs_evs.account signup
python3 -m castlabs_evs.account confirm-signup
python3 -m castlabs_evs.account reauth
npm run package:mac
```

Existing EVS users can start with `reauth`. Set `NOVA_EVS_PYTHON` to the virtual environment's Python executable when building outside the activated environment. Packaging checks EVS authorization, signs the packaged app with EVS, and then applies and verifies the ad-hoc macOS signature. `NOVA_SKIP_VMP=1 npm run package:mac` produces a separate `NOVA-mac-<arch>-ui-only.dmg` for local testing.

Open the packaged NOVA app and use the [castLabs Widevine VMP Lab](https://castlabs.github.io/wv-vmp-lab/) to load protected test content. Check that its log shows the CDM version and a verified platform status. Then open JioHotstar in a regular NOVA window, sign in with your own account, and play a protected title. The lab verifies CDM and VMP behavior. JioHotstar, Netflix, and Prime Video each make their own playback and browser eligibility decisions.

To publish a smaller update, run `node scripts/package-delta.mjs OLD.app NEW.app` with the app bundles from the corresponding DMGs. Attach the resulting `.delta.gz` file beside the full DMG. NOVA uses the delta when it matches the installed version and falls back to the full DMG if verification fails.
