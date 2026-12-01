# Privacy Policy — ClearShield Ad Blocker

**Effective Date:** December 1, 2026

ClearShield is an open-source, privacy-respecting browser extension. Our privacy policy is simple: **we do not collect, store, sell, or transmit your personal data or browsing activity.**

## 1. Data We Do NOT Collect
- No browsing history, visited URLs, search queries, or page contents
- No telemetry, usage analytics, crash reports, or advertising identifiers
- No IP addresses, cookies, or browser fingerprints
- No account registration or remote servers controlled by ClearShield

## 2. How ClearShield Works Locally
- **Network Blocking (`declarativeNetRequest`)**: Blocking and allowlist rules execute natively inside your browser's built-in network engine. ClearShield does not inspect or log network request payloads.
- **Cosmetic Filtering & YouTube Module**: Runs strictly locally on web pages you visit using declarative CSS selectors and JSON field-stripping rules bundled inside the extension.
- **Browser Storage**:
  - `storage.sync` stores your preferences (global on/off state, enabled filter lists, allowlisted domains, YouTube module toggles, and theme) using your browser's built-in sync mechanism if enabled.
  - `storage.local` stores larger local data (your custom filter rules, cached bundled cosmetic selectors, and any YouTube declarative JSON configuration overrides).
  - `storage.session` (when supported) stores ephemeral per-tab blocked element counts that clear automatically when tabs or the browser close.

## 3. Optional User-Configured Filter Subscriptions
ClearShield makes **zero** outbound network connections by default. If you explicitly add an HTTPS filter list or YouTube data-config URL in **Options → Filter Lists** and click **Update**:
- Your browser requests per-origin host permission strictly for that URL's origin.
- ClearShield performs a credential-free (`credentials: 'omit'`) HTTPS `GET` request directly to the URL you configured.
- The downloaded file is parsed strictly as declarative filter/JSON data (never executed as code).

## 4. Source Transparency
Every line of code shipped in ClearShield is open source and auditable in this repository, with reproducible CI builds.

## 5. Contact
If you have questions about this privacy policy, please open an issue in the public GitHub repository.
