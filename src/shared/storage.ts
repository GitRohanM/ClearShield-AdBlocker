/**
 * Storage layer splitting compact user preferences (`storage.sync`) from larger
 * rule datasets (`storage.local`) and ephemeral per-tab stats (`storage.session`
 * with in-memory fallback).
 */
import { browser } from './browser-api.js';
import {
  DEFAULT_LOCAL_DATA,
  DEFAULT_SYNC_SETTINGS,
  EMPTY_COSMETIC_RULESET,
  type LocalData,
  type SyncSettings,
} from './types.js';

const SYNC_KEY = 'clearshield_sync_v1';
const LOCAL_KEY = 'clearshield_local_v1';
const SESSION_TAB_STATS_KEY = 'clearshield_tab_stats_v1';

export interface EphemeralTabCounter {
  cosmeticHidden: number;
  youtubeAdsStripped: number;
}

const memoryTabCounters = new Map<number, EphemeralTabCounter>();

function getSessionArea(): browser.Storage.StorageArea | null {
  const storageAny = browser.storage as unknown as {
    session?: browser.Storage.StorageArea;
  };
  return storageAny.session ?? null;
}

/**
 * Normalizes user input (URL or domain) to a clean lowercase hostname.
 * Returns null if invalid.
 */
export function normalizeHostname(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (candidate.includes('://')) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    candidate = candidate.split('/')[0].split(':')[0];
  }

  candidate = candidate.replace(/^\*\./, '').replace(/\.$/, '');
  if (!candidate || candidate.length > 253) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Checks whether a hostname matches an allowlisted domain (exact or subdomain).
 */
