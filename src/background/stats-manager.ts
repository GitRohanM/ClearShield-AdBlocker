/**
 * Per-tab blocked request accounting using feature-detected MV3 DNR APIs.
 *
 * Strategy (minimal permissions, zero telemetry):
 * - Toolbar badge uses native `displayActionCountAsBadgeText` (no background work).
 * - Popup queries `declarativeNetRequest.getMatchedRules({ tabId })` when
 *   available (enabled in production via the `activeTab` permission on popup click),
 *   filtering out allowlist rule IDs so only actual blocks are counted.
 * - Combines with ephemeral per-tab cosmetic & YouTube stripped-ad counters.
 */
import { getDnrApi } from '../shared/browser-api.js';
import { detectCapabilities } from '../shared/capabilities.js';
import {
  clearTabEphemeralStats,
  getTabEphemeralStats,
  setTabEphemeralStats,
} from '../shared/storage.js';
import type { TabBlockedStats } from '../shared/types.js';
import { ALLOWLIST_ID_MAX, ALLOWLIST_ID_START } from './dnr-manager.js';

export async function getTabBlockedStats(tabId: number): Promise<TabBlockedStats> {
  const caps = detectCapabilities();
  const ephemeral = await getTabEphemeralStats(tabId);
  const dnr = getDnrApi();

  let networkBlocked: number | null = null;
  let matchedRulesSupported = false;

  if (tabId >= 0 && typeof dnr?.getMatchedRules === 'function') {
    try {
      const response = await dnr.getMatchedRules({ tabId });
      matchedRulesSupported = true;
      const matches = response?.rulesMatchedInfo ?? [];
      // Exclude our per-site allowlist dynamic rule range (100..999)
      networkBlocked = matches.filter((entry) => {
        const id = entry.rule?.ruleId;
        const isDynamicAllow =
          entry.rule?.rulesetId === '_dynamic' &&
          typeof id === 'number' &&
          id >= ALLOWLIST_ID_START &&
          id <= ALLOWLIST_ID_MAX;
        return !isDynamicAllow;
      }).length;
    } catch {
      // Browser does not permit getMatchedRules for this tab or engine lacks support
      networkBlocked = null;
      matchedRulesSupported = false;
    }
  }

  return {
    networkBlocked,
    cosmeticHidden: ephemeral.cosmeticHidden,
    youtubeAdsStripped: ephemeral.youtubeAdsStripped,
    badgeSupported: caps.supportsActionCountBadge,
    matchedRulesSupported,
  };
}

export async function recordCosmeticCount(tabId: number, count: number): Promise<void> {
  if (tabId < 0 || !Number.isFinite(count) || count < 0) return;
  await setTabEphemeralStats(tabId, { cosmeticHidden: Math.floor(count) });
}

export async function incrementYouTubeStripped(tabId: number, delta: number): Promise<void> {
  if (tabId < 0 || !Number.isFinite(delta) || delta <= 0) return;
  const current = await getTabEphemeralStats(tabId);
  await setTabEphemeralStats(tabId, {
    youtubeAdsStripped: current.youtubeAdsStripped + Math.floor(delta),
  });
}

export async function resetTabStats(tabId: number): Promise<void> {
  if (tabId < 0) return;
  await clearTabEphemeralStats(tabId);
}
