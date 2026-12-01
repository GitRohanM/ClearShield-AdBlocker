/**
 * Options page controller:
 * - Enable/disable individual static filter lists & inspect browser DNR quotas
 * - Dedicated isolated YouTube module settings & declarative JSON config editor
 * - Allowlist management
 * - Custom EasyList/uBlock rules with validation & quota reporting
 * - Opt-in HTTPS data-only remote filter subscriptions (on-demand origin permission)
 * - Export / import settings + light/dark theme override
 */
import { browser } from '../shared/browser-api.js';
import {
  sendMessage,
  type ActionResult,
  type CustomRulesSaveResult,
  type OptionsStateResponse,
} from '../shared/messaging.js';
import { normalizeHostname } from '../shared/storage.js';
import type { ExportPayload, ThemePreference, YouTubeConfigData } from '../shared/types.js';
import { DEFAULT_YOUTUBE_CONFIG } from '../youtube/config-schema.js';

let state: OptionsStateResponse | null = null;
let toastTimer: number | null = null;

const elToast = document.getElementById('toast') as HTMLElement;
const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-btn'));
const panels = Array.from(document.querySelectorAll<HTMLElement>('.panel'));

// Filter lists
const chkAds = document.getElementById('list-ads') as HTMLInputElement;
const chkTrackers = document.getElementById('list-trackers') as HTMLInputElement;
const chkAnnoyances = document.getElementById('list-annoyances') as HTMLInputElement;
const metaAds = document.getElementById('meta-ads') as HTMLElement;
const metaTrackers = document.getElementById('meta-trackers') as HTMLElement;
const metaAnnoyances = document.getElementById('meta-annoyances') as HTMLElement;
const quotaDynamicText = document.getElementById('quota-dynamic-text') as HTMLElement;
const quotaDynamicFill = document.getElementById('quota-dynamic-fill') as HTMLElement;
const capsGrid = document.getElementById('caps-grid') as HTMLElement;

// Subscriptions
const subForm = document.getElementById('sub-form') as HTMLFormElement;
const subName = document.getElementById('sub-name') as HTMLInputElement;
const subUrl = document.getElementById('sub-url') as HTMLInputElement;
const subTarget = document.getElementById('sub-target') as HTMLSelectElement;
const subList = document.getElementById('sub-list') as HTMLUListElement;

// YouTube module
const chkYtEnabled = document.getElementById('yt-enabled') as HTMLInputElement;
const chkYtStrip = document.getElementById('yt-strip-player') as HTMLInputElement;
const chkYtCosmetic = document.getElementById('yt-cosmetic') as HTMLInputElement;
const chkYtAntiAdblock = document.getElementById('yt-anti-adblock') as HTMLInputElement;
const metaYouTube = document.getElementById('meta-youtube') as HTMLElement;
const ytConfigEditor = document.getElementById('yt-config-editor') as HTMLTextAreaElement;
const ytSaveConfigBtn = document.getElementById('yt-save-config') as HTMLButtonElement;
const ytResetConfigBtn = document.getElementById('yt-reset-config') as HTMLButtonElement;
const ytConfigStatus = document.getElementById('yt-config-status') as HTMLElement;

// Allowlist
const allowlistForm = document.getElementById('allowlist-form') as HTMLFormElement;
const allowlistInput = document.getElementById('allowlist-input') as HTMLInputElement;
const allowlistItems = document.getElementById('allowlist-items') as HTMLUListElement;

// Custom rules
const customRulesEditor = document.getElementById('custom-rules-editor') as HTMLTextAreaElement;
const saveCustomRulesBtn = document.getElementById('save-custom-rules') as HTMLButtonElement;
const customRulesSummary = document.getElementById('custom-rules-summary') as HTMLElement;
const customRulesErrors = document.getElementById('custom-rules-errors') as HTMLUListElement;

// Settings / Import-Export
const themeRadios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="theme"]'));
const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const importFile = document.getElementById('import-file') as HTMLInputElement;

function showToast(message: string, isError = false): void {
  elToast.textContent = message;
  elToast.className = isError ? 'toast error' : 'toast';
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.add('hidden');
  }, 3500);
}

function applyTheme(theme: ThemePreference): void {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function switchTab(tabName: string): void {
  for (const btn of navButtons) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const panel of panels) {
    panel.classList.toggle('hidden', panel.id !== `panel-${tabName}`);
  }
}

