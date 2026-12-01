/**
 * Background entrypoint (MV3 Service Worker on Chromium/Safari; non-persistent
 * Event Page on Firefox). All listeners are registered synchronously at top
 * level to survive ephemeral worker restarts cleanly.
 */
import { browser } from '../shared/browser-api.js';
import { detectCapabilities } from '../shared/capabilities.js';
import type {
  ActionResult,
  CustomRulesSaveResult,
  ExtensionMessage,
  OptionsStateResponse,
} from '../shared/messaging.js';
import { parseFilterList } from '../shared/rule-parser.js';
import {
  getLocalData,
  getSyncSettings,
  isHostnameAllowlisted,
  normalizeHostname,
  saveSyncSettings,
  updateLocalData,
} from '../shared/storage.js';
import type {
  CosmeticRulesBundle,
  ExportPayload,
  PopupStateResponse,
  RulesetMetadata,
  YouTubeConfigData,
} from '../shared/types.js';
import { DEFAULT_YOUTUBE_CONFIG, validateYouTubeConfig } from '../youtube/config-schema.js';
import { syncAllDnrRules } from './dnr-manager.js';
import { addSubscription, removeSubscription, updateSubscriptionById } from './list-updater.js';
import {
  getTabBlockedStats,
  incrementYouTubeStripped,
  recordCosmeticCount,
  resetTabStats,
} from './stats-manager.js';

async function fetchBundledJson<T>(relativePath: string): Promise<T | null> {
  try {
    const url = browser.runtime.getURL(relativePath);
    const resp = await fetch(url);
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

/**
 * Loads bundled declarative JSON artifacts (cosmetic rules, YouTube config,
 * ruleset metadata) into `storage.local` so content scripts can read them
 * directly without waking the background worker or needing web_accessible_resources.
 */
async function hydrateBundledArtifacts(force = false): Promise<void> {
  const local = await getLocalData();
  if (!force && local.bundledCosmetic && local.bundledYouTubeConfig && local.rulesetMeta) {
    return;
  }

  const [cosmetic, ytRaw, meta] = await Promise.all([
    fetchBundledJson<CosmeticRulesBundle>('rules/cosmetic-rules.json'),
    fetchBundledJson<YouTubeConfigData>('rules/youtube-config.json'),
    fetchBundledJson<RulesetMetadata>('rules/ruleset-meta.json'),
  ]);

  const validatedYt = ytRaw ? validateYouTubeConfig(ytRaw).config : DEFAULT_YOUTUBE_CONFIG;

  await updateLocalData({
    ...(cosmetic ? { bundledCosmetic: cosmetic } : {}),
    bundledYouTubeConfig: validatedYt,
    ...(meta ? { rulesetMeta: meta } : {}),
  });
}

async function initializeExtension(forceHydrate: boolean): Promise<void> {
  await hydrateBundledArtifacts(forceHydrate);
  await syncAllDnrRules();
}

// Lifecycle events — registered synchronously at module top level
browser.runtime.onInstalled.addListener(() => {
  void initializeExtension(true);
});

browser.runtime.onStartup.addListener(() => {
  void initializeExtension(false);
});

// Clean up ephemeral per-tab counters on tab close or top-level navigation
browser.tabs.onRemoved.addListener((tabId) => {
  void resetTabStats(tabId);
});

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    void resetTabStats(tabId);
  }
});

// React to synced settings changes coming from another signed-in browser profile
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync' && changes.clearshield_sync_v1) {
    void syncAllDnrRules();
  }
});

function parseHttpHostname(url?: string): { hostname: string | null; isHttp: boolean } {
  if (!url) return { hostname: null, isHttp: false };
  try {
    const parsed = new URL(url);
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (!isHttp) return { hostname: null, isHttp: false };
    return { hostname: parsed.hostname.toLowerCase(), isHttp: true };
  } catch {
    return { hostname: null, isHttp: false };
  }
}

