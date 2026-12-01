/**
 * Opt-in remote filter list & YouTube data-only configuration updater.
 *
 * Security & privacy guarantees:
 * - Never runs automatically unless the user explicitly adds/triggers a subscription.
 * - Strictly HTTPS-only; never fetches HTTP, file:, or data: URLs.
 * - Parses downloaded payloads strictly as declarative data (EasyList/uBlock text
 *   or schema-validated YouTubeConfigData JSON). Zero remote code execution.
 */
import { browser } from '../shared/browser-api.js';
import { parseFilterList } from '../shared/rule-parser.js';
import { getLocalData, updateLocalData } from '../shared/storage.js';
import type { CosmeticRulesetData, RemoteFilterSubscription } from '../shared/types.js';
import { validateYouTubeConfig } from '../youtube/config-schema.js';
import { syncAllDnrRules } from './dnr-manager.js';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap per remote data file

export function validateSubscriptionUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

function mergeCosmeticRulesets(list: CosmeticRulesetData[]): CosmeticRulesetData {
  const merged: CosmeticRulesetData = {
    generic: [],
    domains: {},
    exceptions: {},
    excludedGeneric: {},
  };
  const genericSet = new Set<string>();

  for (const item of list) {
    for (const sel of item.generic) {
      if (!genericSet.has(sel)) {
        genericSet.add(sel);
        merged.generic.push(sel);
      }
    }
    const mergeMap = (dst: Record<string, string[]>, src: Record<string, string[]>) => {
      for (const [domain, selectors] of Object.entries(src)) {
        if (!dst[domain]) dst[domain] = [];
        for (const sel of selectors) {
          if (!dst[domain].includes(sel)) dst[domain].push(sel);
        }
      }
    };
    mergeMap(merged.domains, item.domains);
    mergeMap(merged.exceptions, item.exceptions);
    mergeMap(merged.excludedGeneric, item.excludedGeneric);
  }
  return merged;
}

async function fetchTextWithLimit(url: string): Promise<string> {
  const response = await fetch(url, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-cache',
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new Error('Remote list exceeds 2 MB safety limit.');
  }
  return text;
}

