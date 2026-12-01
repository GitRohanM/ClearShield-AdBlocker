/**
 * ClearShield Single-File Universal Userscript entrypoint.
 *
 * Compiled into a single standalone `.user.js` file (`dist/clearshield.user.js`)
 * that runs in Chrome, Edge, Brave, Opera, Firefox, and Safari via any
 * userscript manager (Tampermonkey, Violentmonkey, Safari Userscripts).
 *
 * Includes:
 * - Generic & per-domain cosmetic ad hiding at document_start + MutationObserver
 * - Page-level fetch/XHR blocking for major ad & tracker domains
 * - Full isolated YouTube module (ytInitialPlayerResponse/ytInitialData stripping,
 *   SPA fetch/XHR sanitization, cosmetic rules, anti-adblock prompt handling)
 * - Per-site pause toggle via keyboard shortcut (Alt+Shift+C)
 *
 * Note: For full engine-level network blocking before requests start (MV3
 * declarativeNetRequest), load the extension (`dist/universal` or per-browser dist).
 */
import type { CosmeticRulesetData, YouTubeConfigData } from '../shared/types.js';
import { isSafeCssSelector } from '../youtube/config-schema.js';
import { stripYouTubeAds } from '../youtube/player-sanitizer.js';

declare const __CLEARSHIELD_COSMETIC__: CosmeticRulesetData;
declare const __CLEARSHIELD_YOUTUBE_CONFIG__: YouTubeConfigData;
declare const __CLEARSHIELD_BLOCKED_DOMAINS__: string[];

const PAUSE_STORAGE_KEY = '__clearshield_userscript_paused__';
const STYLE_ID = 'clearshield-us-style';

function getDomainSuffixes(hostname: string): string[] {
  const parts = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const suffixes: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    suffixes.push(parts.slice(i).join('.'));
  }
  return suffixes;
}

