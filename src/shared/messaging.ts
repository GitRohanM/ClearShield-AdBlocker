/**
 * Typed runtime messaging contracts between Popup, Options, Content Scripts,
 * YouTube Isolated Bridge, and Background Service Worker / Event Page.
 */
import { browser } from './browser-api.js';
import type {
  BrowserCapabilities,
  ExportPayload,
  LocalData,
  PopupStateResponse,
  RemoteFilterSubscription,
  SyncSettings,
  YouTubeConfigData,
} from './types.js';

export type ExtensionMessage =
  | { type: 'GET_POPUP_STATE'; tabId: number; url?: string }
  | { type: 'SET_GLOBAL_ENABLED'; enabled: boolean }
  | { type: 'TOGGLE_SITE_ALLOWLIST'; hostname: string }
  | { type: 'GET_OPTIONS_STATE' }
  | { type: 'SAVE_SETTINGS'; settings: SyncSettings }
  | { type: 'SAVE_CUSTOM_RULES'; rawRules: string }
  | { type: 'SAVE_YOUTUBE_CONFIG'; config: YouTubeConfigData | null }
  | { type: 'ADD_SUBSCRIPTION'; name: string; url: string; target: 'custom' | 'youtube' }
  | { type: 'REMOVE_SUBSCRIPTION'; id: string }
  | { type: 'UPDATE_SUBSCRIPTION'; id: string }
  | { type: 'EXPORT_ALL' }
  | { type: 'IMPORT_ALL'; payload: ExportPayload }
  | { type: 'ENSURE_BUNDLED_HYDRATED' }
  | { type: 'REPORT_COSMETIC_COUNT'; count: number }
  | { type: 'REPORT_YOUTUBE_STRIPPED'; delta: number };

export interface OptionsStateResponse {
  settings: SyncSettings;
  local: LocalData;
  capabilities: BrowserCapabilities;
}

export interface ActionResult<T = undefined> {
  ok: boolean;
  error?: string;
  data?: T;
}

export interface CustomRulesSaveResult {
  dynamicRuleCount: number;
  cosmeticCount: number;
  errors: string[];
  truncated: number;
}

export async function sendMessage<T = unknown>(message: ExtensionMessage): Promise<T> {
  return (await browser.runtime.sendMessage(message)) as T;
}

export type { PopupStateResponse, RemoteFilterSubscription };