export function isHostnameAllowlisted(hostname: string, allowlist: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  for (const entry of allowlist) {
    const clean = entry.toLowerCase().replace(/\.$/, '');
    if (host === clean || host.endsWith(`.${clean}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns all candidate domain suffixes from most specific to registrable-ish
 * (e.g. "m.news.example.com" -> ["m.news.example.com", "news.example.com", "example.com"]).
 */
export function getDomainSuffixes(hostname: string): string[] {
  const parts = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const suffixes: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    suffixes.push(parts.slice(i).join('.'));
  }
  return suffixes;
}

export async function getSyncSettings(): Promise<SyncSettings> {
  try {
    const raw = await browser.storage.sync.get(SYNC_KEY);
    const stored = raw[SYNC_KEY] as Partial<SyncSettings> | undefined;
    if (!stored) {
      return structuredClone(DEFAULT_SYNC_SETTINGS);
    }
    return {
      enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SYNC_SETTINGS.enabled,
      enabledLists: {
        ads: stored.enabledLists?.ads ?? DEFAULT_SYNC_SETTINGS.enabledLists.ads,
        trackers: stored.enabledLists?.trackers ?? DEFAULT_SYNC_SETTINGS.enabledLists.trackers,
        annoyances: stored.enabledLists?.annoyances ?? DEFAULT_SYNC_SETTINGS.enabledLists.annoyances,
      },
      allowlist: Array.isArray(stored.allowlist)
        ? Array.from(
            new Set(
              stored.allowlist
                .map((d) => (typeof d === 'string' ? normalizeHostname(d) : null))
                .filter((d): d is string => Boolean(d)),
            ),
          )
        : [],
      youtube: {
        enabled: stored.youtube?.enabled ?? DEFAULT_SYNC_SETTINGS.youtube.enabled,
        stripPlayerAds:
          stored.youtube?.stripPlayerAds ?? DEFAULT_SYNC_SETTINGS.youtube.stripPlayerAds,
        cosmeticHiding:
          stored.youtube?.cosmeticHiding ?? DEFAULT_SYNC_SETTINGS.youtube.cosmeticHiding,
        handleAntiAdblock:
          stored.youtube?.handleAntiAdblock ?? DEFAULT_SYNC_SETTINGS.youtube.handleAntiAdblock,
      },
      theme:
        stored.theme === 'light' || stored.theme === 'dark' || stored.theme === 'system'
          ? stored.theme
          : 'system',
    };
  } catch {
    // Graceful fallback if storage.sync is unavailable in a restricted profile
    return structuredClone(DEFAULT_SYNC_SETTINGS);
  }
}

export async function saveSyncSettings(settings: SyncSettings): Promise<void> {
  // Keep allowlist clean & bounded within storage.sync item quota (~8KB per key)
  const dedupedAllowlist = Array.from(
    new Set(
      settings.allowlist
        .map((d) => normalizeHostname(d))
        .filter((d): d is string => Boolean(d)),
    ),
  ).sort();

  const payload: SyncSettings = {
    ...settings,
    allowlist: dedupedAllowlist,
  };

  await browser.storage.sync.set({ [SYNC_KEY]: payload });
}

export async function getLocalData(): Promise<LocalData> {
  const raw = await browser.storage.local.get(LOCAL_KEY);
  const stored = raw[LOCAL_KEY] as Partial<LocalData> | undefined;
  if (!stored) {
    return structuredClone(DEFAULT_LOCAL_DATA);
  }
  return {
    customRulesRaw: typeof stored.customRulesRaw === 'string' ? stored.customRulesRaw : '',
    customCosmetic: stored.customCosmetic ?? structuredClone(EMPTY_COSMETIC_RULESET),
    bundledCosmetic: stored.bundledCosmetic ?? null,
    bundledYouTubeConfig: stored.bundledYouTubeConfig ?? null,
    youtubeConfigOverride: stored.youtubeConfigOverride ?? null,
    remoteCosmetic: stored.remoteCosmetic ?? structuredClone(EMPTY_COSMETIC_RULESET),
    remoteNetworkRulesRaw: Array.isArray(stored.remoteNetworkRulesRaw)
      ? stored.remoteNetworkRulesRaw
      : [],
    subscriptions: Array.isArray(stored.subscriptions) ? stored.subscriptions : [],
    rulesetMeta: stored.rulesetMeta ?? null,
    lastCustomRuleErrors: Array.isArray(stored.lastCustomRuleErrors)
      ? stored.lastCustomRuleErrors
      : [],
    dynamicRuleCount: typeof stored.dynamicRuleCount === 'number' ? stored.dynamicRuleCount : 0,
  };
}

export async function updateLocalData(patch: Partial<LocalData>): Promise<LocalData> {
  const current = await getLocalData();
  const next: LocalData = { ...current, ...patch };
  await browser.storage.local.set({ [LOCAL_KEY]: next });
  return next;
}

export async function getTabEphemeralStats(tabId: number): Promise<EphemeralTabCounter> {
  const session = getSessionArea();
  if (session) {
    try {
      const data = await session.get(SESSION_TAB_STATS_KEY);
      const map = (data[SESSION_TAB_STATS_KEY] as Record<string, EphemeralTabCounter> | undefined) ?? {};
      return map[String(tabId)] ?? { cosmeticHidden: 0, youtubeAdsStripped: 0 };
    } catch {
      // Fall through to memory map
    }
  }
  return memoryTabCounters.get(tabId) ?? { cosmeticHidden: 0, youtubeAdsStripped: 0 };
}

export async function setTabEphemeralStats(
  tabId: number,
  patch: Partial<EphemeralTabCounter>,
): Promise<void> {
  const current = await getTabEphemeralStats(tabId);
  const next: EphemeralTabCounter = {
    cosmeticHidden: patch.cosmeticHidden ?? current.cosmeticHidden,
    youtubeAdsStripped: patch.youtubeAdsStripped ?? current.youtubeAdsStripped,
  };

  memoryTabCounters.set(tabId, next);

  const session = getSessionArea();
  if (session) {
    try {
      const data = await session.get(SESSION_TAB_STATS_KEY);
      const map = (data[SESSION_TAB_STATS_KEY] as Record<string, EphemeralTabCounter> | undefined) ?? {};
      map[String(tabId)] = next;
      await session.set({ [SESSION_TAB_STATS_KEY]: map });
    } catch {
      // Non-fatal: memory map holds the fallback value
    }
  }
}

export async function clearTabEphemeralStats(tabId: number): Promise<void> {
  memoryTabCounters.delete(tabId);
  const session = getSessionArea();
  if (session) {
    try {
      const data = await session.get(SESSION_TAB_STATS_KEY);
      const map = (data[SESSION_TAB_STATS_KEY] as Record<string, EphemeralTabCounter> | undefined) ?? {};
      delete map[String(tabId)];
      await session.set({ [SESSION_TAB_STATS_KEY]: map });
    } catch {
      // Non-fatal
    }
  }
}

export { SYNC_KEY, LOCAL_KEY };
