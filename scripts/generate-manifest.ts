/**
 * Target-aware Manifest V3 generator for Chromium, Firefox, and Safari.
 * Produces a minimal-permission manifest per browser target from one definition.
 */

export type BuildTarget = 'chromium' | 'firefox' | 'safari' | 'universal';

export interface ManifestRuleResource {
  id: string;
  enabled: boolean;
  path: string;
}

export interface ExtensionManifest {
  manifest_version: 3;
  name: string;
  short_name: string;
  version: string;
  description: string;
  icons: Record<string, string>;
  action: {
    default_title: string;
    default_popup: string;
    default_icon: Record<string, string>;
  };
  options_ui: {
    page: string;
    open_in_tab: boolean;
  };
  permissions: string[];
  optional_host_permissions: string[];
  declarative_net_request: {
    rule_resources: ManifestRuleResource[];
  };
  background:
    | { service_worker: string }
    | { scripts: string[] }
    | { service_worker: string; scripts: string[] };
  content_scripts: Array<{
    matches: string[];
    js: string[];
    run_at: 'document_start' | 'document_end' | 'document_idle';
    all_frames?: boolean;
    world?: 'ISOLATED' | 'MAIN';
  }>;
  content_security_policy: {
    extension_pages: string;
  };
  web_accessible_resources?: Array<{
    resources: string[];
    matches: string[];
  }>;
  minimum_chrome_version?: string;
  browser_specific_settings?: {
    gecko: {
      id: string;
      strict_min_version: string;
      data_collection_permissions: {
        required: string[];
      };
    };
    gecko_android: {
      strict_min_version: string;
    };
  };
}

export const STATIC_RULE_RESOURCES: ManifestRuleResource[] = [
  { id: 'ads', enabled: true, path: 'rules/dnr-ads.json' },
  { id: 'trackers', enabled: true, path: 'rules/dnr-trackers.json' },
  { id: 'annoyances', enabled: false, path: 'rules/dnr-annoyances.json' },
  { id: 'youtube', enabled: true, path: 'rules/dnr-youtube.json' },
];

const DEFAULT_ICONS: Record<string, string> = {
  '16': 'icons/icon-16.png',
  '32': 'icons/icon-32.png',
  '48': 'icons/icon-48.png',
  '128': 'icons/icon-128.png',
};

export function generateManifest(
  target: BuildTarget,
  version: string,
): ExtensionManifest {
  const base: Omit<ExtensionManifest, 'background'> = {
    manifest_version: 3,
    name: 'ClearShield Ad Blocker',
    short_name: 'ClearShield',
    version,
    description:
      'Lightweight, privacy-respecting ad and tracker blocker with cosmetic filtering and an isolated YouTube module. Zero telemetry.',
    icons: DEFAULT_ICONS,
    action: {
      default_title: 'ClearShield Ad Blocker',
      default_popup: 'popup/popup.html',
      default_icon: DEFAULT_ICONS,
    },
    options_ui: {
      page: 'options/options.html',
      open_in_tab: true,
    },
    // Minimal permissions:
    // - declarativeNetRequest: native engine-level network blocking & allowlisting
    // - storage: sync settings + local filter/custom-rule cache
    // - activeTab: transient active-tab hostname + getMatchedRules on popup click
    permissions: ['declarativeNetRequest', 'storage', 'activeTab'],
    // Requested per-origin on demand ONLY if user opts into remote data-only list updates
    optional_host_permissions: ['https://*/*'],
    declarative_net_request: {
      rule_resources: STATIC_RULE_RESOURCES.map((r) => ({ ...r })),
    },
    content_scripts: [
      {
        matches: ['http://*/*', 'https://*/*'],
        js: ['content/cosmetic-filter.js'],
        run_at: 'document_start',
        all_frames: true,
      },
      {
        matches: ['*://*.youtube.com/*'],
        js: ['youtube/youtube-isolated.js'],
        run_at: 'document_start',
        all_frames: false,
      },
      {
        matches: ['*://*.youtube.com/*'],
        js: ['youtube/youtube-main.js'],
        run_at: 'document_start',
        all_frames: false,
        world: 'MAIN',
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none';",
    },
  };

  if (target === 'chromium') {
    return {
      ...base,
      background: {
        service_worker: 'background/index.js',
      },
      // Chrome 111+ guarantees static world: "MAIN" and full DNR action options
      minimum_chrome_version: '111',
    };
  }

  if (target === 'firefox') {
    return {
      ...base,
      // Firefox MV3 uses non-persistent background event pages
      background: {
        scripts: ['background/index.js'],
      },
      browser_specific_settings: {
        gecko: {
          id: 'clearshield@clearshield.ext',
          // Firefox 128+ supports native MV3 world: "MAIN", optional_host_permissions, and full DNR
          strict_min_version: '128.0',
          data_collection_permissions: {
            required: ['none'],
          },
        },
        gecko_android: {
          strict_min_version: '128.0',
        },
      },
    };
  }

  if (target === 'universal') {
    // Unified cross-browser MV3 manifest (WECG / MDN standard):
    // - Chrome/Edge/Brave/Opera 121+ & Safari 16.4+ run `service_worker` and ignore `scripts`
    // - Firefox 128+ runs `scripts` as a non-persistent event page and ignores `service_worker`
    // - Scoped `web_accessible_resources` provides fallback MAIN-world loading on older Safari
    return {
      ...base,
      background: {
        service_worker: 'background/index.js',
        scripts: ['background/index.js'],
      },
      browser_specific_settings: {
        gecko: {
          id: 'clearshield@clearshield.ext',
          strict_min_version: '128.0',
          data_collection_permissions: {
            required: ['none'],
          },
        },
        gecko_android: {
          strict_min_version: '128.0',
        },
      },
      web_accessible_resources: [
        {
          resources: ['youtube/youtube-main.js'],
          matches: ['*://*.youtube.com/*'],
        },
      ],
    };
  }

  // Safari (dist/safari-src -> converted via xcrun safari-web-extension-converter)
  return {
    ...base,
    background: {
      service_worker: 'background/index.js',
    },
    // Scoped strictly to YouTube so youtube-isolated.ts can feature-detect and
    // inject youtube-main.js as a fallback on older Safari/WebKit versions that
    // ignore static `world: "MAIN"` in manifest.json.
    web_accessible_resources: [
      {
        resources: ['youtube/youtube-main.js'],
        matches: ['*://*.youtube.com/*'],
      },
    ],
  };
}
