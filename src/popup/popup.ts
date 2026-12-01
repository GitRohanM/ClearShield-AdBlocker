/**
 * Popup UI controller:
 * - Global on/off toggle
 * - Per-site pause / allowlist toggle
 * - Current-tab blocked request & cosmetic element count
 * - YouTube module quick indicator when viewing youtube.com
 */
import { browser } from '../shared/browser-api.js';
import { sendMessage, type PopupStateResponse } from '../shared/messaging.js';
import type { ThemePreference } from '../shared/types.js';

const elBrandIcon = document.getElementById('brand-icon') as HTMLImageElement;
const elGlobalStatus = document.getElementById('global-status') as HTMLElement;
const elGlobalToggle = document.getElementById('global-toggle') as HTMLButtonElement;
const elStatTotal = document.getElementById('stat-total') as HTMLElement;
const elStatNetwork = document.getElementById('stat-network') as HTMLElement;
const elStatCosmetic = document.getElementById('stat-cosmetic') as HTMLElement;
const elStatYtWrap = document.getElementById('stat-yt-wrap') as HTMLElement;
const elStatYouTube = document.getElementById('stat-youtube') as HTMLElement;
const elStatHint = document.getElementById('stat-hint') as HTMLElement;
const elProtectionPill = document.getElementById('protection-pill') as HTMLElement;
const elSiteHostname = document.getElementById('site-hostname') as HTMLElement;
const elSiteToggleBtn = document.getElementById('site-toggle-btn') as HTMLButtonElement;
const elReloadBanner = document.getElementById('reload-banner') as HTMLElement;
const elReloadTabBtn = document.getElementById('reload-tab-btn') as HTMLButtonElement;
const elYtBanner = document.getElementById('yt-banner') as HTMLElement;
const elYtModuleStatus = document.getElementById('yt-module-status') as HTMLElement;
const elOpenYtOptions = document.getElementById('open-yt-options') as HTMLButtonElement;
const elOpenOptionsBtn = document.getElementById('open-options-btn') as HTMLButtonElement;

let activeTabId = -1;
let activeTabUrl: string | undefined;
let currentState: PopupStateResponse | null = null;

function applyTheme(theme: ThemePreference): void {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function render(state: PopupStateResponse): void {
  currentState = state;
  applyTheme(state.settings.theme);

  const enabled = state.settings.enabled;
  elGlobalToggle.setAttribute('aria-checked', String(enabled));
  elBrandIcon.src = enabled ? '../icons/icon-32.png' : '../icons/icon-paused-32.png';

  if (!enabled) {
    elGlobalStatus.textContent = 'Paused globally';
    elProtectionPill.textContent = 'Paused';
    elProtectionPill.className = 'badge-pill paused';
  } else if (state.isAllowlisted) {
    elGlobalStatus.textContent = 'Paused on this site';
    elProtectionPill.textContent = 'Allowlisted';
    elProtectionPill.className = 'badge-pill allowlisted';
  } else {
    elGlobalStatus.textContent = 'Blocking ads & trackers';
    elProtectionPill.textContent = 'Active';
    elProtectionPill.className = 'badge-pill';
  }

  // Tab blocked counts
  const net = state.stats.networkBlocked;
  const cos = state.stats.cosmeticHidden;
  const yt = state.stats.youtubeAdsStripped;

  elStatCosmetic.textContent = String(cos);
  elStatYouTube.textContent = String(yt);
  elStatYtWrap.classList.toggle('hidden', !state.isYouTube);

  if (net !== null) {
    elStatNetwork.textContent = String(net);
    elStatTotal.textContent = String(net + cos + (state.isYouTube ? yt : 0));
    elStatHint.classList.add('hidden');
  } else {
    elStatNetwork.textContent = state.stats.badgeSupported ? 'See badge' : 'N/A';
    elStatTotal.textContent = String(cos + (state.isYouTube ? yt : 0));
    elStatHint.textContent = state.stats.badgeSupported
      ? 'Network block count is shown natively on the toolbar badge.'
      : 'Per-tab network rule inspection is restricted on this page.';
    elStatHint.classList.remove('hidden');
  }

  // Site allowlist card
  if (state.isHttpPage && state.hostname) {
    elSiteHostname.textContent = state.hostname;
    elSiteHostname.title = state.hostname;
    elSiteToggleBtn.disabled = !enabled;
    if (state.isAllowlisted) {
      elSiteToggleBtn.textContent = 'Resume on site';
      elSiteToggleBtn.classList.add('active-allow');
    } else {
      elSiteToggleBtn.textContent = 'Pause on site';
      elSiteToggleBtn.classList.remove('active-allow');
    }
  } else {
    elSiteHostname.textContent = 'Browser internal page';
    elSiteHostname.title = '';
    elSiteToggleBtn.textContent = 'Unavailable';
    elSiteToggleBtn.disabled = true;
    elSiteToggleBtn.classList.remove('active-allow');
  }

  // YouTube module banner
  if (state.isYouTube) {
    elYtBanner.classList.remove('hidden');
    if (!enabled || state.isAllowlisted) {
      elYtModuleStatus.textContent = 'Paused';
    } else {
      elYtModuleStatus.textContent = state.settings.youtube.enabled ? 'Active' : 'Disabled';
    }
  } else {
    elYtBanner.classList.add('hidden');
  }
}

async function refreshState(): Promise<void> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  activeTabId = tab?.id ?? -1;
  activeTabUrl = tab?.url;

  const state = await sendMessage<PopupStateResponse>({
    type: 'GET_POPUP_STATE',
    tabId: activeTabId,
    url: activeTabUrl,
  });
  render(state);
}

elGlobalToggle.addEventListener('click', async () => {
  if (!currentState) return;
  const nextEnabled = !currentState.settings.enabled;
  elGlobalToggle.disabled = true;
  try {
    await sendMessage({ type: 'SET_GLOBAL_ENABLED', enabled: nextEnabled });
    elReloadBanner.classList.remove('hidden');
    await refreshState();
  } finally {
    elGlobalToggle.disabled = false;
  }
});

elSiteToggleBtn.addEventListener('click', async () => {
  if (!currentState?.hostname) return;
  elSiteToggleBtn.disabled = true;
  try {
    await sendMessage({
      type: 'TOGGLE_SITE_ALLOWLIST',
      hostname: currentState.hostname,
    });
    elReloadBanner.classList.remove('hidden');
    await refreshState();
  } finally {
    elSiteToggleBtn.disabled = false;
  }
});

elReloadTabBtn.addEventListener('click', async () => {
  if (activeTabId >= 0) {
    await browser.tabs.reload(activeTabId);
    window.close();
  }
});

elOpenOptionsBtn.addEventListener('click', () => {
  void browser.runtime.openOptionsPage();
});

elOpenYtOptions.addEventListener('click', () => {
  const url = browser.runtime.getURL('options/options.html#youtube');
  void browser.tabs.create({ url });
});

void refreshState().catch((err) => {
  elGlobalStatus.textContent = 'Unable to load status';
  console.error('[ClearShield Popup]', err);
});
