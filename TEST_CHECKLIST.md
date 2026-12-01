# ClearShield Manual Verification & Test Checklist

Run `npm run typecheck`, `npm test`, and `npm run build:all` before executing manual tests. Test each item in at least **Chromium (Chrome/Edge/Brave/Opera)**, **Firefox**, and **Safari** (if on macOS).

---

## 1. Network & Cosmetic Ad Blocking Verification

| # | Test Site / Scenario | Expected Result | Pass |
| :- | :--- | :--- | :-: |
| 1.1 | **AdBlock Tester** (`https://adblock-tester.com/`) | High blocking score on banner ads, analytics, and contextual ads (DoubleClick, Google Analytics, Hotjar, etc.). | [ ] |
| 1.2 | **Can You Block It?** (`https://canyoublockit.com/testing/`) | Extreme/simple test banners and ad frames are blocked or collapsed cleanly without blank overlay traps. | [ ] |
| 1.3 | **d3ward Ad Block Test** (`https://d3ward.github.io/toolz/adblock.html`) | Major ad networks & trackers (Google Ads, DoubleClick, Amazon Ads, Hotjar, Mixpanel, Facebook/TikTok/LinkedIn pixels) report blocked. | [ ] |
| 1.4 | **Ad-heavy news site** (e.g. `https://www.forbes.com`, `https://www.cnn.com`, `https://www.theguardian.com`) | Top leaderboard, sidebar ad slots, and Taboola/Outbrain sponsored widgets are blocked/hidden; article text remains readable. | [ ] |
| 1.5 | **Search ads** (`https://www.bing.com` or `https://duckduckgo.com` searching `"car insurance"`) | Sponsored top ad cards (`li.b_ad`, `.results--ads`) are hidden while organic results remain intact. | [ ] |
| 1.6 | **Dynamically injected ads** (infinite scroll on Reddit / news feeds) | Newly inserted ad elements (`shreddit-ad-post`, `.ad-slot`) are hidden automatically by the stylesheet + `MutationObserver` without page jank. | [ ] |

---

## 2. Zero Broken Pages & Web-App Compatibility

| # | Test Site / Scenario | Expected Result | Pass |
| :- | :--- | :--- | :-: |
| 2.1 | **GitHub** (`https://github.com`) | Repositories, diffs, code search, and login work normally (cosmetic exception `github.com#@#.ad-container` prevents false positives). | [ ] |
| 2.2 | **MDN Web Docs** (`https://developer.mozilla.org`) | Docs layout, live code examples, and search render cleanly without missing sections. | [ ] |
| 2.3 | **Google Sign-In / OAuth flow** (sign into any app using Google) | `accounts.google.com` and `gstatic.com` exceptions keep OAuth popups and CAPTCHA/assets functional. | [ ] |
| 2.4 | **Wikipedia** (`https://en.wikipedia.org`) | Zero broken images, tables, or navigation; low/zero blocked count. | [ ] |
| 2.5 | **E-commerce checkout / banking login** (any test store or cart page) | Add-to-cart, shipping forms, and payment iframes render properly. | [ ] |
| 2.6 | **Annoyances list opt-in check** | With **Annoyances** OFF (default), sites that require consent interaction aren't broken; turning **Annoyances** ON hides cookie banners (`#onetrust-banner-sdk`, etc.). | [ ] |

---

## 3. Popup, Allowlist & Global Toggle Verification

| # | Scenario | Expected Result | Pass |
| :- | :--- | :--- | :-: |
| 3.1 | **Toolbar badge & popup count** | Open a news site; toolbar badge displays blocked request count natively; popup shows matching Network + Cosmetic counts. | [ ] |
| 3.2 | **Pause on this site (allowlist)** | Click **Pause on site** in popup → badge pill changes to **Allowlisted**, cosmetic CSS is removed live on the page, and reloading the page loads ads/requests normally (via dynamic `allowAllRequests` rule). | [ ] |
| 3.3 | **Subdomain matching** | Allowlist `example.com` in Options → verify `www.example.com` and `sub.example.com` are also allowlisted. | [ ] |
| 3.4 | **Resume on site** | Click **Resume on site** → domain removed from allowlist; reload restores full blocking. | [ ] |
| 3.5 | **Global pause toggle** | Flip global switch OFF → toolbar icon switches to paused gray shield with `OFF`, static rulesets disable, cosmetic CSS clears immediately on open tabs. Flipping ON restores blocking and active icon. | [ ] |
| 3.6 | **Internal browser pages** | Open `chrome://extensions`, `about:config`, or New Tab → popup gracefully shows "Browser internal page" with disabled site-pause button and zero console errors. | [ ] |

