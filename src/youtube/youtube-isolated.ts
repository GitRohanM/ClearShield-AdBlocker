/**
 * Isolated YouTube module — ISOLATED-world bridge (`document_start`).
 *
 * Responsibilities:
 * - Reads user settings (global toggle, site allowlist, dedicated YouTube toggles)
 *   and effective data-only `YouTubeConfigData` from storage.
 * - Injects YouTube cosmetic & anti-adblock suppression CSS.
 * - Passes serialized JSON config (never code) to `youtube-main.ts` via CustomEvent.
 * - Feature-detects if static `world: "MAIN"` failed to run (e.g. older Safari
 *   WebKit builds) and falls back to injecting the scoped web_accessible script.
 * - Relays stripped-ad counts from `MAIN` world to the background for the Popup UI.
 */
import { browser } from '../shared/browser-api.js';
import { sendMessage } from '../shared/messaging.js';
import {
  getLocalData,
  getSyncSettings,
  isHostnameAllowlisted,
  LOCAL_KEY,
  SYNC_KEY,
} from '../shared/storage.js';
import type { YouTubeConfigData, YouTubeSettings } from '../shared/types.js';
import { DEFAULT_YOUTUBE_CONFIG, isSafeCssSelector } from './config-schema.js';

const YT_STYLE_ID = 'clearshield-yt-cosmetic-style';
const MAIN_READY_ATTR = 'data-clearshield-yt-main';
const CONFIG_EVENT = 'clearshield-yt-config';
const REQUEST_CONFIG_EVENT = 'clearshield-yt-request-config';
const STATS_EVENT = 'clearshield-yt-stats';
const SESSION_DISABLED_KEY = '__clearshield_yt_disabled__';

export interface YouTubeBridgePayload {
  active: boolean;
  settings: YouTubeSettings;
  config: YouTubeConfigData;
}

let lastPayload: YouTubeBridgePayload | null = null;
let fallbackInjected = false;

function buildYouTubeCss(payload: YouTubeBridgePayload): string {
  if (!payload.active) return '';

  const rules: string[] = [];
  if (payload.settings.cosmeticHiding) {
    for (const sel of payload.config.cosmeticSelectors) {
      if (isSafeCssSelector(sel)) {
        rules.push(`${sel}{display:none!important;visibility:hidden!important;}`);
      }
    }
  }
  if (payload.settings.handleAntiAdblock) {
    for (const sel of payload.config.antiAdblockSelectors) {
      if (isSafeCssSelector(sel)) {
        rules.push(`${sel}{display:none!important;visibility:hidden!important;pointer-events:none!important;}`);
      }
    }
  }
  return rules.join('\n');
}

function syncYouTubeStylesheet(cssText: string): void {
  const existing = document.getElementById(YT_STYLE_ID) as HTMLStyleElement | null;
  if (!cssText) {
    if (existing) existing.remove();
    return;
  }
  if (existing) {
    if (existing.textContent !== cssText) existing.textContent = cssText;
    return;
  }
  const style = document.createElement('style');
  style.id = YT_STYLE_ID;
  style.setAttribute('data-clearshield-yt', '1');
  style.textContent = cssText;
  (document.head ?? document.documentElement)?.appendChild(style);
}

function dispatchPayloadToMain(payload: YouTubeBridgePayload): void {
  // Serialize strictly as plain JSON string to cross ISOLATED -> MAIN world cleanly
  // (works across Chrome, Firefox Xray vision, and Safari WebKit).
  window.dispatchEvent(
    new CustomEvent<string>(CONFIG_EVENT, {
      detail: JSON.stringify(payload),
    }),
  );
}

/**
 * Feature-detected fallback for browsers (such as older Safari WebKit) that
 * ignore manifest `world: "MAIN"`. Only injects if `youtube-main.ts` did not
 * announce itself via `MAIN_READY_ATTR`.
 */
function ensureMainWorldLoaded(): void {
  if (fallbackInjected) return;
  if (document.documentElement?.getAttribute(MAIN_READY_ATTR) === 'ready') {
    return;
  }
  fallbackInjected = true;
  try {
    const script = document.createElement('script');
    script.src = browser.runtime.getURL('youtube/youtube-main.js');
    script.async = false;
    script.onload = () => script.remove();
    script.onerror = () => script.remove();
    (document.head ?? document.documentElement)?.appendChild(script);
  } catch {
    // Non-fatal if web_accessible_resources isn't enabled on this target
  }
}

async function loadAndApply(): Promise<void> {
  const hostname = window.location.hostname.toLowerCase();
  const [settings, localInit] = await Promise.all([getSyncSettings(), getLocalData()]);
  let local = localInit;

  if (!local.bundledYouTubeConfig) {
    try {
      await sendMessage({ type: 'ENSURE_BUNDLED_HYDRATED' });
      local = await getLocalData();
    } catch {
      // Fall back to embedded default schema
    }
  }

  const active =
    settings.enabled &&
    settings.youtube.enabled &&
    !isHostnameAllowlisted(hostname, settings.allowlist);

  // Cache lightweight boolean hint in same-origin sessionStorage so `youtube-main.ts`
  // knows synchronously on subsequent reloads if the user turned off the YouTube module.
  try {
    if (active) {
      window.sessionStorage.removeItem(SESSION_DISABLED_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_DISABLED_KEY, '1');
    }
  } catch {
    // Ignore storage access restrictions
  }

  const effectiveConfig: YouTubeConfigData =
    local.youtubeConfigOverride ?? local.bundledYouTubeConfig ?? DEFAULT_YOUTUBE_CONFIG;

  const payload: YouTubeBridgePayload = {
    active,
    settings: settings.youtube,
    config: effectiveConfig,
  };
  lastPayload = payload;

  syncYouTubeStylesheet(buildYouTubeCss(payload));
  dispatchPayloadToMain(payload);

  if (active) {
    // Give native `world: "MAIN"` a microtask before checking fallback
    queueMicrotask(() => ensureMainWorldLoaded());
  }
}

// Respond when MAIN world boots and requests current config
window.addEventListener(REQUEST_CONFIG_EVENT, () => {
  if (lastPayload) {
    dispatchPayloadToMain(lastPayload);
  }
});

// Relay stripped-ad counts from MAIN world to background stats manager
window.addEventListener(STATS_EVENT, (ev: Event) => {
  const custom = ev as CustomEvent<string>;
  if (typeof custom.detail !== 'string') return;
  try {
    const parsed = JSON.parse(custom.detail) as { delta?: number };
    if (typeof parsed.delta === 'number' && parsed.delta > 0) {
      void sendMessage({ type: 'REPORT_YOUTUBE_STRIPPED', delta: parsed.delta }).catch(() => {});
    }
  } catch {
    // Ignore malformed event detail
  }
});

// Re-ensure cosmetic stylesheet survives SPA transitions
window.addEventListener('yt-navigate-finish', () => {
  if (lastPayload) {
    syncYouTubeStylesheet(buildYouTubeCss(lastPayload));
  }
});

// React live when settings or YouTube config change in Popup/Options
browser.storage.onChanged.addListener((changes, areaName) => {
  if (
    (areaName === 'sync' && changes[SYNC_KEY]) ||
    (areaName === 'local' && changes[LOCAL_KEY])
  ) {
    void loadAndApply();
  }
});

void loadAndApply();
