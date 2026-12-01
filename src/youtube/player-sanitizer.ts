/**
 * Pure, side-effect-free YouTube player & feed JSON sanitizer.
 * Imported by `youtube-main.ts` (MAIN world) and unit tests.
 *
 * ZERO extension APIs — strictly operates on plain JS values using declarative
 * key lists from `YouTubeConfigData`.
 */
import type { YouTubeConfigData } from '../shared/types.js';

export interface SanitizeOptions {
  stripPlayerAds: boolean;
  handleAntiAdblock: boolean;
}

export interface SanitizeStats {
  strippedCount: number;
}

const MAX_TRAVERSAL_DEPTH = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks whether an object looks like an ad renderer wrapper in YouTube's
 * browse/next/search feed arrays (e.g. `{ adSlotRenderer: { ... } }` or
 * `{ richItemRenderer: { content: { adSlotRenderer: ... } } }`).
 */
function containsFeedAdRenderer(
  item: unknown,
  feedKeySet: Set<string>,
  depth = 0,
): boolean {
  if (depth > 3 || !isPlainObject(item)) return false;
  for (const key of Object.keys(item)) {
    if (feedKeySet.has(key)) return true;
    const child = item[key];
    if (
      (key === 'content' ||
        key === 'item' ||
        key === 'richItemRenderer' ||
        key === 'itemSectionRenderer' ||
        key === 'promotedSparklesWebRenderer') &&
      isPlainObject(child) &&
      containsFeedAdRenderer(child, feedKeySet, depth + 1)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a playability / auxiliary UI node represents YouTube's
 * anti-adblock enforcement screen (never touches genuine region/age/private errors).
 */
function isEnforcementNode(obj: Record<string, unknown>): boolean {
  if (
    'bkaEnforcementMessageViewModel' in obj ||
    'enforcementMessageViewModel' in obj
  ) {
    return true;
  }
  const errorScreen = obj.errorScreen;
  if (isPlainObject(errorScreen)) {
    const inner = errorScreen.playerErrorMessageRenderer ?? errorScreen.bkaEnforcementMessageViewModel;
    if (isPlainObject(inner)) {
      const jsonHint = JSON.stringify(inner).toLowerCase();
      if (
        jsonHint.includes('enforcementmessageviewmodel') ||
        jsonHint.includes('ad blockers are not allowed') ||
        jsonHint.includes('ad blockers violate youtube')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Recursively strips configured ad keys, promoted feed renderers, and
 * anti-adblock enforcement payloads from YouTube JSON responses in-place.
 */
export function stripYouTubeAds(
  root: unknown,
  config: Pick<YouTubeConfigData, 'playerAdKeys' | 'feedAdRendererKeys'>,
  options: SanitizeOptions,
): SanitizeStats {
  if (!options.stripPlayerAds && !options.handleAntiAdblock) {
    return { strippedCount: 0 };
  }

  const playerKeySet = new Set(config.playerAdKeys);
  const feedKeySet = new Set(config.feedAdRendererKeys);
  const visited = new WeakSet<object>();
  let strippedCount = 0;

  function walk(node: unknown, depth: number): void {
    if (depth > MAX_TRAVERSAL_DEPTH || typeof node !== 'object' || node === null) {
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (options.stripPlayerAds && feedKeySet.size > 0) {
        for (let i = node.length - 1; i >= 0; i--) {
          if (containsFeedAdRenderer(node[i], feedKeySet)) {
            node.splice(i, 1);
            strippedCount++;
          } else {
            walk(node[i], depth + 1);
          }
        }
      } else {
        for (let i = 0; i < node.length; i++) {
          walk(node[i], depth + 1);
        }
      }
      return;
    }

    const obj = node as Record<string, unknown>;
    const keys = Object.keys(obj);

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];

      if (options.stripPlayerAds) {
        if (playerKeySet.has(key)) {
          const val = obj[key];
          // Only count if there was actually non-empty ad data present
          const hasData =
            Array.isArray(val) ? val.length > 0 : val !== null && val !== undefined && val !== '';
          if (Array.isArray(val)) {
            obj[key] = [];
          } else {
            delete obj[key];
          }
          if (hasData) strippedCount++;
          continue;
        }

        if (feedKeySet.has(key)) {
          delete obj[key];
          strippedCount++;
          continue;
        }
      }

      if (options.handleAntiAdblock) {
        if (key === 'auxiliaryUi' && isPlainObject(obj[key])) {
          const aux = obj[key] as Record<string, unknown>;
          if (isPlainObject(aux.messageRenderers) && isEnforcementNode(aux.messageRenderers)) {
            delete aux.messageRenderers;
            strippedCount++;
            continue;
          }
        }

        if (key === 'playabilityStatus' && isPlainObject(obj[key])) {
          const status = obj[key] as Record<string, unknown>;
          if (isEnforcementNode(status)) {
            delete status.errorScreen;
            if (status.status === 'ERROR' || status.status === 'LOGIN_REQUIRED') {
              status.status = 'OK';
            }
            strippedCount++;
          }
        }
      }

      walk(obj[key], depth + 1);
    }
  }

  walk(root, 0);
  return { strippedCount };
}
