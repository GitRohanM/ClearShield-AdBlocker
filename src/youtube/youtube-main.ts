/**
 * Isolated YouTube module — MAIN-world runtime (`document_start`, `world: "MAIN"`).
 *
 * CRITICAL: ZERO extension API imports (`webextension-polyfill`, `chrome.*`, `browser.*`).
 * Runs inside youtube.com's JS context before Polymer/player scripts execute so it can:
 * 1. Strip configured ad fields from `window.ytInitialPlayerResponse` and `window.ytInitialData`.
 * 2. Intercept SPA `fetch` and `XMLHttpRequest` JSON payloads (`/youtubei/v1/player`, `/next`, etc.).
 * 3. Detect & gracefully dismiss YouTube's anti-adblock enforcement dialogs without breaking playback.
 * 4. Apply a safe fallback (mute + fast-forward / click skip) if an ad playback state slips through.
 *
 * All patterns & selectors are strictly data-driven via `YouTubeConfigData` sent
 * from `youtube-isolated.ts` — never remote code execution.
 */
import type { YouTubeConfigData, YouTubeSettings } from '../shared/types.js';
import { DEFAULT_YOUTUBE_CONFIG } from './config-schema.js';
import { stripYouTubeAds } from './player-sanitizer.js';

const MAIN_READY_ATTR = 'data-clearshield-yt-main';
const CONFIG_EVENT = 'clearshield-yt-config';
const REQUEST_CONFIG_EVENT = 'clearshield-yt-request-config';
const STATS_EVENT = 'clearshield-yt-stats';
const SESSION_DISABLED_KEY = '__clearshield_yt_disabled__';

interface RuntimeState {
  active: boolean;
  settings: YouTubeSettings;
  config: YouTubeConfigData;
}