function syncYouTubeSubToggleDisabled(): void {
  const disabled = !chkYtEnabled.checked;
  chkYtStrip.disabled = disabled;
  chkYtCosmetic.disabled = disabled;
  chkYtAntiAdblock.disabled = disabled;
}

function renderCapabilities(): void {
  if (!state) return;
  const { capabilities, local } = state;
  const used = local.dynamicRuleCount;
  const max = capabilities.maxDynamicRules;
  const pct = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;

  quotaDynamicText.textContent = `${used.toLocaleString()} / ${max.toLocaleString()}`;
  quotaDynamicFill.style.width = `${pct}%`;

  const items: Array<[string, string]> = [
    ['Guaranteed Static Floor', capabilities.guaranteedMinStaticRules.toLocaleString()],
    ['Max Enabled Rulesets', String(capabilities.maxEnabledStaticRulesets)],
    ['Max Regex Rules', capabilities.maxRegexRules.toLocaleString()],
    ['Native Count Badge', capabilities.supportsActionCountBadge ? 'Supported' : 'Fallback'],
    ['Per-Tab Rule Stats', capabilities.supportsGetMatchedRules ? 'Supported' : 'Restricted'],
    ['Session Storage', capabilities.supportsStorageSession ? 'Supported' : 'Memory fallback'],
  ];

  capsGrid.textContent = '';
  for (const [label, value] of items) {
    const div = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    div.append(dt, dd);
    capsGrid.appendChild(div);
  }
}

