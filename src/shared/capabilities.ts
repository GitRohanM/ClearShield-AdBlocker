/**
 * Feature detection for WebExtension & declarativeNetRequest capabilities.
 * Never uses navigator.userAgent or browser sniffing — inspects live APIs and
 * engine-reported constants with conservative cross-browser fallbacks.
 */
import { browser, getDnrApi } from './browser-api.js';
import type { BrowserCapabilities } from './types.js';

// Conservative floor values matching the strictest supported MV3 browsers
// (e.g., Firefox 128 dynamic cap of 5,000; static guaranteed minimum of 30,000).
const FALLBACK_MAX_DYNAMIC_RULES = 5000;
const FALLBACK_MAX_ENABLED_STATIC_RULESETS = 10;
const FALLBACK_GUARANTEED_MIN_STATIC_RULES = 30000;
const FALLBACK_MAX_REGEX_RULES = 1000;

function readPositiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

export function detectCapabilities(): BrowserCapabilities {
  const dnr = getDnrApi();

  // Chromium 120+ introduced MAX_NUMBER_OF_DYNAMIC_RULES (30,000) alongside
  // legacy MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES (5,000). Firefox and Safari
  // expose MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES or MAX_NUMBER_OF_DYNAMIC_RULES.
  const maxDynamicRules = dnr
    ? readPositiveNumber(
        dnr.MAX_NUMBER_OF_DYNAMIC_RULES ?? dnr.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES,
        FALLBACK_MAX_DYNAMIC_RULES,
      )
    : FALLBACK_MAX_DYNAMIC_RULES;

  const maxEnabledStaticRulesets = dnr
    ? readPositiveNumber(
        dnr.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS,
        FALLBACK_MAX_ENABLED_STATIC_RULESETS,
      )
    : FALLBACK_MAX_ENABLED_STATIC_RULESETS;

  const guaranteedMinStaticRules = dnr
    ? readPositiveNumber(
        dnr.GUARANTEED_MINIMUM_STATIC_RULES,
        FALLBACK_GUARANTEED_MIN_STATIC_RULES,
      )
    : FALLBACK_GUARANTEED_MIN_STATIC_RULES;

  const maxRegexRules = dnr
    ? readPositiveNumber(dnr.MAX_NUMBER_OF_REGEX_RULES, FALLBACK_MAX_REGEX_RULES)
    : FALLBACK_MAX_REGEX_RULES;

  const storageObj = browser.storage as unknown as { session?: unknown };
  const permissionsObj = browser.permissions as unknown as { request?: unknown } | undefined;

  return {
    maxDynamicRules,
    maxEnabledStaticRulesets,
    guaranteedMinStaticRules,
    maxRegexRules,
    supportsActionCountBadge: typeof dnr?.setExtensionActionOptions === 'function',
    supportsGetMatchedRules: typeof dnr?.getMatchedRules === 'function',
    supportsStorageSession: Boolean(storageObj?.session),
    supportsOptionalPermissions: typeof permissionsObj?.request === 'function',
  };
}