// Guard against double initialization (e.g. if fallback injection races with static MAIN)
const win = window as unknown as Record<string, unknown>;
if (!win.__clearshieldYouTubeMainInstalled) {
  win.__clearshieldYouTubeMainInstalled = true;

  if (document.documentElement) {
    document.documentElement.setAttribute(MAIN_READY_ATTR, 'ready');
  }

  let initialActive = true;
  try {
    if (window.sessionStorage.getItem(SESSION_DISABLED_KEY) === '1') {
      initialActive = false;
    }
  } catch {
    // Ignore restricted storage access
  }

  const state: RuntimeState = {
    active: initialActive,
    settings: {
      enabled: initialActive,
      stripPlayerAds: true,
      cosmeticHiding: true,
      handleAntiAdblock: true,
    },
    config: DEFAULT_YOUTUBE_CONFIG,
  };

  let priorMutedState: boolean | null = null;
  let wasHandlingAd = false;

  function reportStripped(delta: number): void {
    if (delta <= 0) return;
    window.dispatchEvent(
      new CustomEvent<string>(STATS_EVENT, {
        detail: JSON.stringify({ delta }),
      }),
    );
  }

  function sanitizePayloadInPlace(data: unknown): void {
    if (!state.active || !data || typeof data !== 'object') return;
    const { strippedCount } = stripYouTubeAds(data, state.config, {
      stripPlayerAds: state.settings.stripPlayerAds,
      handleAntiAdblock: state.settings.handleAntiAdblock,
    });
    if (strippedCount > 0) {
      reportStripped(strippedCount);
    }
  }

  function matchesInterceptUrl(urlStr: string): boolean {
    if (!urlStr) return false;
    const patterns = state.config.interceptUrlPatterns;
    for (let i = 0; i < patterns.length; i++) {
      if (urlStr.includes(patterns[i])) return true;
    }
    return false;
  }

  // 1. Trap initial global page objects before YouTube's player consumes them
  function trapGlobalProperty(propName: string): void {
    let internalValue: unknown = win[propName];
    if (internalValue && typeof internalValue === 'object') {
      sanitizePayloadInPlace(internalValue);
    }

    try {
      Object.defineProperty(window, propName, {
        configurable: true,
        enumerable: true,
        get() {
          return internalValue;
        },
        set(nextValue: unknown) {
          if (nextValue && typeof nextValue === 'object') {
            sanitizePayloadInPlace(nextValue);
          }
          internalValue = nextValue;
        },
      });
    } catch {
      // Property may already be non-configurable in rare environments
    }
  }

  trapGlobalProperty('ytInitialPlayerResponse');
  trapGlobalProperty('ytInitialData');

  // 2. Wrap `window.fetch` to sanitize SPA `/youtubei/v1/*` JSON responses
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function clearshieldFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const response = await nativeFetch(input, init);

    if (!state.active || (!state.settings.stripPlayerAds && !state.settings.handleAntiAdblock)) {
      return response;
    }

    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input?.url ?? '';

    if (!matchesInterceptUrl(urlStr)) {
      return response;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json') && !contentType.includes('text/javascript')) {
      return response;
    }

    try {
      const cloned = response.clone();
      const json = (await cloned.json()) as unknown;
      sanitizePayloadInPlace(json);

      const headers = new Headers(response.headers);
      headers.delete('content-length');

      return new Response(JSON.stringify(json), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      // Never break playback if a response isn't valid JSON
      return response;
    }
  };

  // 3. Wrap XMLHttpRequest for any legacy/fallback API calls
  const xhrProto = XMLHttpRequest.prototype;
  const nativeOpen = xhrProto.open;
  const responseTextDesc = Object.getOwnPropertyDescriptor(xhrProto, 'responseText');
  const responseDesc = Object.getOwnPropertyDescriptor(xhrProto, 'response');
  const xhrUrls = new WeakMap<XMLHttpRequest, string>();
  const xhrSanitizedCache = new WeakMap<XMLHttpRequest, string>();

  xhrProto.open = function clearshieldXhrOpen(
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    xhrUrls.set(this, typeof url === 'string' ? url : url.href);
    xhrSanitizedCache.delete(this);
    // @ts-expect-error preserving native overload arguments
    return nativeOpen.call(this, method, url, ...rest);
  };

  function getSanitizedXhrText(xhr: XMLHttpRequest, rawText: string): string {
    if (!state.active || (!state.settings.stripPlayerAds && !state.settings.handleAntiAdblock)) {
      return rawText;
    }
    const url = xhrUrls.get(xhr) ?? '';
    if (!matchesInterceptUrl(url)) return rawText;

    const cached = xhrSanitizedCache.get(xhr);
    if (cached !== undefined) return cached;

    try {
      const parsed = JSON.parse(rawText) as unknown;
      sanitizePayloadInPlace(parsed);
      const cleaned = JSON.stringify(parsed);
      xhrSanitizedCache.set(xhr, cleaned);
      return cleaned;
    } catch {
      return rawText;
    }
  }

  if (responseTextDesc?.get) {
    const origGetText = responseTextDesc.get;
    Object.defineProperty(xhrProto, 'responseText', {
      configurable: true,
      get() {
        const raw = origGetText.call(this) as string;
        if (this.readyState !== 4 || typeof raw !== 'string') return raw;
        return getSanitizedXhrText(this, raw);
      },
    });
  }

  if (responseDesc?.get) {
    const origGetResp = responseDesc.get;
    Object.defineProperty(xhrProto, 'response', {
      configurable: true,
      get() {
        const raw = origGetResp.call(this);
        if (this.readyState !== 4) return raw;
        if (typeof raw === 'string') {
          return getSanitizedXhrText(this, raw);
        }
        if (raw && typeof raw === 'object' && matchesInterceptUrl(xhrUrls.get(this) ?? '')) {
          sanitizePayloadInPlace(raw);
        }
        return raw;
      },
    });
  }

  // 4. Graceful anti-adblock prompt dismissal & active ad-state fallback
  function handleAntiAdblockPrompts(): void {
    if (!state.active || !state.settings.handleAntiAdblock) return;

    let dismissed = false;
    for (const sel of state.config.antiAdblockSelectors) {
      try {
        const nodes = document.querySelectorAll<HTMLElement>(sel);
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          // Only dismiss generic overlay backdrops if an enforcement modal is actually present
          if (
            sel.includes('iron-overlay-backdrop') &&
            !document.querySelector('ytd-enforcement-message-view-model')
          ) {
            continue;
          }
          if (node.style.display !== 'none') {
            node.style.setProperty('display', 'none', 'important');
            dismissed = true;
          }
        }
      } catch {
        // Ignore browser-unsupported selector
      }
    }

    if (dismissed) {
      // Restore page scrolling if the enforcement dialog locked body scroll
      if (document.body?.style.overflow === 'hidden') {
        document.body.style.removeProperty('overflow');
      }
      const video = document.querySelector<HTMLVideoElement>(
        state.config.adStateSelectors.videoElement,
      );
      if (video && video.paused && video.readyState >= 2) {
        void video.play().catch(() => {});
      }
      reportStripped(1);
    }
  }

  function handleFallbackAdPlayback(): void {
    if (!state.active || !state.settings.stripPlayerAds) return;

    const player = document.querySelector<HTMLElement>(state.config.adStateSelectors.adShowing);
    const video = document.querySelector<HTMLVideoElement>(
      state.config.adStateSelectors.videoElement,
    );

    if (player && video) {
      if (!wasHandlingAd) {
        wasHandlingAd = true;
        priorMutedState = video.muted;
      }

      if (!video.muted) {
        video.muted = true;
      }

      // Click skip button if available
      for (const skipSel of state.config.adStateSelectors.skipButton) {
        const btn = document.querySelector<HTMLElement>(skipSel);
        if (btn && btn.offsetParent !== null) {
          btn.click();
          reportStripped(1);
          break;
        }
      }

      // Fast-forward past unskippable ad safely if finite duration is ready
      if (Number.isFinite(video.duration) && video.duration > 0.5 && video.currentTime < video.duration - 0.25) {
        video.currentTime = Math.max(0, video.duration - 0.1);
      }
    } else if (wasHandlingAd && video) {
      // Restore user's original mute state once normal video resumes
      wasHandlingAd = false;
      if (priorMutedState !== null) {
        video.muted = priorMutedState;
        priorMutedState = null;
      }
    }
  }

  let domCheckScheduled = false;
  function scheduleDomCheck(): void {
    if (domCheckScheduled || !state.active) return;
    domCheckScheduled = true;
    window.setTimeout(() => {
      domCheckScheduled = false;
      handleAntiAdblockPrompts();
      handleFallbackAdPlayback();
    }, 150);
  }

  function attachDomObserver(): void {
    if (!document.documentElement) return;
    const obs = new MutationObserver(() => {
      if (state.active) scheduleDomCheck();
    });
    obs.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  if (document.documentElement) {
    attachDomObserver();
  } else {
    document.addEventListener('DOMContentLoaded', attachDomObserver, { once: true });
  }

  // Handle YouTube SPA navigations seamlessly
  window.addEventListener('yt-navigate-start', () => {
    wasHandlingAd = false;
  });
  window.addEventListener('yt-navigate-finish', () => {
    if (win.ytInitialPlayerResponse) {
      sanitizePayloadInPlace(win.ytInitialPlayerResponse);
    }
    scheduleDomCheck();
  });
  window.addEventListener('yt-page-data-updated', () => {
    scheduleDomCheck();
  });

  // Receive live declarative config & toggle updates from youtube-isolated.ts
  window.addEventListener(CONFIG_EVENT, (ev: Event) => {
    const custom = ev as CustomEvent<string>;
    if (typeof custom.detail !== 'string') return;
    try {
      const payload = JSON.parse(custom.detail) as {
        active: boolean;
        settings: YouTubeSettings;
        config: YouTubeConfigData;
      };
      state.active = Boolean(payload.active);
      if (payload.settings) state.settings = payload.settings;
      if (payload.config) state.config = payload.config;
      if (state.active) {
        scheduleDomCheck();
      }
    } catch {
      // Ignore malformed payload
    }
  });

  // Ask isolated bridge for current config right away
  window.dispatchEvent(new CustomEvent(REQUEST_CONFIG_EVENT));
}