function renderSubscriptions(): void {
  if (!state) return;
  subList.textContent = '';
  const subs = state.local.subscriptions;
  if (subs.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No remote filter subscriptions configured.';
    subList.appendChild(empty);
    return;
  }

  for (const sub of subs) {
    const li = document.createElement('li');
    li.className = 'item-row';

    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${sub.name} (${sub.target === 'youtube' ? 'YouTube Data' : 'Filter List'})`;
    const meta = document.createElement('div');
    meta.className = 'item-meta';
    const updated = sub.lastUpdated ? new Date(sub.lastUpdated).toLocaleString() : 'Never updated';
    meta.textContent = sub.lastError
      ? `${sub.url} · Error: ${sub.lastError}`
      : `${sub.url} · ${sub.ruleCount} rules · ${updated}`;
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.className = 'btn btn-secondary btn-sm';
    updateBtn.textContent = 'Update';
    updateBtn.addEventListener('click', async () => {
      updateBtn.disabled = true;
      updateBtn.textContent = 'Updating…';
      try {
        // Request per-origin host permission inside this direct user click gesture
        const parsed = new URL(sub.url);
        const originPattern = `${parsed.origin}/*`;
        if (browser.permissions?.request) {
          const granted = await browser.permissions.request({ origins: [originPattern] });
          if (!granted) {
            showToast(`Permission denied for ${parsed.origin}.`, true);
            return;
          }
        }
        const res = await sendMessage<ActionResult & { ruleCount?: number }>({
          type: 'UPDATE_SUBSCRIPTION',
          id: sub.id,
        });
        if (res.ok) {
          showToast(`Updated "${sub.name}" (${res.ruleCount ?? 0} entries).`);
        } else {
          showToast(res.error ?? 'Update failed.', true);
        }
        await loadState();
      } finally {
        updateBtn.disabled = false;
      }
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-danger';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', async () => {
      await sendMessage({ type: 'REMOVE_SUBSCRIPTION', id: sub.id });
      showToast(`Removed "${sub.name}".`);
      await loadState();
    });

    actions.append(updateBtn, removeBtn);
    li.append(info, actions);
    subList.appendChild(li);
  }
}

function renderAllowlist(): void {
  if (!state) return;
  allowlistItems.textContent = '';
  const domains = state.settings.allowlist;

  if (domains.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No allowlisted domains.';
    allowlistItems.appendChild(empty);
    return;
  }

  for (const domain of domains) {
    const li = document.createElement('li');
    li.className = 'item-row';

    const span = document.createElement('span');
    span.textContent = domain;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-danger';
    btn.textContent = 'Remove';
    btn.addEventListener('click', async () => {
      if (!state) return;
      state.settings.allowlist = state.settings.allowlist.filter((d) => d !== domain);
      await persistSettings(`Removed ${domain} from allowlist.`);
    });

    li.append(span, btn);
    allowlistItems.appendChild(li);
  }
}

function renderCustomErrors(errors: string[]): void {
  customRulesErrors.textContent = '';
  if (errors.length === 0) {
    customRulesErrors.classList.add('hidden');
    return;
  }
  customRulesErrors.classList.remove('hidden');
  for (const err of errors) {
    const li = document.createElement('li');
    li.textContent = err;
    customRulesErrors.appendChild(li);
  }
}

function renderAll(): void {
  if (!state) return;
  const { settings, local } = state;

  applyTheme(settings.theme);

  // Filter lists
  chkAds.checked = settings.enabledLists.ads;
  chkTrackers.checked = settings.enabledLists.trackers;
  chkAnnoyances.checked = settings.enabledLists.annoyances;

  if (local.rulesetMeta) {
    const c = local.rulesetMeta.counts;
    metaAds.textContent = `${c.ads.network} network rules · ${c.ads.cosmetic} cosmetic rules`;
    metaTrackers.textContent = `${c.trackers.network} network rules · ${c.trackers.cosmetic} cosmetic rules`;
    metaAnnoyances.textContent = `${c.annoyances.network} network rules · ${c.annoyances.cosmetic} cosmetic rules`;
    metaYouTube.textContent = `Master switch (${c.youtube.network} network rules · ${c.youtube.cosmetic} cosmetic rules).`;
  }

  renderCapabilities();
  renderSubscriptions();

  // YouTube module
  chkYtEnabled.checked = settings.youtube.enabled;
  chkYtStrip.checked = settings.youtube.stripPlayerAds;
  chkYtCosmetic.checked = settings.youtube.cosmeticHiding;
  chkYtAntiAdblock.checked = settings.youtube.handleAntiAdblock;
  syncYouTubeSubToggleDisabled();

  const effectiveYt =
    local.youtubeConfigOverride ?? local.bundledYouTubeConfig ?? DEFAULT_YOUTUBE_CONFIG;
  ytConfigEditor.value = JSON.stringify(effectiveYt, null, 2);
  ytConfigStatus.textContent = local.youtubeConfigOverride
    ? 'Using customized / remotely updated YouTube config'
    : 'Using bundled YouTube config';

  // Allowlist
  renderAllowlist();

  // Custom rules
  customRulesEditor.value = local.customRulesRaw;
  renderCustomErrors(local.lastCustomRuleErrors);

  // Theme radio
  for (const radio of themeRadios) {
    radio.checked = radio.value === settings.theme;
  }
}

async function persistSettings(toastMsg?: string): Promise<void> {
  if (!state) return;
  await sendMessage({ type: 'SAVE_SETTINGS', settings: state.settings });
  if (toastMsg) showToast(toastMsg);
  await loadState();
}

async function loadState(): Promise<void> {
  state = await sendMessage<OptionsStateResponse>({ type: 'GET_OPTIONS_STATE' });
  renderAll();
}

// Navigation tabs
for (const btn of navButtons) {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab ?? 'lists';
    switchTab(tab);
    window.history.replaceState(null, '', `#${tab}`);
  });
}

// Static filter list toggles
for (const [checkbox, key] of [
  [chkAds, 'ads'],
  [chkTrackers, 'trackers'],
  [chkAnnoyances, 'annoyances'],
] as const) {
  checkbox.addEventListener('change', async () => {
    if (!state) return;
    state.settings.enabledLists[key] = checkbox.checked;
    await persistSettings('Updated filter lists.');
  });
}

// YouTube toggles
chkYtEnabled.addEventListener('change', async () => {
  if (!state) return;
  state.settings.youtube.enabled = chkYtEnabled.checked;
  syncYouTubeSubToggleDisabled();
  await persistSettings(
    chkYtEnabled.checked ? 'YouTube module enabled.' : 'YouTube module disabled.',
  );
});

for (const [checkbox, key] of [
  [chkYtStrip, 'stripPlayerAds'],
  [chkYtCosmetic, 'cosmeticHiding'],
  [chkYtAntiAdblock, 'handleAntiAdblock'],
] as const) {
  checkbox.addEventListener('change', async () => {
    if (!state) return;
    state.settings.youtube[key] = checkbox.checked;
    await persistSettings('Updated YouTube module settings.');
  });
}

// YouTube declarative JSON config editor
ytSaveConfigBtn.addEventListener('click', async () => {
  try {
    const parsed = JSON.parse(ytConfigEditor.value) as YouTubeConfigData;
    const res = await sendMessage<ActionResult<YouTubeConfigData>>({
      type: 'SAVE_YOUTUBE_CONFIG',
      config: parsed,
    });
    if (res.ok) {
      showToast('Saved declarative YouTube config.');
    } else {
      showToast(res.error ?? 'Saved with sanitized entries.', true);
    }
    await loadState();
  } catch {
    showToast('Invalid JSON syntax in YouTube config.', true);
  }
});

ytResetConfigBtn.addEventListener('click', async () => {
  await sendMessage({ type: 'SAVE_YOUTUBE_CONFIG', config: null });
  showToast('Restored default YouTube config.');
  await loadState();
});

// Subscriptions form
subForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const res = await sendMessage<ActionResult>({
    type: 'ADD_SUBSCRIPTION',
    name: subName.value,
    url: subUrl.value,
    target: subTarget.value === 'youtube' ? 'youtube' : 'custom',
  });
  if (!res.ok) {
    showToast(res.error ?? 'Could not add subscription.', true);
    return;
  }
  subName.value = '';
  subUrl.value = '';
  showToast('Subscription added. Click Update to fetch data.');
  await loadState();
});

// Allowlist form
allowlistForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!state) return;
  const clean = normalizeHostname(allowlistInput.value);
  if (!clean) {
    showToast('Please enter a valid domain name (e.g., example.com).', true);
    return;
  }
  if (!state.settings.allowlist.includes(clean)) {
    state.settings.allowlist = [...state.settings.allowlist, clean];
    await persistSettings(`Added ${clean} to allowlist.`);
  }
  allowlistInput.value = '';
});

// Custom rules save
saveCustomRulesBtn.addEventListener('click', async () => {
  saveCustomRulesBtn.disabled = true;
  try {
    const res = await sendMessage<ActionResult<CustomRulesSaveResult>>({
      type: 'SAVE_CUSTOM_RULES',
      rawRules: customRulesEditor.value,
    });
    if (res.ok && res.data) {
      const { dynamicRuleCount, cosmeticCount, errors, truncated } = res.data;
      let summary = `Active: ${dynamicRuleCount} dynamic network rules, ${cosmeticCount} cosmetic selectors.`;
      if (truncated > 0) {
        summary += ` (${truncated} rules truncated due to browser dynamic rule quota.)`;
      }
      customRulesSummary.textContent = summary;
      renderCustomErrors(errors);
      showToast('Custom rules saved and applied.');
      await loadState();
    } else {
      showToast(res.error ?? 'Failed to save custom rules.', true);
    }
  } finally {
    saveCustomRulesBtn.disabled = false;
  }
});

// Theme radios
for (const radio of themeRadios) {
  radio.addEventListener('change', async () => {
    if (!state || !radio.checked) return;
    state.settings.theme = radio.value as ThemePreference;
    applyTheme(state.settings.theme);
    await persistSettings('Theme updated.');
  });
}

// Export JSON
exportBtn.addEventListener('click', async () => {
  const res = await sendMessage<ActionResult<ExportPayload>>({ type: 'EXPORT_ALL' });
  if (!res.ok || !res.data) {
    showToast('Failed to export settings.', true);
    return;
  }
  const blob = new Blob([JSON.stringify(res.data, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `clearshield-settings-${dateStamp}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Exported ClearShield settings.');
});

// Import JSON
importFile.addEventListener('change', async () => {
  const file = importFile.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text) as ExportPayload;
    const res = await sendMessage<ActionResult>({
      type: 'IMPORT_ALL',
      payload,
    });
    if (res.ok) {
      showToast('Imported settings successfully.');
      await loadState();
    } else {
      showToast(res.error ?? 'Import failed.', true);
    }
  } catch {
    showToast('Selected file is not valid JSON.', true);
  } finally {
    importFile.value = '';
  }
});

// Deep-link hash support (e.g., options.html#youtube)
const initialHash = window.location.hash.replace(/^#/, '');
if (['lists', 'youtube', 'allowlist', 'custom', 'settings'].includes(initialHash)) {
  switchTab(initialHash);
}

void loadState().catch((err) => {
  showToast('Failed to load extension settings.', true);
  console.error('[ClearShield Options]', err);
});
