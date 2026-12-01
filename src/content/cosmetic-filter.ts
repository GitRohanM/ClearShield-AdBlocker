/**
 * Cosmetic filtering content script (runs at `document_start` in ISOLATED world).
 *
 * Performance-first design:
 * - Reads bundled/custom cosmetic rules directly from `storage.local` (no background wakeup).
 * - Exits immediately if globally paused or current site is allowlisted.
 * - Delegates selector matching to the browser's native CSS engine via a single
 *   `<style>` tag injected onto `document.documentElement` before layout starts.
 * - Isolates modern `:has()` selectors into individual CSS rules so older CSS engines
 *   never drop an entire selector group.
 * - Uses a throttled MutationObserver only to protect the stylesheet from removal
 *   and handle dynamically injected ad containers with inline overrides.
 */
import { browser } from '../shared/browser-api.js';
import { sendMessage } from '../shared/messaging.js';
import {
  getDomainSuffixes,
  getLocalData,
  getSyncSettings,
  isHostnameAllowlisted,
  LOCAL_KEY,
  SYNC_KEY,
} from '../shared/storage.js';
import type { CosmeticRulesetData, LocalData, SyncSettings } from '../shared/types.js';
import { isSafeCssSelector } from '../youtube/config-schema.js';

const STYLE_ELEMENT_ID = 'clearshield-cosmetic-style';
const HIDDEN_ATTR = 'data-clearshield-hidden';
const SELECTOR_CHUNK_SIZE = 40;
const OBSERVER_DEBOUNCE_MS = 300;

let activeSelectors: string[] = [];
let activeCssText = '';
let observer: MutationObserver | null = null;
let debounceTimer: number | null = null;
let lastReportedCount = -1;
const isTopFrame = window.top === window;

function collectSelectorsForHost(
  hostname: string,
  settings: SyncSettings,
  local: LocalData,
): string[] {
  const sources: CosmeticRulesetData[] = [];

  if (local.bundledCosmetic) {
    if (settings.enabledLists.ads) sources.push(local.bundledCosmetic.rulesets.ads);
    if (settings.enabledLists.trackers) sources.push(local.bundledCosmetic.rulesets.trackers);
    if (settings.enabledLists.annoyances) sources.push(local.bundledCosmetic.rulesets.annoyances);
    // Note: YouTube cosmetic rules are managed independently by src/youtube/youtube-isolated.ts
  }

  sources.push(local.customCosmetic, local.remoteCosmetic);

  const suffixes = getDomainSuffixes(hostname);
  const excepted = new Set<string>();
  const excludedGeneric = new Set<string>();
  const genericSet = new Set<string>();
  const domainSet = new Set<string>();

  for (const src of sources) {
    if (!src) continue;
    for (const suffix of suffixes) {
      const exList = src.exceptions?.[suffix];
      if (exList) {
        for (const sel of exList) excepted.add(sel);
      }
      const exGen = src.excludedGeneric?.[suffix];
      if (exGen) {
        for (const sel of exGen) excludedGeneric.add(sel);
      }
      const domList = src.domains?.[suffix];
      if (domList) {
        for (const sel of domList) {
          if (isSafeCssSelector(sel)) domainSet.add(sel);
        }
      }
    }
    if (Array.isArray(src.generic)) {
      for (const sel of src.generic) {
        if (isSafeCssSelector(sel)) genericSet.add(sel);
      }
    }
  }

  const finalSelectors: string[] = [];
  for (const sel of domainSet) {
    if (!excepted.has(sel)) finalSelectors.push(sel);
  }
  for (const sel of genericSet) {
    if (!excepted.has(sel) && !excludedGeneric.has(sel) && !domainSet.has(sel)) {
      finalSelectors.push(sel);
    }
  }

  return finalSelectors;
}

function buildStylesheetText(selectors: string[]): string {
  if (selectors.length === 0) return '';

  const simple: string[] = [];
  const isolated: string[] = [];

  for (const sel of selectors) {
    // Isolate :has() / :is() / :where() rules so one unsupported pseudo-class
    // never invalidates an entire batch of standard selectors.
    if (/:(?:has|is|where)\(/i.test(sel)) {
      isolated.push(`${sel}{display:none!important;visibility:hidden!important;}`);
    } else {
      simple.push(sel);
    }
  }

  const chunks: string[] = [];
  for (let i = 0; i < simple.length; i += SELECTOR_CHUNK_SIZE) {
    const group = simple.slice(i, i + SELECTOR_CHUNK_SIZE);
    chunks.push(`${group.join(',')}{display:none!important;visibility:hidden!important;}`);
  }

  return [...chunks, ...isolated].join('\n');
}

function ensureStyleElement(cssText: string): void {
  const existing = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!cssText) {
    if (existing) existing.remove();
    return;
  }

  if (existing) {
    if (existing.textContent !== cssText) {
      existing.textContent = cssText;
    }
    return;
  }

  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.setAttribute('data-clearshield-cosmetic', '1');
  style.textContent = cssText;

  const target = document.head ?? document.documentElement;
  if (target) {
    target.appendChild(style);
  }
}

