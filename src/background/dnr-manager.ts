/**
 * DeclarativeNetRequest (DNR) manager handling:
 * - Static ruleset toggles (ads, trackers, annoyances, youtube)
 * - Dynamic rules with non-overlapping ID ranges:
 *     100..999   : Per-site allowlist rules (`allowAllRequests`, priority 5000)
 *     1000..cap  : User custom rules + opt-in remote data-only network rules
 * - Cross-browser rule quota enforcement via feature detection (never UA sniffing)
 * - Toolbar active/paused icon synchronization
 */
import { browser, getDnrApi, type DnrRule } from '../shared/browser-api.js';
import { detectCapabilities } from '../shared/capabilities.js';
import { buildCappedDnrRules, parseFilterList } from '../shared/rule-parser.js';
import { getLocalData, getSyncSettings, updateLocalData } from '../shared/storage.js';
import type { RulesetId, SyncSettings } from '../shared/types.js';

export const ALLOWLIST_ID_START = 100;
export const ALLOWLIST_ID_MAX = 999;
export const CUSTOM_RULE_ID_START = 1000;

const ALL_STATIC_RULESETS: RulesetId[] = ['ads', 'trackers', 'annoyances', 'youtube'];

// Serialize DNR reconciliations so concurrent storage/UI events never race on rule IDs
let syncQueue: Promise<SyncDnrResult> = Promise.resolve({
  dynamicRuleCount: 0,
  truncated: 0,
  errors: [],
});

export interface SyncDnrResult {
  dynamicRuleCount: number;
  truncated: number;
  errors: string[];
}

function buildAllowlistRules(allowlist: string[]): DnrRule[] {
  const rules: DnrRule[] = [];
  const capped = allowlist.slice(0, ALLOWLIST_ID_MAX - ALLOWLIST_ID_START + 1);
  for (let i = 0; i < capped.length; i++) {
    const domain = capped[i];
    rules.push({
      id: ALLOWLIST_ID_START + i,
      priority: 5000,
      action: { type: 'allowAllRequests' },
      condition: {
        requestDomains: [domain],
        resourceTypes: ['main_frame', 'sub_frame'],
      },
    });
  }
  return rules;
}

/**
 * Updates toolbar icon and native DNR action badge state to reflect global toggle.
 */
export async function syncActionBadgeAndIcon(enabled: boolean): Promise<void> {
  const dnr = getDnrApi();
  if (typeof dnr?.setExtensionActionOptions === 'function') {
    try {
      await dnr.setExtensionActionOptions({
        displayActionCountAsBadgeText: enabled,
      });
    } catch {
      // Non-fatal on engines with partial action options support
    }
  }

  const iconPaths = enabled
    ? {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      }
    : {
        16: 'icons/icon-paused-16.png',
        32: 'icons/icon-paused-32.png',
        48: 'icons/icon-paused-48.png',
        128: 'icons/icon-paused-128.png',
      };

  try {
    if (browser.action?.setIcon) {
      await browser.action.setIcon({ path: iconPaths });
    }
    if (!enabled && browser.action?.setBadgeText) {
      await browser.action.setBadgeText({ text: 'OFF' });
      if (browser.action.setBadgeBackgroundColor) {
        await browser.action.setBadgeBackgroundColor({ color: '#64748b' });
      }
    } else if (enabled && browser.action?.setBadgeText) {
      // Clear manual 'OFF' text so native DNR count badge takes over cleanly
      await browser.action.setBadgeText({ text: '' });
      if (browser.action.setBadgeBackgroundColor) {
        await browser.action.setBadgeBackgroundColor({ color: '#1d7ed6' });
      }
    }
  } catch {
    // Some Safari builds restrict programmatic badge color/icon changes
  }
}

/**
 * Reconciles all static rulesets and dynamic rules with current settings & local data.
 * Calls are serialized through `syncQueue` to avoid overlapping `updateDynamicRules` races.
 */
export function syncAllDnrRules(
  overrideSettings?: SyncSettings,
): Promise<SyncDnrResult> {
  const run = syncQueue.then(
    () => runSyncAllDnrRules(overrideSettings),
    () => runSyncAllDnrRules(overrideSettings),
  );
  syncQueue = run;
  return run;
}

async function runSyncAllDnrRules(
  overrideSettings?: SyncSettings,
): Promise<SyncDnrResult> {
  const dnr = getDnrApi();
  const settings = overrideSettings ?? (await getSyncSettings());
  const local = await getLocalData();
  const caps = detectCapabilities();

  await syncActionBadgeAndIcon(settings.enabled);

  if (!dnr) {
    return {
      dynamicRuleCount: 0,
      truncated: 0,
      errors: ['declarativeNetRequest API is unavailable in this browser.'],
    };
  }

  // 1. Reconcile static rulesets
  const desiredEnabled = new Set<RulesetId>();
  if (settings.enabled) {
    if (settings.enabledLists.ads) desiredEnabled.add('ads');
    if (settings.enabledLists.trackers) desiredEnabled.add('trackers');
    if (settings.enabledLists.annoyances) desiredEnabled.add('annoyances');
    if (settings.youtube.enabled) desiredEnabled.add('youtube');
  }

  // Respect browser's MAX_NUMBER_OF_ENABLED_STATIC_RULESETS
  const enableIds = Array.from(desiredEnabled).slice(0, caps.maxEnabledStaticRulesets);
  const disableIds = ALL_STATIC_RULESETS.filter((id) => !enableIds.includes(id));

  try {
    await dnr.updateEnabledRulesets({
      enableRulesetIds: enableIds,
      disableRulesetIds: disableIds,
    });
  } catch (err) {
    console.warn('[ClearShield] Failed to update enabled static rulesets:', err);
  }

  // 2. Reconcile dynamic rules (allowlist + custom user rules + remote data-only rules)
  const existingDynamic = await dnr.getDynamicRules();
  const removeRuleIds = existingDynamic.map((r) => r.id);

  if (!settings.enabled) {
    if (removeRuleIds.length > 0) {
      await dnr.updateDynamicRules({ removeRuleIds });
    }
    await updateLocalData({ dynamicRuleCount: 0 });
    return { dynamicRuleCount: 0, truncated: 0, errors: [] };
  }

  const allowlistRules = buildAllowlistRules(settings.allowlist);

  // Parse custom rules + optional remote network rules together
  const combinedRaw = [local.customRulesRaw, ...local.remoteNetworkRulesRaw]
    .filter(Boolean)
    .join('\n');
  const parsed = parseFilterList(combinedRaw);

  const remainingBudget = Math.max(0, caps.maxDynamicRules - allowlistRules.length);
  // Keep a conservative cap on dynamic regex rules so static regex rules aren't crowded out
  const dynamicRegexBudget = Math.max(50, Math.floor(caps.maxRegexRules * 0.25));

  const { rules: customDnrRules, truncated } = buildCappedDnrRules(
    parsed.network,
    CUSTOM_RULE_ID_START,
    remainingBudget,
    dynamicRegexBudget,
  );

  const nextDynamicRules: DnrRule[] = [...allowlistRules, ...customDnrRules];

  await dnr.updateDynamicRules({
    removeRuleIds,
    addRules: nextDynamicRules,
  });

  await updateLocalData({
    dynamicRuleCount: nextDynamicRules.length,
    lastCustomRuleErrors: parsed.errors.slice(0, 50),
  });

  return {
    dynamicRuleCount: nextDynamicRules.length,
    truncated,
    errors: parsed.errors,
  };
}
