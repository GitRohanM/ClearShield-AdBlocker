/**
 * Shared types across background, content scripts, popup, options, and build scripts.
 */

export type RulesetId = 'ads' | 'trackers' | 'annoyances' | 'youtube';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface YouTubeSettings {
  enabled: boolean;
  stripPlayerAds: boolean;
  cosmeticHiding: boolean;
  handleAntiAdblock: boolean;
}

/**
 * Stored in `storage.sync` (small, portable user preferences).
 */
export interface SyncSettings {
  enabled: boolean;
  enabledLists: Record<Exclude<RulesetId, 'youtube'>, boolean>;
  allowlist: string[];
  youtube: YouTubeSettings;
  theme: ThemePreference;
}

/**
 * Compact domain-indexed cosmetic ruleset structure.
 */
export interface CosmeticRulesetData {
  generic: string[];
  /** domain -> CSS selectors to hide */
  domains: Record<string, string[]>;
  /** domain -> CSS selectors to EXCEPT (#@#) */
  exceptions: Record<string, string[]>;
  /** domain -> generic selectors excluded via ~domain##selector */
  excludedGeneric: Record<string, string[]>;
}

/**
 * Full cosmetic bundle keyed by ruleset ID so disabling a list immediately
 * stops applying its cosmetic selectors too.
 */
export interface CosmeticRulesBundle {
  version: number;
  generatedAt: string;
  rulesets: Record<RulesetId, CosmeticRulesetData>;
}

/**
 * Declarative, data-only YouTube configuration (NO executable code).
 * Can be updated through filter lists or user-configured HTTPS JSON/list feeds.
 */
export interface YouTubeConfigData {
  version: number;
  updatedAt: string;
  /** Top-level or nested keys to strip from ytInitialPlayerResponse / API responses */
  playerAdKeys: string[];
  /** Renderer keys inside ytInitialData / browse / next / search feeds to prune */
  feedAdRendererKeys: string[];
  /** URL substrings for fetch/XHR responses whose JSON should be sanitized */
  interceptUrlPatterns: string[];
  /** CSS selectors hiding YouTube ad overlays, promoted cards, and ad slots */
  cosmeticSelectors: string[];
  /** CSS selectors targeting YouTube's anti-adblock modal / enforcement screens */
  antiAdblockSelectors: string[];
  /** DOM selectors used to detect active ad playback fallback state */
  adStateSelectors: {
    adShowing: string;
    skipButton: string[];
    videoElement: string;
  };
}

export interface RemoteFilterSubscription {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  target: 'custom' | 'youtube';
  lastUpdated: string | null;
  lastError: string | null;
  ruleCount: number;
}

export interface RulesetMetadata {
  generatedAt: string;
  counts: Record<RulesetId, { network: number; cosmetic: number }>;
  totalStaticNetworkRules: number;
  staticRuleBudget: number;
}

/**
 * Stored in `storage.local` (larger data structures: custom rules, cached lists,
 * compiled cosmetic bundle, YouTube config overrides).
 */
export interface LocalData {
  customRulesRaw: string;
  customCosmetic: CosmeticRulesetData;
  bundledCosmetic: CosmeticRulesBundle | null;
  bundledYouTubeConfig: YouTubeConfigData | null;
  youtubeConfigOverride: YouTubeConfigData | null;
  remoteCosmetic: CosmeticRulesetData;
  remoteNetworkRulesRaw: string[];
  subscriptions: RemoteFilterSubscription[];
  rulesetMeta: RulesetMetadata | null;
  lastCustomRuleErrors: string[];
  dynamicRuleCount: number;
}

/**
 * Feature-detected browser DNR & WebExtension capabilities (no browser sniffing).
 */
export interface BrowserCapabilities {
  maxDynamicRules: number;
  maxEnabledStaticRulesets: number;
  guaranteedMinStaticRules: number;
  maxRegexRules: number;
  supportsActionCountBadge: boolean;
  supportsGetMatchedRules: boolean;
  supportsStorageSession: boolean;
  supportsOptionalPermissions: boolean;
}

/**
 * Ephemeral per-tab counts kept in storage.session (with in-memory fallback).
 */
export interface TabBlockedStats {
  networkBlocked: number | null;
  cosmeticHidden: number;
  youtubeAdsStripped: number;
  badgeSupported: boolean;
  matchedRulesSupported: boolean;
}

export interface PopupStateResponse {
  settings: SyncSettings;
  hostname: string | null;
  isHttpPage: boolean;
  isAllowlisted: boolean;
  isYouTube: boolean;
  stats: TabBlockedStats;
}

export interface ExportPayload {
  schemaVersion: 1;
  exportedAt: string;
  settings: SyncSettings;
  customRulesRaw: string;
  youtubeConfigOverride: YouTubeConfigData | null;
  subscriptions: RemoteFilterSubscription[];
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  enabled: true,
  enabledLists: {
    ads: true,
    trackers: true,
    annoyances: false,
  },
  allowlist: [],
  youtube: {
    enabled: true,
    stripPlayerAds: true,
    cosmeticHiding: true,
    handleAntiAdblock: true,
  },
  theme: 'system',
};

export const EMPTY_COSMETIC_RULESET: CosmeticRulesetData = {
  generic: [],
  domains: {},
  exceptions: {},
  excludedGeneric: {},
};

export const DEFAULT_LOCAL_DATA: LocalData = {
  customRulesRaw: '',
  customCosmetic: {
    generic: [],
    domains: {},
    exceptions: {},
    excludedGeneric: {},
  },
  bundledCosmetic: null,
  bundledYouTubeConfig: null,
  youtubeConfigOverride: null,
  remoteCosmetic: {
    generic: [],
    domains: {},
    exceptions: {},
    excludedGeneric: {},
  },
  remoteNetworkRulesRaw: [],
  subscriptions: [],
  rulesetMeta: null,
  lastCustomRuleErrors: [],
  dynamicRuleCount: 0,
};
