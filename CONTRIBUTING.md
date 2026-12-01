# Contributing to ClearShield

Thank you for helping make ClearShield faster, cleaner, and more reliable across Chrome, Edge, Brave, Opera, Firefox, and Safari!

## Core Principles

All pull requests must uphold these non-negotiable standards:
1. **Zero telemetry & zero analytics**: Never introduce outbound tracking, crash pings, or third-party SDKs.
2. **Zero remote code execution**: Filter lists and YouTube updates must remain strictly declarative data (DNR JSON, validated CSS selectors, and JSON key paths). Never use `eval`, `new Function`, or remote script execution.
3. **Minimal permissions**: Do not add new manifest permissions without clear justification and review.
4. **Feature detection, not browser sniffing**: Check runtime WebExtension APIs/constants in `src/shared/capabilities.ts` instead of inspecting `navigator.userAgent`.
5. **Isolated YouTube module**: Keep all YouTube-specific code inside `src/youtube/` and `lists/youtube.txt`, and keep `src/youtube/youtube-main.ts` completely free of `webextension-polyfill` or extension runtime APIs.

---

## Local Development Setup

Prerequisites: **Node.js 20+** and **npm**.

```bash
git clone https://github.com/<your-username>/clearshield-adblocker.git
cd clearshield-adblocker
npm ci
npm run build:all
```

### Common Scripts
```bash
npm run typecheck          # Strict TypeScript check
npm test                   # Run unit tests (node:test via tsx)
npm run convert-filters    # Compile lists/*.txt -> rules/*.json
npm run build:chromium     # Build -> dist/chromium
npm run build:firefox      # Build -> dist/firefox
npm run build:safari       # Build -> dist/safari-src
npm run build:all          # Icons + filter conversion + all 3 browser targets
```

---

## Contributing Filter List Fixes

Filter source files live in `lists/`:
- `lists/ads.txt` — Ad networks, ad exchanges, and ad containers
- `lists/trackers.txt` — Analytics, telemetry, and tracking pixels
- `lists/annoyances.txt` — Opt-in cookie banners & overlay annoyances
- `lists/youtube.txt` — YouTube network endpoints, cosmetic rules, and `!@yt-*` declarative directives

After editing any file in `lists/`:
1. Run `npm run convert-filters` and verify `skipped=0` (or verify any skipped lines are intentional).
2. Run `npm test` and `npm run build:all`.
3. Test the affected website(s) in at least one Chromium browser and Firefox, verifying no legitimate page layout or login flows break.

### Fixing Broken Sites
When adding an exception rule (e.g. `@@||cdn.example.com^$third-party` or `example.com#@#.ad-wrapper`):
- Scope exceptions as narrowly as possible (prefer domain-scoped exceptions over global allows).
- Add a brief comment (`! ...`) explaining what breaks without the exception.

---

## Updating the Isolated YouTube Module

When YouTube changes its DOM selectors or player JSON fields:
1. Prefer data-only updates in `lists/youtube.txt` (`!@yt-player-key`, `!@yt-feed-key`, `!@yt-intercept-url`, `!@yt-anti-adblock`, and `youtube.com##...` selectors) so users can receive fixes without code changes.
2. Run `npm run convert-filters` to regenerate `rules/youtube-config.json` and `rules/dnr-youtube.json`.
3. If `src/youtube/player-sanitizer.ts` changes, add or update unit tests in `tests/core.test.ts` (including verifying legitimate playback errors like region locks remain untouched).

---

## Pull Request Checklist
- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm test` passes (new tests added for new logic/bug fixes)
- [ ] `NODE_ENV=production npm run build:all` builds all three browser targets cleanly
- [ ] Tested manually against relevant items in [TEST_CHECKLIST.md](TEST_CHECKLIST.md)
- [ ] Updated `README.md` or `CHANGELOG.md` if behavior or configuration changed
