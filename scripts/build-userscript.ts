/**
 * Compiles ClearShield into a single standalone `.user.js` file
 * (`dist/clearshield.user.js`) that runs in Chrome, Edge, Brave, Opera,
 * Firefox, and Safari via any userscript manager.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import type { DnrRule } from '../src/shared/browser-api.js';
import type {
  CosmeticRulesBundle,
  CosmeticRulesetData,
  YouTubeConfigData,
} from '../src/shared/types.js';

const ROOT = process.cwd();
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};

function mergeCosmetic(sets: CosmeticRulesetData[]): CosmeticRulesetData {
  const out: CosmeticRulesetData = {
    generic: [],
    domains: {},
    exceptions: {},
    excludedGeneric: {},
  };
  const seenGeneric = new Set<string>();

  for (const s of sets) {
    for (const g of s.generic) {
      if (!seenGeneric.has(g)) {
        seenGeneric.add(g);
        out.generic.push(g);
      }
    }
    const mergeMap = (dst: Record<string, string[]>, src: Record<string, string[]>) => {
      for (const [domain, list] of Object.entries(src)) {
        if (!dst[domain]) dst[domain] = [];
        for (const item of list) {
          if (!dst[domain].includes(item)) dst[domain].push(item);
        }
      }
    };
    mergeMap(out.domains, s.domains);
    mergeMap(out.exceptions, s.exceptions);
    mergeMap(out.excludedGeneric, s.excludedGeneric);
  }
  return out;
}

function extractBlockedDomains(rules: DnrRule[]): string[] {
  const domains = new Set<string>();
  for (const rule of rules) {
    if (rule.action.type !== 'block') continue;
    const filter = rule.condition.urlFilter;
    if (!filter) continue;
    const match = /^\|\|([a-z0-9.-]+)\^$/i.exec(filter);
    if (match) {
      domains.add(match[1].toLowerCase());
    }
  }
  return Array.from(domains).sort();
}

async function main(): Promise<void> {
  const rulesDir = path.join(ROOT, 'rules');
  const cosmeticBundle = JSON.parse(
    fs.readFileSync(path.join(rulesDir, 'cosmetic-rules.json'), 'utf8'),
  ) as CosmeticRulesBundle;
  const youtubeConfig = JSON.parse(
    fs.readFileSync(path.join(rulesDir, 'youtube-config.json'), 'utf8'),
  ) as YouTubeConfigData;
  const adsDnr = JSON.parse(
    fs.readFileSync(path.join(rulesDir, 'dnr-ads.json'), 'utf8'),
  ) as DnrRule[];
  const trackersDnr = JSON.parse(
    fs.readFileSync(path.join(rulesDir, 'dnr-trackers.json'), 'utf8'),
  ) as DnrRule[];

  const mergedCosmetic = mergeCosmetic([
    cosmeticBundle.rulesets.ads,
    cosmeticBundle.rulesets.trackers,
  ]);
  const blockedDomains = extractBlockedDomains([...adsDnr, ...trackersDnr]);

  const banner = [
    '// ==UserScript==',
    '// @name         ClearShield Ad Blocker (Single-File Universal)',
    '// @namespace    https://github.com/GitRohanM/ClearShield-AdBlocker',
    `// @version      ${PKG.version}`,
    '// @description  Lightweight, zero-telemetry cosmetic ad blocker & YouTube ad sanitizer for all browsers. Press Alt+Shift+C to pause/resume on the current site.',
    '// @match        *://*/*',
    '// @run-at       document-start',
    '// @grant        none',
    '// @license      MIT',
    '// ==/UserScript==',
    '',
  ].join('\n');

  const outPath = path.join(ROOT, 'dist', 'clearshield.user.js');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'userscript', 'index.ts')],
    outfile: outPath,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome111', 'firefox128', 'safari16.4'],
    minify: process.env.NODE_ENV === 'production',
    legalComments: 'none',
    banner: { js: banner },
    define: {
      __CLEARSHIELD_COSMETIC__: JSON.stringify(mergedCosmetic),
      __CLEARSHIELD_YOUTUBE_CONFIG__: JSON.stringify(youtubeConfig),
      __CLEARSHIELD_BLOCKED_DOMAINS__: JSON.stringify(blockedDomains),
    },
  });

  const kb = (fs.statSync(outPath).size / 1024).toFixed(2);
  console.log(`[build:userscript] Built single-file userscript -> dist/clearshield.user.js (${kb} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
