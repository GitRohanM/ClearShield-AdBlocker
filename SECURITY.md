# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

| Version | Supported |
| :--- | :---: |
| `1.x` (latest) | Yes |

## Security Architecture

ClearShield is designed around defense-in-depth for Manifest V3 extensions:
- **Strict Extension CSP**: `script-src 'self'; object-src 'none';` — zero inline scripts or external script loading in Popup/Options pages.
- **No Remote Code Execution**: Optional remote filter subscriptions are restricted to `https://` URLs with `credentials: 'omit'`, capped at 2 MB, and parsed strictly as declarative rules or schema-validated JSON.
- **CSS Injection Hardening**: `isSafeCssSelector()` in `src/youtube/config-schema.ts` rejects `<`, `{`, `}`, `;`, `\`, `@`, `url()`, `expression()`, scriptlet syntax (`+js(...)`), and unbalanced delimiters before any selector reaches a `<style>` tag.
- **MAIN-World Isolation**: `src/youtube/youtube-main.ts` has zero access to extension APIs (`build.ts` enforces this at build time) and communicates with `youtube-isolated.ts` solely via serialized JSON `CustomEvent` messages.
- **RE2 / Oniguruma Regex Safety**: `isCrossBrowserSafeRegex()` rejects lookarounds, backreferences, and nested quantifier patterns to prevent ReDoS and cross-browser DNR compiler failures.
- **Minimal Permissions**: Only `declarativeNetRequest`, `storage`, and `activeTab` are requested at install time.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (such as XSS, CSP bypass, privilege escalation, or CSS breakout vectors).

Instead, report privately via **GitHub Security Advisories** ("Security → Advisories → Report a vulnerability") with:
1. A clear description of the vulnerability and affected files/versions.
2. Step-by-step reproduction instructions or a minimal proof of concept.
3. Affected browser(s) and versions.

We aim to acknowledge reports within 72 hours and publish coordinated fixes with credit to the reporter (unless anonymity is requested).
