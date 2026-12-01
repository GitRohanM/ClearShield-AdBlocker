# ClearShield Ad Blocker

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](#browser-specific-handling--dnr-limits)
[![Privacy: Zero Telemetry](https://img.shields.io/badge/Privacy-Zero%20Telemetry-brightgreen.svg)](PRIVACY.md)

An open-source, lightweight, privacy-respecting, cross-browser ad and tracker blocker built from a single TypeScript codebase. Runs on **Chrome, Edge, Brave, Opera (Chromium)**, **Firefox**, and **Safari** (via Safari Web Extension conversion).

- **Zero telemetry, zero analytics, zero remote code execution**
- **Native `declarativeNetRequest` (MV3)** static & dynamic network blocking
- **Low-overhead cosmetic filtering** via `document_start` native CSS injection + throttled `MutationObserver`
- **Isolated YouTube module** (`document_start`, `MAIN`-world player/SPA sanitizer + cosmetic rules + anti-adblock handling + its own Options toggle & data-only config)
- **Feature detection over browser sniffing** for DNR limits and WebExtension APIs

---

## Project Structure

```text
├── lists/                   # Source EasyList / uBlock-style filter lists
│   ├── ads.txt
│   ├── trackers.txt
│   ├── annoyances.txt
│   └── youtube.txt          # Network rules, cosmetic selectors, & !@yt-* data directives
├── rules/                   # Generated declarative JSON bundled into each build
├── scripts/
│   ├── build.ts             # Multi-target esbuild pipeline -> dist/{chromium,firefox,safari-src}
│   ├── generate-manifest.ts # Per-target MV3 manifest generator
│   ├── convert-filters.ts   # EasyList/uBlock -> DNR JSON + cosmetic JSON + youtube-config.json
│   └── generate-icons.mjs   # Pure-Node lossless PNG icon generator (active & paused icons)
├── src/
│   ├── shared/              # webextension-polyfill facade, feature detection, storage, rule parser
│   ├── background/          # DNR manager, per-tab stats, opt-in data-only list updater
│   ├── content/             # Generic & per-domain cosmetic CSS filter
│   ├── youtube/             # Isolated YouTube module (config schema, sanitizer, ISOLATED + MAIN)
│   ├── popup/               # Accessible light/dark popup UI
│   └── options/             # Accessible light/dark options page
└── tests/                   # Automated unit tests (`node:test`)
```

---

## Build Commands

Requires **Node.js 20+** and **npm**.

```bash
# Install dependencies
npm install

# Generate icons, convert filter lists, and build all three targets
npm run build:all

# Or build individual browser targets
npm run build:chromium    # -> dist/chromium
npm run build:firefox     # -> dist/firefox
npm run build:safari      # -> dist/safari-src
npm run build:universal   # -> dist/universal + dist/clearshield-universal.zip (one package for all browsers)
npm run build:userscript  # -> dist/clearshield.user.js (single standalone file for userscript managers)

# Regenerate DNR / cosmetic / YouTube JSON from lists/*.txt (or upstream EasyList files)
npm run convert-filters
# Example with custom upstream EasyList/EasyPrivacy files and explicit rule cap:
# npx tsx scripts/convert-filters.ts --ads ./easylist.txt --trackers ./easyprivacy.txt --max-rules 25000

# Typecheck & run automated tests
npm run typecheck
npm test
```

For production minified bundles (no inline sourcemaps), set `NODE_ENV=production` before building (e.g. `NODE_ENV=production npm run build:all` on macOS/Linux, or `$env:NODE_ENV="production"; npm run build:all` in PowerShell).

---

## Permissions Explained (Minimal Privilege)

ClearShield requests the minimum permissions required and collects **no** browsing history or telemetry:

| Permission | Purpose |
| :--- | :--- |
| `declarativeNetRequest` | Blocks ad/tracker requests and applies per-site allowlist exceptions natively inside the browser's network engine without giving the extension access to request/response bodies. |
| `storage` | Stores compact preferences (`storage.sync`: global toggle, enabled lists, allowlist, YouTube toggles, theme) and larger local data (`storage.local`: custom rules, bundled/cached cosmetic rules, YouTube data config). |
| `activeTab` | Transiently granted **only when you click the toolbar icon**. Lets the popup read the active tab's hostname (for one-click site pause) and query `declarativeNetRequest.getMatchedRules({ tabId })` in production without requesting broad `tabs` or `declarativeNetRequestFeedback` permissions. |
| `optional_host_permissions` (`https://*/*`) | **Not requested at install time.** Requested per-origin on demand only if you manually add and update a remote HTTPS data-only filter list URL in Options. |
| Static `content_scripts` matches | `http://*/*` & `https://*/*` for cosmetic ad hiding; `*://*.youtube.com/*` for the isolated YouTube module. |

Not requested: `tabs`, `webRequest`, `cookies`, `history`, `declarativeNetRequestFeedback`.

---

## Browser-Specific Handling & DNR Limits

ClearShield uses **runtime feature detection** (`src/shared/capabilities.ts`) rather than `navigator.userAgent` sniffing:

| Capability / Limit | Chromium (111+) | Firefox (128+) | Safari (16.4+ / 18+) | How ClearShield Handles It |
| :--- | :--- | :--- | :--- | :--- |
| Background context | MV3 `service_worker` | MV3 `background.scripts` (event page) | MV3 `service_worker` | Generated per target in `scripts/generate-manifest.ts`; all listeners registered synchronously at top level; ephemeral state stored in `storage.session` (with in-memory fallback). |
| Guaranteed static DNR rules | 30,000 | 30,000 | 30,000 (WebKit memory caps apply) | `scripts/convert-filters.ts` enforces a default 25,000 combined static cap, prioritizing exceptions & domain-anchored rules (`\|\|domain^`) first. |
| Dynamic DNR rules | 30,000 (`MAX_NUMBER_OF_DYNAMIC_RULES`) | 5,000 (`MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES`) | 5,000–30,000 (version-dependent) | Probes engine constants at runtime with a 5,000 floor; prioritizes allowlist rules (`100–999`) before custom rules (`1000+`) and surfaces quota usage in Options. |
| Regex DNR rules | 1,000 (RE2) | 1,000 (RE2) | WebKit Oniguruma | Rejects lookarounds, backreferences, and nested quantifiers in `isCrossBrowserSafeRegex()` so rules compile on both RE2 and Oniguruma. |
| Action count badge | `setExtensionActionOptions` | Supported | Supported (partial in older builds) | Feature-detected (`typeof dnr.setExtensionActionOptions === 'function'`). |
| Per-tab matched rule count | `getMatchedRules({ tabId })` via `activeTab` | Supported via `activeTab` | Varies by version | Feature-detected inside `try/catch`; falls back cleanly to toolbar badge hint + cosmetic/YouTube counts. |
| YouTube `world: "MAIN"` | Native static manifest | Native static manifest (FF 128+) | Native in Safari 18+; older WebKit varies | `youtube-isolated.ts` checks a DOM ready attribute set by `youtube-main.ts` and injects the YouTube-scoped `web_accessible_resources` script fallback only if needed. |

---

## Installing / Loading Unpacked in Each Browser

### 0. One Universal Package / Single-File Options
- **Universal Extension (`dist/universal/` & `dist/clearshield-universal.zip`)**: Built with `npm run build:universal` using the WECG/MDN cross-browser manifest (`background.service_worker` + `background.scripts`). Load `dist/universal` directly in Chrome/Edge/Brave/Opera 121+, load `dist/universal/manifest.json` in Firefox 128+ (`about:debugging`), or pass `dist/universal` to `xcrun safari-web-extension-converter`. *(For store uploads, the per-browser builds remain preferred to keep manifests warning-free.)*
- **Single-File Userscript (`dist/clearshield.user.js`)**: Built with `npm run build:userscript`. Install this one `.user.js` file in Tampermonkey, Violentmonkey, or Safari Userscripts for cosmetic blocking, page-level fetch blocking, and YouTube ad stripping across any browser (`Alt+Shift+C` toggles pause per site). Note: browser security sandboxes prevent userscripts from using native `declarativeNetRequest`, so the full extension provides stronger network-level blocking.

### 1. Google Chrome, Microsoft Edge, Brave, Opera (Chromium)
1. Run `npm run build:all` (or `npm run build:chromium`).
2. Open the extensions management page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Opera: `opera://extensions`
3. Enable **Developer mode**.
4. Click **Load unpacked** and select `dist/chromium`.
5. Pin **ClearShield** to the toolbar to see the native per-tab blocked badge and access the popup.

### 2. Mozilla Firefox (128+)
1. Run `npm run build:all` (or `npm run build:firefox`).
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.
4. Note: In Firefox MV3, grant site access for cosmetic filtering via the Extensions toolbar button if prompted (or in `about:addons` → ClearShield → **Permissions** → enable "Access your data for all websites").

### 3. Apple Safari (macOS & iOS via Xcode)
1. Run `npm run build:all` (or `npm run build:safari`) to generate `dist/safari-src`.
2. On macOS with Xcode 15+ installed, convert `dist/safari-src` into an Xcode Safari Web Extension project:
   ```bash
   xcrun safari-web-extension-converter dist/safari-src \
     --project-location ./dist/safari-xcode \
     --app-name "ClearShield" \
     --bundle-identifier com.clearshield.adblocker \
     --swift \
     --force
   ```
   - Add `--macos-only` if you only want a macOS app, or omit it to generate a universal macOS + iOS project.
3. Open `./dist/safari-xcode/ClearShield/ClearShield.xcodeproj` in Xcode.
4. Select your Apple Development team under **Signing & Capabilities** for both the host app and extension targets, then press **Run (⌘R)**.
5. For local unsigned testing in Safari:
   - Enable **Safari → Settings → Advanced → Show features for web developers**.
   - Enable **Develop → Allow Unsigned Extensions**.
   - Enable **ClearShield** in **Safari → Settings → Extensions** and allow access on websites.

---

## Isolated YouTube Module & Data-Only Updates

All YouTube logic lives strictly inside `src/youtube/` and `lists/youtube.txt`:
- Can be toggled on/off independently in **Options → YouTube Module** (also disables the `youtube` static DNR ruleset when off).
- All selectors, JSON keys to strip (`adPlacements`, `playerAds`, `adSlots`, etc.), intercepted `/youtubei/v1/*` URL substrings, and anti-adblock selectors are **pure declarative JSON data** (`rules/youtube-config.json`), validated by `src/youtube/config-schema.ts`.
- When YouTube changes its DOM or player response keys, update either:
  1. `lists/youtube.txt` + `npm run convert-filters`, or
  2. The **Options → YouTube Module → Declarative YouTube Selectors & Patterns** JSON editor, or
  3. An opt-in HTTPS **YouTube Data Config** subscription URL in **Options → Filter Lists** (strictly parsed as JSON/filter data, never executed).

---

## Testing Steps

1. **Automated unit tests & typecheck**:
   ```bash
   npm run typecheck
   npm test
   ```
   Verifies target manifest generation, EasyList/uBlock network & cosmetic parsing, RE2/Oniguruma regex safety, priority rule capping, YouTube player/feed JSON ad stripping, anti-adblock sanitization, and CSS XSS rejection.
2. **Manual browser verification**: Follow every scenario in [TEST_CHECKLIST.md](TEST_CHECKLIST.md).

---

## Store Submission Notes

### Chrome Web Store
- Zip the **contents** of `dist/chromium/` (ensure `manifest.json` is at the archive root) built with `NODE_ENV=production`.
- **Single Purpose**: Describe clearly as "Blocks ads, trackers, and promotional page elements locally using Declarative Net Request and CSS hiding."
- **Permissions Justification**:
  - `declarativeNetRequest`: Core ad/tracker blocking and per-site allowlist exceptions.
  - `storage`: Persists user settings and local custom rules.
  - `activeTab`: Reads current site domain for per-site allowlist and shows per-tab blocked count in popup.
  - `optional_host_permissions`: Opt-in user-configured HTTPS filter list updates only.
- **Remote Code**: Declare **No** — all code is bundled locally; optional list updates parse data only.
- **Privacy Practices**: Declare zero data collection and zero third-party transfers.

### Firefox Add-ons (AMO)
- Zip the contents of `dist/firefox/` built with `NODE_ENV=production`.
- Update `browser_specific_settings.gecko.id` in `scripts/generate-manifest.ts` to your production add-on ID (e.g., `clearshield@yourdomain.com`).
- `data_collection_permissions: { required: ["none"] }` is already declared in the generated Firefox manifest to satisfy Mozilla's data-collection disclosure policy.
- Because the extension is built with TypeScript + `esbuild`, upload a **source code archive** alongside the built `.zip` and include build instructions (`npm ci && NODE_ENV=production npm run build:firefox`) for AMO reviewers.

### Microsoft Edge Add-ons
- Uses the exact same production zip as Chrome (`dist/chromium/`).
- No manifest modifications needed; submit via Partner Center using the same minimal-permission justifications and zero-telemetry privacy disclosure.

### Apple App Store (Safari Web Extension)
- Convert `dist/safari-src` with `xcrun safari-web-extension-converter` using your registered Apple Developer bundle ID.
- Customize the Xcode container app UI (`Main.html` / Swift view) to guide users to enable the extension in Safari Settings (macOS) or Settings → Safari → Extensions (iOS).
- Set App Store Privacy Nutrition Label to **Data Not Collected**.
- Ensure both the container app and the Safari Web Extension target share the same `CFBundleShortVersionString` / `CFBundleVersion` before archiving (`Product → Archive`) and uploading via Xcode Organizer.

---

## Open Source, Privacy & Security

- **License**: Released under the [MIT License](LICENSE).
- **Privacy Policy**: See [PRIVACY.md](PRIVACY.md) (ready to link directly in Chrome Web Store, Firefox AMO, Edge Add-ons, and App Store listings).
- **Contributing**: Contributions—especially filter-list improvements and YouTube data updates—are welcome! Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
- **Security**: See [SECURITY.md](SECURITY.md) for our threat model and private vulnerability reporting process.
- **Reproducible CI & Releases**:
  - `.github/workflows/ci.yml` typechecks, tests, and builds all three browser packages on every push and pull request.
  - `.github/workflows/release.yml` automatically publishes store-ready `.zip` archives, an AMO reviewer source bundle, and `SHA256SUMS.txt` whenever a `v*.*.*` tag is pushed.