function scanAndEnforceHiddenElements(): void {
  if (activeSelectors.length === 0 || !document.body) return;

  let hiddenCount = 0;
  // Query in manageable chunks to avoid huge selector string parsing spikes
  for (let i = 0; i < activeSelectors.length; i += SELECTOR_CHUNK_SIZE) {
    const chunk = activeSelectors.slice(i, i + SELECTOR_CHUNK_SIZE);
    const simpleChunk = chunk.filter((s) => !/:(?:has|is|where)\(/i.test(s));
    const complexChunk = chunk.filter((s) => /:(?:has|is|where)\(/i.test(s));

    const runQuery = (selectorStr: string) => {
      try {
        const matches = document.querySelectorAll<HTMLElement>(selectorStr);
        for (let j = 0; j < matches.length; j++) {
          const el = matches[j];
          hiddenCount++;
          if (!el.hasAttribute(HIDDEN_ATTR)) {
            el.setAttribute(HIDDEN_ATTR, '1');
            // Reinforce against scripts setting inline `display: block !important`
            if (el.style.display && el.style.display !== 'none') {
              el.style.setProperty('display', 'none', 'important');
            }
          }
        }
      } catch {
        // Ignore browser-unsupported selector gracefully
      }
    };

    if (simpleChunk.length > 0) {
      runQuery(simpleChunk.join(','));
    }
    for (const sel of complexChunk) {
      runQuery(sel);
    }
  }

  if (isTopFrame && hiddenCount !== lastReportedCount) {
    lastReportedCount = hiddenCount;
    void sendMessage({ type: 'REPORT_COSMETIC_COUNT', count: hiddenCount }).catch(() => {
      // Extension context may be reloading; ignore
    });
  }
}

function scheduleScan(): void {
  if (debounceTimer !== null) return;
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    if (activeCssText) {
      ensureStyleElement(activeCssText);
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => scanAndEnforceHiddenElements());
    } else {
      scanAndEnforceHiddenElements();
    }
  }, OBSERVER_DEBOUNCE_MS);
}

function startObserver(): void {
  if (observer || !document.documentElement) return;
  observer = new MutationObserver((mutations) => {
    let sawRelevantMutation = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.removedNodes.length > 0 && activeCssText && !document.getElementById(STYLE_ELEMENT_ID)) {
        ensureStyleElement(activeCssText);
      }
      if (m.addedNodes.length > 0) {
        sawRelevantMutation = true;
      }
    }
    if (sawRelevantMutation) {
      scheduleScan();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

function stopObserver(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

async function applyCosmeticFiltering(): Promise<void> {
  const hostname = window.location.hostname.toLowerCase();
  if (!hostname) return;

  const [settings, localInit] = await Promise.all([getSyncSettings(), getLocalData()]);
  let local = localInit;

  if (!local.bundledCosmetic) {
    try {
      await sendMessage({ type: 'ENSURE_BUNDLED_HYDRATED' });
      local = await getLocalData();
    } catch {
      // Continue with custom/remote rules if background unavailable
    }
  }

  if (!settings.enabled || isHostnameAllowlisted(hostname, settings.allowlist)) {
    activeSelectors = [];
    activeCssText = '';
    ensureStyleElement('');
    stopObserver();
    if (isTopFrame && lastReportedCount !== 0) {
      lastReportedCount = 0;
      void sendMessage({ type: 'REPORT_COSMETIC_COUNT', count: 0 }).catch(() => {});
    }
    return;
  }

  activeSelectors = collectSelectorsForHost(hostname, settings, local);
  activeCssText = buildStylesheetText(activeSelectors);
  ensureStyleElement(activeCssText);

  if (activeSelectors.length > 0) {
    startObserver();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => scheduleScan(), { once: true });
    } else {
      scheduleScan();
    }
  } else {
    stopObserver();
  }
}

// Re-apply immediately when the user toggles global pause, allowlists the site,
// toggles filter lists, or updates custom rules.
browser.storage.onChanged.addListener((changes, areaName) => {
  if (
    (areaName === 'sync' && changes[SYNC_KEY]) ||
    (areaName === 'local' && changes[LOCAL_KEY])
  ) {
    void applyCosmeticFiltering();
  }
});

void applyCosmeticFiltering();
