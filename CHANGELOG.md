# Changelog

All notable changes to ClearShield Ad Blocker are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-01

### Added
- Single-codebase cross-browser MV3 architecture targeting Chromium (`dist/chromium`), Firefox 128+ (`dist/firefox`), and Safari (`dist/safari-src`).
- Static `declarativeNetRequest` rulesets (`ads`, `trackers`, opt-in `annoyances`, and isolated `youtube`) plus dynamic allowlist and custom user rules with runtime DNR capability & quota detection.
- Low-overhead `document_start` cosmetic filtering engine with generic selectors, per-domain rules, `#@#` exceptions, and a debounced `MutationObserver`.
- Isolated YouTube module (`src/youtube/`) with its own Options toggle, `MAIN`-world player/feed JSON sanitizer, SPA navigation hooks, cosmetic hiding, anti-adblock prompt handling, Safari fallback loader, and declarative data-only JSON configuration.
- Accessible light/dark Popup and Options UIs with custom rule validation, opt-in HTTPS data-only subscriptions, and JSON import/export.
- EasyList / uBlock Origin filter-list converter (`scripts/convert-filters.ts`) with prioritization and static rule budget enforcement.
- Open-source documentation, privacy policy, security policy, and GitHub Actions CI/Release workflows.