export async function addSubscription(
  name: string,
  url: string,
  target: 'custom' | 'youtube',
): Promise<{ ok: boolean; error?: string; subscription?: RemoteFilterSubscription }> {
  const parsed = validateSubscriptionUrl(url);
  if (!parsed) {
    return { ok: false, error: 'Only valid HTTPS URLs are allowed for filter subscriptions.' };
  }

  const local = await getLocalData();
  if (local.subscriptions.some((s) => s.url === parsed.href)) {
    return { ok: false, error: 'A subscription with this URL already exists.' };
  }

  const subscription: RemoteFilterSubscription = {
    id: `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || parsed.hostname,
    url: parsed.href,
    enabled: true,
    target,
    lastUpdated: null,
    lastError: null,
    ruleCount: 0,
  };

  await updateLocalData({
    subscriptions: [...local.subscriptions, subscription],
  });

  return { ok: true, subscription };
}

export async function removeSubscription(id: string): Promise<void> {
  const local = await getLocalData();
  const nextSubs = local.subscriptions.filter((s) => s.id !== id);
  await updateLocalData({
    subscriptions: nextSubs,
    // Clear remote caches if no custom subscriptions remain
    ...(nextSubs.filter((s) => s.target === 'custom').length === 0
      ? {
          remoteNetworkRulesRaw: [],
          remoteCosmetic: { generic: [], domains: {}, exceptions: {}, excludedGeneric: {} },
        }
      : {}),
  });
  await syncAllDnrRules();
}

/**
 * Fetches and applies a single subscription (data-only).
 * Caller (Options page user gesture) should request origin permission first if needed.
 */
export async function updateSubscriptionById(
  id: string,
): Promise<{ ok: boolean; error?: string; ruleCount?: number }> {
  const local = await getLocalData();
  const idx = local.subscriptions.findIndex((s) => s.id === id);
  if (idx === -1) {
    return { ok: false, error: 'Subscription not found.' };
  }

  const sub = local.subscriptions[idx];
  const parsedUrl = validateSubscriptionUrl(sub.url);
  if (!parsedUrl) {
    return { ok: false, error: 'Invalid HTTPS URL.' };
  }

  // Verify host permission has been granted for this origin
  const originPattern = `${parsedUrl.origin}/*`;
  if (browser.permissions?.contains) {
    const hasPerm = await browser.permissions.contains({ origins: [originPattern] });
    if (!hasPerm) {
      return {
        ok: false,
        error: `Host permission for ${parsedUrl.origin} is required. Click Update again to grant access.`,
      };
    }
  }

  try {
    const body = await fetchTextWithLimit(parsedUrl.href);
    const now = new Date().toISOString();

    if (sub.target === 'youtube') {
      // Accepts either declarative JSON YouTubeConfigData OR EasyList-style text with !@yt-* directives
      const trimmed = body.trim();
      let nextConfig;
      let count = 0;

      if (trimmed.startsWith('{')) {
        const json = JSON.parse(trimmed) as unknown;
        const result = validateYouTubeConfig(json);
        nextConfig = { ...result.config, updatedAt: now };
        count =
          nextConfig.playerAdKeys.length +
          nextConfig.feedAdRendererKeys.length +
          nextConfig.cosmeticSelectors.length +
          nextConfig.antiAdblockSelectors.length;
      } else {
        const parsed = parseFilterList(trimmed);
        const base = local.youtubeConfigOverride ?? local.bundledYouTubeConfig;
        const ytCosmetic = [
          ...parsed.cosmetic.generic,
          ...(parsed.cosmetic.domains['youtube.com'] ?? []),
        ];
        const candidate = {
          version: (base?.version ?? 1) + 1,
          updatedAt: now,
          playerAdKeys:
            parsed.youtubeDirectives.playerAdKeys.length > 0
              ? parsed.youtubeDirectives.playerAdKeys
              : base?.playerAdKeys,
          feedAdRendererKeys:
            parsed.youtubeDirectives.feedAdRendererKeys.length > 0
              ? parsed.youtubeDirectives.feedAdRendererKeys
              : base?.feedAdRendererKeys,
          interceptUrlPatterns:
            parsed.youtubeDirectives.interceptUrlPatterns.length > 0
              ? parsed.youtubeDirectives.interceptUrlPatterns
              : base?.interceptUrlPatterns,
          cosmeticSelectors:
            ytCosmetic.length > 0 ? ytCosmetic : base?.cosmeticSelectors,
          antiAdblockSelectors:
            parsed.youtubeDirectives.antiAdblockSelectors.length > 0
              ? parsed.youtubeDirectives.antiAdblockSelectors
              : base?.antiAdblockSelectors,
          adStateSelectors: base?.adStateSelectors,
        };
        const validated = validateYouTubeConfig(candidate);
        nextConfig = validated.config;
        count =
          nextConfig.playerAdKeys.length +
          nextConfig.feedAdRendererKeys.length +
          nextConfig.cosmeticSelectors.length +
          nextConfig.antiAdblockSelectors.length;
      }

      const nextSubs = [...local.subscriptions];
      nextSubs[idx] = { ...sub, lastUpdated: now, lastError: null, ruleCount: count };
      await updateLocalData({
        youtubeConfigOverride: nextConfig,
        subscriptions: nextSubs,
      });
      return { ok: true, ruleCount: count };
    }

    // Custom filter list (EasyList / uBlock text)
    const parsed = parseFilterList(body);
    const networkLines = parsed.network.map((n) => n.raw);
    const totalCount =
      parsed.network.length +
      parsed.cosmetic.generic.length +
      Object.values(parsed.cosmetic.domains).reduce((sum, arr) => sum + arr.length, 0);

    const nextSubs = [...local.subscriptions];
    nextSubs[idx] = { ...sub, lastUpdated: now, lastError: null, ruleCount: totalCount };

    await updateLocalData({
      remoteNetworkRulesRaw: networkLines,
      remoteCosmetic: mergeCosmeticRulesets([parsed.cosmetic]),
      subscriptions: nextSubs,
    });
    await syncAllDnrRules();

    return { ok: true, ruleCount: totalCount };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown network error';
    const nextSubs = [...local.subscriptions];
    nextSubs[idx] = { ...sub, lastError: message };
    await updateLocalData({ subscriptions: nextSubs });
    return { ok: false, error: message };
  }
}