function isPausedOnSite(): boolean {
  try {
    return window.localStorage.getItem(PAUSE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function toggleSitePause(): void {
  try {
    if (isPausedOnSite()) {
      window.localStorage.removeItem(PAUSE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PAUSE_STORAGE_KEY, '1');
    }
    window.location.reload();
  } catch {
    // Ignore restricted storage
  }
}

function matchesBlockedDomain(urlStr: string, blockedDomains: Set<string>): boolean {
  try {
    const parsed = new URL(urlStr, window.location.href);
    const host = parsed.hostname.toLowerCase();
    // Never block first-party document host
    if (host === window.location.hostname.toLowerCase()) return false;
    for (const suffix of getDomainSuffixes(host)) {
      if (blockedDomains.has(suffix)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function buildStylesheet(selectors: string[]): string {
  const simple: string[] = [];
  const complex: string[] = [];
  for (const sel of selectors) {
    if (!isSafeCssSelector(sel)) continue;
    if (/:(?:has|is|where)\(/i.test(sel)) {
      complex.push(`${sel}{display:none!important;visibility:hidden!important;}`);
    } else {
      simple.push(sel);
    }
  }
  const chunks: string[] = [];
  for (let i = 0; i < simple.length; i += 40) {
    chunks.push(`${simple.slice(i, i + 40).join(',')}{display:none!important;visibility:hidden!important;}`);
  }
  return [...chunks, ...complex].join('\n');
}

function injectStyle(cssText: string): void {
  if (!cssText) return;
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    (document.head ?? document.documentElement)?.appendChild(style);
  }
  if (style.textContent !== cssText) {
    style.textContent = cssText;
  }
}

(function main() {
  const win = window as unknown as Record<string, unknown>;
  if (win.__clearshieldUserscriptLoaded) return;
  win.__clearshieldUserscriptLoaded = true;

  // Keyboard shortcut Alt+Shift+C toggles pause on the current site
  window.addEventListener('keydown', (ev) => {
    if (ev.altKey && ev.shiftKey && ev.code === 'KeyC') {
      ev.preventDefault();
      toggleSitePause();
    }
  });

  if (isPausedOnSite()) return;

  const hostname = window.location.hostname.toLowerCase();
  const isYouTube = hostname === 'youtube.com' || hostname.endsWith('.youtube.com');
  const blockedDomains = new Set<string>(__CLEARSHIELD_BLOCKED_DOMAINS__);
  const ytConfig: YouTubeConfigData = __CLEARSHIELD_YOUTUBE_CONFIG__;

  // 1. Collect cosmetic selectors for this site
  const suffixes = getDomainSuffixes(hostname);
  const excepted = new Set<string>();
  const excludedGeneric = new Set<string>();
  const selectors = new Set<string>();

  for (const suffix of suffixes) {
    for (const ex of __CLEARSHIELD_COSMETIC__.exceptions[suffix] ?? []) excepted.add(ex);
    for (const eg of __CLEARSHIELD_COSMETIC__.excludedGeneric[suffix] ?? []) excludedGeneric.add(eg);
    for (const ds of __CLEARSHIELD_COSMETIC__.domains[suffix] ?? []) selectors.add(ds);
  }
  for (const gen of __CLEARSHIELD_COSMETIC__.generic) {
    if (!excludedGeneric.has(gen)) selectors.add(gen);
  }
  if (isYouTube) {
    for (const sel of ytConfig.cosmeticSelectors) selectors.add(sel);
    for (const sel of ytConfig.antiAdblockSelectors) selectors.add(sel);
  }

  const finalSelectors = Array.from(selectors).filter((s) => !excepted.has(s));
  const cssText = buildStylesheet(finalSelectors);
  injectStyle(cssText);

  // 2. Best-effort page-level fetch interception (ad/tracker blocking + YouTube SPA sanitization)
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function clearshieldUsFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input?.url ?? '';

    if (matchesBlockedDomain(urlStr, blockedDomains)) {
      return new Response('', { status: 204, statusText: 'Blocked by ClearShield' });
    }

    const response = await nativeFetch(input, init);

    if (
      isYouTube &&
      ytConfig.interceptUrlPatterns.some((pattern) => urlStr.includes(pattern))
    ) {
      const ct = response.headers.get('content-type') ?? '';
      if (ct.includes('application/json') || ct.includes('text/javascript')) {
        try {
          const json = (await response.clone().json()) as unknown;
          stripYouTubeAds(json, ytConfig, {
            stripPlayerAds: true,
            handleAntiAdblock: true,
          });
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          return new Response(JSON.stringify(json), {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        } catch {
          return response;
        }
      }
    }

    return response;
  };

  // 3. YouTube initial player/feed traps & anti-adblock/fallback handling
  if (isYouTube) {
    const trapGlobal = (prop: string) => {
      let val: unknown = win[prop];
      if (val && typeof val === 'object') {
        stripYouTubeAds(val, ytConfig, { stripPlayerAds: true, handleAntiAdblock: true });
      }
      try {
        Object.defineProperty(window, prop, {
          configurable: true,
          enumerable: true,
          get: () => val,
          set: (next: unknown) => {
            if (next && typeof next === 'object') {
              stripYouTubeAds(next, ytConfig, { stripPlayerAds: true, handleAntiAdblock: true });
            }
            val = next;
          },
        });
      } catch {
        // Ignore if non-configurable
      }
    };
    trapGlobal('ytInitialPlayerResponse');
    trapGlobal('ytInitialData');
  }

  // 4. Lightweight MutationObserver to protect stylesheet & handle YouTube enforcement/ad fallback
  let priorMuted: boolean | null = null;
  let handlingAd = false;
  let scheduled = false;

  const runMaintenance = () => {
    scheduled = false;
    if (cssText && !document.getElementById(STYLE_ID)) {
      injectStyle(cssText);
    }
    if (!isYouTube) return;

    // Anti-adblock dialog dismissal
    if (document.querySelector('ytd-enforcement-message-view-model')) {
      for (const sel of ytConfig.antiAdblockSelectors) {
        try {
          document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
            el.style.setProperty('display', 'none', 'important');
          });
        } catch {
          // Ignore unsupported selector
        }
      }
      if (document.body?.style.overflow === 'hidden') {
        document.body.style.removeProperty('overflow');
      }
      const vid = document.querySelector<HTMLVideoElement>(ytConfig.adStateSelectors.videoElement);
      if (vid && vid.paused && vid.readyState >= 2) {
        void vid.play().catch(() => {});
      }
    }

    // Fallback skip/mute if an ad playback state appears
    const adPlayer = document.querySelector(ytConfig.adStateSelectors.adShowing);
    const video = document.querySelector<HTMLVideoElement>(ytConfig.adStateSelectors.videoElement);
    if (adPlayer && video) {
      if (!handlingAd) {
        handlingAd = true;
        priorMuted = video.muted;
      }
      video.muted = true;
      for (const skipSel of ytConfig.adStateSelectors.skipButton) {
        const btn = document.querySelector<HTMLElement>(skipSel);
        if (btn && btn.offsetParent !== null) {
          btn.click();
          break;
        }
      }
      if (Number.isFinite(video.duration) && video.duration > 0.5 && video.currentTime < video.duration - 0.25) {
        video.currentTime = Math.max(0, video.duration - 0.1);
      }
    } else if (handlingAd && video) {
      handlingAd = false;
      if (priorMuted !== null) {
        video.muted = priorMuted;
        priorMuted = null;
      }
    }
  };

  if (document.documentElement) {
    const obs = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(runMaintenance, 200);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
