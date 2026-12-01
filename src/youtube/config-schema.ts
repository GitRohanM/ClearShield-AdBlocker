/**
 * Strict data-only schema validator and CSS selector sanitizer for the isolated
 * YouTube module. Ensures remotely updated or user-edited configs contain ONLY
 * safe declarative data (plain strings & validated CSS selectors) — never code.
 */
import type { YouTubeConfigData } from '../shared/types.js';

export const DEFAULT_YOUTUBE_CONFIG: YouTubeConfigData = {
  version: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  playerAdKeys: [
    'adPlacements',
    'playerAds',
    'adSlots',
    'adBreakHeartbeatParams',
    'adSafetyReason',
  ],
  feedAdRendererKeys: [
    'adSlotRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer',
    'compactPromotedVideoRenderer',
    'compactPromotedItemRenderer',
    'displayAdRenderer',
    'bannerPromoRenderer',
    'statementBannerRenderer',
    'actionCompanionAdRenderer',
    'inFeedAdLayoutRenderer',
    'mastheadAdRenderer',
    'brandVideoSingletonRenderer',
    'brandVideoShelfRenderer',
    'mealbarPromoRenderer',
  ],
  interceptUrlPatterns: [
    '/youtubei/v1/player',
    '/youtubei/v1/next',
    '/youtubei/v1/browse',
    '/youtubei/v1/search',
    '/youtubei/v1/reel/reel_item_watch',
  ],
  cosmeticSelectors: [
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-sparkles-text-search-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytd-display-ad-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-companion-slot-renderer',
    'ytd-player-legacy-desktop-watch-ads-renderer',
    'ytd-rich-item-renderer:has(ytd-ad-slot-renderer)',
    'ytd-rich-section-renderer:has(ytd-statement-banner-renderer)',
    'ytd-rich-section-renderer:has(ytd-brand-video-shelf-renderer)',
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    '#masthead-ad',
    '#player-ads',
    '#merch-shelf',
    '.ytp-ad-overlay-container',
    '.ytp-ad-text-overlay',
    '.ytp-ad-image-overlay',
    '.ytp-ad-module .ytp-ad-overlay-slot',
    '.video-ads.ytp-ad-module > .ytp-ad-overlay-container',
    'ytd-reel-video-renderer:has(ytd-ad-slot-renderer)',
  ],
  antiAdblockSelectors: [
    'ytd-enforcement-message-view-model',
    'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)',
    'tp-yt-iron-overlay-backdrop.opened',
    'yt-playability-error-supported-renderers:has(ytd-enforcement-message-view-model)',
  ],
  adStateSelectors: {
    adShowing: '.ad-showing, .ad-interrupting',
    skipButton: [
      '.ytp-skip-ad-button',
      '.ytp-ad-skip-button',
      '.ytp-ad-skip-button-modern',
      'button.ytp-ad-skip-button-modern',
    ],
    videoElement: 'video.html5-main-video',
  },
};

/**
 * Rejects CSS selectors that could break out of a `<style>` block, exfiltrate
 * data via `url()` / `@import`, or trigger legacy script vectors.
 */
export function isSafeCssSelector(selector: string): boolean {
  const s = selector.trim();
  if (!s || s.length > 500) return false;
  // Reject `<` (prevents `</style>` breakout), braces, semicolons, backslashes, and `@` rules;
  // allow `>` since it is the standard CSS child combinator (e.g. `.a > .b`).
  if (/[{}<\\;@]/.test(s)) return false;
  if (/\b(?:url|expression|javascript|vbscript|behavior|import)\s*\(/i.test(s)) {
    return false;
  }
  // Reject uBlock procedural/scriptlet syntax that is not valid native CSS
  if (/:(?:has-text|xpath|upward|watch-attr|style|remove|matches-css|min-text-length)\s*\(/i.test(s)) {
    return false;
  }
  if (/^\+js\(/i.test(s)) return false;

  // Verify balanced (), [], "", ''
  let parens = 0;
  let brackets = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parens++;
    } else if (ch === ')') {
      parens--;
      if (parens < 0) return false;
    } else if (ch === '[') {
      brackets++;
    } else if (ch === ']') {
      brackets--;
      if (brackets < 0) return false;
    }
  }
  return parens === 0 && brackets === 0 && quote === null;
}

function isSafeIdentifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]{0,120}$/.test(value);
}