async function handleMessage(
  msg: ExtensionMessage,
  sender: browser.Runtime.MessageSender,
): Promise<unknown> {
  switch (msg.type) {
    case 'ENSURE_BUNDLED_HYDRATED': {
      await hydrateBundledArtifacts(false);
      return { ok: true };
    }

    case 'REPORT_COSMETIC_COUNT': {
      const tabId = sender.tab?.id;
      if (typeof tabId === 'number') {
        await recordCosmeticCount(tabId, msg.count);
      }
      return { ok: true };
    }

    case 'REPORT_YOUTUBE_STRIPPED': {
      const tabId = sender.tab?.id;
      if (typeof tabId === 'number') {
        await incrementYouTubeStripped(tabId, msg.delta);
      }
      return { ok: true };
    }

    case 'GET_POPUP_STATE': {
      await hydrateBundledArtifacts(false);
      const settings = await getSyncSettings();
      const { hostname, isHttp } = parseHttpHostname(msg.url);
      const isAllowlisted = hostname ? isHostnameAllowlisted(hostname, settings.allowlist) : false;
      const isYouTube = Boolean(
        hostname && (hostname === 'youtube.com' || hostname.endsWith('.youtube.com')),
      );
      const stats = await getTabBlockedStats(msg.tabId);

      const response: PopupStateResponse = {
        settings,
        hostname,
        isHttpPage: isHttp,
        isAllowlisted,
        isYouTube,
        stats,
      };
      return response;
    }

    case 'SET_GLOBAL_ENABLED': {
      const settings = await getSyncSettings();
      settings.enabled = Boolean(msg.enabled);
      await saveSyncSettings(settings);
      await syncAllDnrRules(settings);
      return { ok: true } satisfies ActionResult;
    }

    case 'TOGGLE_SITE_ALLOWLIST': {
      const clean = normalizeHostname(msg.hostname);
      if (!clean) {
        return { ok: false, error: 'Invalid domain name.' } satisfies ActionResult;
      }
      const settings = await getSyncSettings();
      const exists = settings.allowlist.includes(clean);
      settings.allowlist = exists
        ? settings.allowlist.filter((d) => d !== clean)
        : [...settings.allowlist, clean];
      await saveSyncSettings(settings);
      await syncAllDnrRules(settings);
      return { ok: true, data: { allowlisted: !exists } };
    }

    case 'GET_OPTIONS_STATE': {
      await hydrateBundledArtifacts(false);
      const [settings, local] = await Promise.all([getSyncSettings(), getLocalData()]);
      const response: OptionsStateResponse = {
        settings,
        local,
        capabilities: detectCapabilities(),
      };
      return response;
    }

    case 'SAVE_SETTINGS': {
      await saveSyncSettings(msg.settings);
      const syncResult = await syncAllDnrRules(msg.settings);
      return { ok: true, data: syncResult };
    }

    case 'SAVE_CUSTOM_RULES': {
      const parsed = parseFilterList(msg.rawRules);
      await updateLocalData({
        customRulesRaw: msg.rawRules,
        customCosmetic: parsed.cosmetic,
        lastCustomRuleErrors: parsed.errors.slice(0, 50),
      });
      const syncResult = await syncAllDnrRules();
      const cosmeticCount =
        parsed.cosmetic.generic.length +
        Object.values(parsed.cosmetic.domains).reduce((sum, arr) => sum + arr.length, 0);
      const result: ActionResult<CustomRulesSaveResult> = {
        ok: true,
        data: {
          dynamicRuleCount: syncResult.dynamicRuleCount,
          cosmeticCount,
          errors: parsed.errors.slice(0, 50),
          truncated: syncResult.truncated,
        },
      };
      return result;
    }

    case 'SAVE_YOUTUBE_CONFIG': {
      if (msg.config === null) {
        await updateLocalData({ youtubeConfigOverride: null });
        return { ok: true } satisfies ActionResult;
      }
      const validated = validateYouTubeConfig(msg.config);
      await updateLocalData({ youtubeConfigOverride: validated.config });
      return {
        ok: validated.valid,
        error: validated.errors.length > 0 ? validated.errors.join(' ') : undefined,
        data: validated.config,
      };
    }

    case 'ADD_SUBSCRIPTION': {
      return await addSubscription(msg.name, msg.url, msg.target);
    }

    case 'REMOVE_SUBSCRIPTION': {
      await removeSubscription(msg.id);
      return { ok: true } satisfies ActionResult;
    }

    case 'UPDATE_SUBSCRIPTION': {
      return await updateSubscriptionById(msg.id);
    }

    case 'EXPORT_ALL': {
      const [settings, local] = await Promise.all([getSyncSettings(), getLocalData()]);
      const payload: ExportPayload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        settings,
        customRulesRaw: local.customRulesRaw,
        youtubeConfigOverride: local.youtubeConfigOverride,
        subscriptions: local.subscriptions,
      };
      return { ok: true, data: payload } satisfies ActionResult<ExportPayload>;
    }

    case 'IMPORT_ALL': {
      const p = msg.payload;
      if (!p || p.schemaVersion !== 1 || !p.settings) {
        return { ok: false, error: 'Unsupported or malformed export file.' } satisfies ActionResult;
      }
      await saveSyncSettings(p.settings);
      const rawCustom = typeof p.customRulesRaw === 'string' ? p.customRulesRaw : '';
      const parsed = parseFilterList(rawCustom);
      const ytOverride = p.youtubeConfigOverride
        ? validateYouTubeConfig(p.youtubeConfigOverride).config
        : null;

      await updateLocalData({
        customRulesRaw: rawCustom,
        customCosmetic: parsed.cosmetic,
        youtubeConfigOverride: ytOverride,
        subscriptions: Array.isArray(p.subscriptions) ? p.subscriptions : [],
        lastCustomRuleErrors: parsed.errors.slice(0, 50),
      });
      await syncAllDnrRules();
      return { ok: true } satisfies ActionResult;
    }

    default:
      return { ok: false, error: 'Unknown message type.' };
  }
}

browser.runtime.onMessage.addListener(
  (message: unknown, sender: browser.Runtime.MessageSender) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return undefined;
    }
    return handleMessage(message as ExtensionMessage, sender);
  },
);
