/**
 * Cross-browser WebExtension API facade built on `webextension-polyfill`.
 *
 * IMPORTANT: Never import this file from `src/youtube/youtube-main.ts` — the MAIN
 * world executes inside the host page context where extension APIs do not exist.
 */
import browser from 'webextension-polyfill';

export interface DnrRuleCondition {
  urlFilter?: string;
  regexFilter?: string;
  isUrlFilterCaseSensitive?: boolean;
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
  requestDomains?: string[];
  excludedRequestDomains?: string[];
  domainType?: 'firstParty' | 'thirdParty';
  resourceTypes?: string[];
  excludedResourceTypes?: string[];
}

export interface DnrRule {
  id: number;
  priority?: number;
  action: {
    type: 'block' | 'allow' | 'allowAllRequests' | 'upgradeScheme';
  };
  condition: DnrRuleCondition;
}

export interface MatchedRuleInfo {
  rule: { ruleId: number; rulesetId: string };
  tabId: number;
  timeStamp: number;
}

/**
 * Extended DNR surface covering methods/constants whose availability varies
 * across Chromium, Firefox, and Safari. Always inspect via feature detection!
 */
export interface ExtendedDnrApi {
  MAX_NUMBER_OF_DYNAMIC_RULES?: number;
  MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES?: number;
  MAX_NUMBER_OF_ENABLED_STATIC_RULESETS?: number;
  MAX_NUMBER_OF_STATIC_RULESETS?: number;
  GUARANTEED_MINIMUM_STATIC_RULES?: number;
  MAX_NUMBER_OF_REGEX_RULES?: number;
  updateDynamicRules(options: {
    removeRuleIds?: number[];
    addRules?: DnrRule[];
  }): Promise<void>;
  getDynamicRules(): Promise<DnrRule[]>;
  updateEnabledRulesets(options: {
    enableRulesetIds?: string[];
    disableRulesetIds?: string[];
  }): Promise<void>;
  getEnabledRulesets(): Promise<string[]>;
  setExtensionActionOptions?: (options: {
    displayActionCountAsBadgeText?: boolean;
  }) => Promise<void>;
  getMatchedRules?: (filter: {
    tabId?: number;
    minTimeStamp?: number;
  }) => Promise<{ rulesMatchedInfo: MatchedRuleInfo[] }>;
}

/**
 * Returns the declarativeNetRequest API via browser.* (or native chrome.* if
 * a newer DNR method wasn't wrapped by an older polyfill version).
 */
export function getDnrApi(): ExtendedDnrApi | undefined {
  const polyfilled = (browser as unknown as { declarativeNetRequest?: ExtendedDnrApi })
    .declarativeNetRequest;
  if (polyfilled) {
    return polyfilled;
  }
  const g = globalThis as unknown as {
    chrome?: { declarativeNetRequest?: ExtendedDnrApi };
  };
  return g.chrome?.declarativeNetRequest;
}

export { browser };