function isSafeUrlPattern(value: string): boolean {
  return value.length >= 2 && value.length <= 200 && /^\/[A-Za-z0-9/_.-]+$/.test(value);
}

function sanitizeStringArray(
  input: unknown,
  predicate: (v: string) => boolean,
  fallback: string[],
  maxItems = 500,
): string[] {
  if (!Array.isArray(input)) return [...fallback];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed) || !predicate(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export interface ValidationResult {
  valid: boolean;
  config: YouTubeConfigData;
  errors: string[];
}

/**
 * Validates and sanitizes an untrusted JSON object into a safe YouTubeConfigData.
 */
export function validateYouTubeConfig(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      valid: false,
      config: structuredClone(DEFAULT_YOUTUBE_CONFIG),
      errors: ['YouTube config must be a JSON object.'],
    };
  }

  const obj = raw as Record<string, unknown>;

  const checkArray = (
    key: string,
    predicate: (v: string) => boolean,
    fallback: string[],
  ): string[] => {
    if (obj[key] === undefined) return [...fallback];
    if (!Array.isArray(obj[key])) {
      errors.push(`"${key}" must be an array of strings.`);
      return [...fallback];
    }
    const rawArr = obj[key] as unknown[];
    const cleaned = sanitizeStringArray(rawArr, predicate, fallback);
    const rejected = rawArr.length - cleaned.length;
    if (rejected > 0) {
      errors.push(`"${key}": ignored ${rejected} invalid or duplicate entries.`);
    }
    return cleaned;
  };

  const playerAdKeys = checkArray(
    'playerAdKeys',
    isSafeIdentifier,
    DEFAULT_YOUTUBE_CONFIG.playerAdKeys,
  );
  const feedAdRendererKeys = checkArray(
    'feedAdRendererKeys',
    isSafeIdentifier,
    DEFAULT_YOUTUBE_CONFIG.feedAdRendererKeys,
  );
  const interceptUrlPatterns = checkArray(
    'interceptUrlPatterns',
    isSafeUrlPattern,
    DEFAULT_YOUTUBE_CONFIG.interceptUrlPatterns,
  );
  const cosmeticSelectors = checkArray(
    'cosmeticSelectors',
    isSafeCssSelector,
    DEFAULT_YOUTUBE_CONFIG.cosmeticSelectors,
  );
  const antiAdblockSelectors = checkArray(
    'antiAdblockSelectors',
    isSafeCssSelector,
    DEFAULT_YOUTUBE_CONFIG.antiAdblockSelectors,
  );

  let adShowing = DEFAULT_YOUTUBE_CONFIG.adStateSelectors.adShowing;
  let skipButton = [...DEFAULT_YOUTUBE_CONFIG.adStateSelectors.skipButton];
  let videoElement = DEFAULT_YOUTUBE_CONFIG.adStateSelectors.videoElement;

  if (obj.adStateSelectors && typeof obj.adStateSelectors === 'object') {
    const adState = obj.adStateSelectors as Record<string, unknown>;
    if (typeof adState.adShowing === 'string' && isSafeCssSelector(adState.adShowing)) {
      adShowing = adState.adShowing.trim();
    } else if (adState.adShowing !== undefined) {
      errors.push('"adStateSelectors.adShowing" is not a safe CSS selector.');
    }
    if (Array.isArray(adState.skipButton)) {
      skipButton = sanitizeStringArray(
        adState.skipButton,
        isSafeCssSelector,
        DEFAULT_YOUTUBE_CONFIG.adStateSelectors.skipButton,
        20,
      );
    }
    if (typeof adState.videoElement === 'string' && isSafeCssSelector(adState.videoElement)) {
      videoElement = adState.videoElement.trim();
    } else if (adState.videoElement !== undefined) {
      errors.push('"adStateSelectors.videoElement" is not a safe CSS selector.');
    }
  }

  const config: YouTubeConfigData = {
    version: typeof obj.version === 'number' && obj.version > 0 ? Math.floor(obj.version) : 1,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.length <= 40
        ? obj.updatedAt
        : new Date().toISOString(),
    playerAdKeys,
    feedAdRendererKeys,
    interceptUrlPatterns,
    cosmeticSelectors,
    antiAdblockSelectors,
    adStateSelectors: {
      adShowing,
      skipButton,
      videoElement,
    },
  };

  return {
    valid: errors.length === 0,
    config,
    errors,
  };
}