---

## 4. Isolated YouTube Module Verification

| # | Scenario | Expected Result | Pass |
| :- | :--- | :--- | :-: |
| 4.1 | **Home feed & Search promoted slots** (`https://www.youtube.com`) | Masthead ad (`#masthead-ad`), in-feed `ytd-ad-slot-renderer`, and promoted video cards are stripped/hidden. | [ ] |
| 4.2 | **Direct video load (initial page data)** | Open a monetized video URL directly → `ytInitialPlayerResponse` ad placements are stripped at `document_start`; video plays cleanly without pre-roll ad overlays. | [ ] |
| 4.3 | **SPA navigation between videos** | Click 3–4 related videos without refreshing the page → `fetch` / `XHR` `/youtubei/v1/player` & `/next` responses are sanitized; popup shows incremented **YouTube** counter. | [ ] |
| 4.4 | **Shorts feed** (`https://www.youtube.com/shorts`) | Ad reels (`ytd-reel-video-renderer:has(ytd-ad-slot-renderer)`) are hidden; normal Shorts play with audio intact. | [ ] |
| 4.5 | **Anti-adblock prompt handling** | If YouTube triggers an enforcement modal (`ytd-enforcement-message-view-model`), the modal/backdrop is suppressed, page scroll remains unlocked, and normal playback continues. Legitimate private/region-locked videos still display their real error message. | [ ] |
| 4.6 | **Isolated toggle OFF** | Open **Options → YouTube Module**, toggle **Enable YouTube Module** OFF → `youtube` DNR ruleset disables, YouTube cosmetic styles disappear, and `youtube-main.ts` acts as a pure pass-through while blocking on all other sites remains active. | [ ] |
| 4.7 | **Declarative JSON config edit & reset** | Add a harmless test selector in **Options → YouTube Module → JSON Config**, save, verify persistence across reload, then click **Reset Defaults** and confirm defaults restore. | [ ] |

---

## 5. Options Page, Custom Rules, Storage & Accessibility

| # | Scenario | Expected Result | Pass |
| :- | :--- | :--- | :-: |
| 5.1 | **Custom network + cosmetic rules** | Add `\|\|example.org^` and `example.com##h1` in **Custom Rules** → Save reports active dynamic + cosmetic counts; visiting `example.com` hides `<h1>`. Invalid CSS (`body { color: red }`) or unsupported lookbehind regex reports clear line errors without breaking valid rules. | [ ] |
| 5.2 | **Import / Export** | Click **Export JSON**, clear allowlist/custom rules, then **Import JSON** → all settings, allowlist entries, custom rules, and YouTube overrides restore accurately. | [ ] |
| 5.3 | **Opt-in remote subscription** | Add an invalid `http://` URL → rejected (HTTPS only). Add a valid `https://` EasyList/JSON URL → prompts for per-origin host permission only when clicking **Update**; parses data only. | [ ] |
| 5.4 | **Light & Dark mode** | Switch OS theme (or Options → Theme: System / Light / Dark) → both Popup and Options maintain readable WCAG AA contrast with zero broken borders or invisible text. | [ ] |
| 5.5 | **Keyboard & screen-reader navigation** | Navigate entire Popup and Options using `Tab` / `Shift+Tab` / `Space` / `Enter` → clear focus rings on all switches, tabs, and buttons; `aria-checked` and `aria-selected` update accurately. | [ ] |
| 5.6 | **Service worker / event page restart** | Idle or manually terminate the background worker in `chrome://extensions` / `about:debugging`, then click the popup → state hydrates cleanly from `storage.sync` / `storage.local` / `storage.session` with zero errors. | [ ] |

---

## 6. Cross-Browser Smoke Matrix

| Browser | Target Directory | Loaded Cleanly | Network Block | Cosmetic Hide | YouTube Module | Popup / Options |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: |
| Chrome | `dist/chromium` | [ ] | [ ] | [ ] | [ ] | [ ] |
| Edge | `dist/chromium` | [ ] | [ ] | [ ] | [ ] | [ ] |
| Brave | `dist/chromium` | [ ] | [ ] | [ ] | [ ] | [ ] |
| Opera | `dist/chromium` | [ ] | [ ] | [ ] | [ ] | [ ] |
| Firefox (128+) | `dist/firefox` | [ ] | [ ] | [ ] | [ ] | [ ] |
| Safari (via `xcrun`) | `dist/safari-src` | [ ] | [ ] | [ ] | [ ] | [ ] |
