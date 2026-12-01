/**
 * EasyList / uBlock Origin filter-list converter -> declarativeNetRequest JSON,
 * domain-indexed cosmetic selector bundle, and declarative YouTube config.
 *
 * Handles cross-browser DNR rule-count limits gracefully:
 * - Default total static rule budget is 25,000 (safely below the 30,000
 *   `GUARANTEED_MINIMUM_STATIC_RULES` floor across Chrome, Firefox, and Safari).
 * - Allocates proportional per-ruleset budgets and prioritizes high-value rules
 *   (exceptions > important > domain-anchored blocks > generic rules) before capping.
 * - Enforces a cross-browser RE2/Oniguruma-safe regex cap (400 across static sets).
 *
 * Usage:
 *   npm run convert-filters
 *   tsx scripts/convert-filters.ts --ads path/to/easylist.txt --trackers path/to/easyprivacy.txt --max-rules 25000
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DnrRule } from '../src/shared/browser-api.js';
import { buildCappedDnrRules, parseFilterList } from '../src/shared/rule-parser.js';
import type {
  CosmeticRulesBundle,
  CosmeticRulesetData,
  RulesetId,
  RulesetMetadata,
  YouTubeConfigData,
} from '../src/shared/types.js';
import { DEFAULT_YOUTUBE_CONFIG, validateYouTubeConfig } from '../src/youtube/config-schema.js';

export interface ConvertOptions {
  sources: Record<RulesetId, string>;
  /** Combined static rule cap across all enabled default rulesets */
  maxTotalStaticRules?: number;
  /** Combined regex rule cap across all static rulesets */
  maxTotalRegexRules?: number;
}

export interface ConvertOutput {
  dnrRulesets: Record<RulesetId, DnrRule[]>;
  cosmeticBundle: CosmeticRulesBundle;
  youtubeConfig: YouTubeConfigData;
  metadata: RulesetMetadata;
  report: Record<
    RulesetId,
    {
      networkKept: number;
      networkTruncated: number;
      cosmeticKept: number;
      skipped: number;
      errors: string[];
    }
  >;
}

// Proportional static budget shares so no single massive upstream list crowds out others
const BUDGET_SHARES: Record<RulesetId, number> = {
  ads: 0.48,
  trackers: 0.30,
  annoyances: 0.14,
  youtube: 0.08,
};

const RULESET_IDS: RulesetId[] = ['ads', 'trackers', 'annoyances', 'youtube'];

function countCosmeticEntries(data: CosmeticRulesetData): number {
  const domainCount = Object.values(data.domains).reduce((acc, arr) => acc + arr.length, 0);
  const excCount = Object.values(data.exceptions).reduce((acc, arr) => acc + arr.length, 0);
  return data.generic.length + domainCount + excCount;
}

/**
 * Pure conversion function (tested directly by unit tests and invoked by CLI).
 */
export function convertFilterSources(options: ConvertOptions): ConvertOutput {
  const maxTotal = options.maxTotalStaticRules ?? 25000;
  const maxRegexTotal = options.maxTotalRegexRules ?? 400;
  const generatedAt = new Date().toISOString();

  // First pass: parse all 4 lists
  const parsedMap = {} as Record<RulesetId, ReturnType<typeof parseFilterList>>;
  for (const id of RULESET_IDS) {
    parsedMap[id] = parseFilterList(options.sources[id] ?? '');
  }

  // Compute dynamic redistribution of unused budget shares:
  // If one list has fewer rules than its share, donate its surplus to larger lists
  // while keeping total static rules <= maxTotal!
  const desired = {} as Record<RulesetId, number>;
  const budgets = {} as Record<RulesetId, number>;
  let surplus = 0;

  for (const id of RULESET_IDS) {
    const baseCap = Math.max(100, Math.floor(maxTotal * BUDGET_SHARES[id]));
    const count = parsedMap[id].network.length;
    desired[id] = count;
    if (count < baseCap) {
      budgets[id] = count;
      surplus += baseCap - count;
    } else {
      budgets[id] = baseCap;
    }
  }

  // Redistribute surplus fairly to lists that still have unallocated rules
  if (surplus > 0) {
    const needy = RULESET_IDS.filter((id) => desired[id] > budgets[id]);
    for (const id of needy) {
      if (surplus <= 0) break;
      const extraNeeded = desired[id] - budgets[id];
      const grant = Math.min(extraNeeded, Math.ceil(surplus / needy.length));
      budgets[id] += grant;
      surplus -= grant;
    }
  }

  const dnrRulesets = {} as Record<RulesetId, DnrRule[]>;
  const cosmeticRulesets = {} as Record<RulesetId, CosmeticRulesetData>;
  const counts = {} as Record<RulesetId, { network: number; cosmetic: number }>;
  const report = {} as ConvertOutput['report'];

  let totalStaticNetworkRules = 0;

  for (const id of RULESET_IDS) {
    const parsed = parsedMap[id];
    const regexCap = Math.max(20, Math.floor(maxRegexTotal * BUDGET_SHARES[id]));
    const { rules, truncated } = buildCappedDnrRules(
      parsed.network,
      1, // Static rulesets have independent 1-based ID spaces per ruleset
      budgets[id],
      regexCap,
    );

    dnrRulesets[id] = rules;
    cosmeticRulesets[id] = parsed.cosmetic;

    const cosmeticCount = countCosmeticEntries(parsed.cosmetic);
    counts[id] = { network: rules.length, cosmetic: cosmeticCount };
    totalStaticNetworkRules += rules.length;

    report[id] = {
      networkKept: rules.length,
      networkTruncated: truncated,
      cosmeticKept: cosmeticCount,
      skipped: parsed.skipped,
      errors: parsed.errors,
    };
  }

  // Build declarative YouTube config from lists/youtube.txt directives + youtube cosmetic selectors
  const ytParsed = parsedMap.youtube;
  const ytCosmeticSelectors = Array.from(
    new Set([
      ...DEFAULT_YOUTUBE_CONFIG.cosmeticSelectors,
      ...ytParsed.cosmetic.generic,
      ...(ytParsed.cosmetic.domains['youtube.com'] ?? []),
    ]),
  );

  const ytRawCandidate: YouTubeConfigData = {
    version: 1,
    updatedAt: generatedAt,
    playerAdKeys:
      ytParsed.youtubeDirectives.playerAdKeys.length > 0
        ? ytParsed.youtubeDirectives.playerAdKeys
        : DEFAULT_YOUTUBE_CONFIG.playerAdKeys,
    feedAdRendererKeys:
      ytParsed.youtubeDirectives.feedAdRendererKeys.length > 0
        ? ytParsed.youtubeDirectives.feedAdRendererKeys
        : DEFAULT_YOUTUBE_CONFIG.feedAdRendererKeys,
    interceptUrlPatterns:
      ytParsed.youtubeDirectives.interceptUrlPatterns.length > 0
        ? ytParsed.youtubeDirectives.interceptUrlPatterns
        : DEFAULT_YOUTUBE_CONFIG.interceptUrlPatterns,
    cosmeticSelectors: ytCosmeticSelectors,
    antiAdblockSelectors:
      ytParsed.youtubeDirectives.antiAdblockSelectors.length > 0
        ? ytParsed.youtubeDirectives.antiAdblockSelectors
        : DEFAULT_YOUTUBE_CONFIG.antiAdblockSelectors,
    adStateSelectors: DEFAULT_YOUTUBE_CONFIG.adStateSelectors,
  };

  const youtubeConfig = validateYouTubeConfig(ytRawCandidate).config;

  const cosmeticBundle: CosmeticRulesBundle = {
    version: 1,
    generatedAt,
    rulesets: cosmeticRulesets,
  };

  const metadata: RulesetMetadata = {
    generatedAt,
    counts,
    totalStaticNetworkRules,
    staticRuleBudget: maxTotal,
  };

  return {
    dnrRulesets,
    cosmeticBundle,
    youtubeConfig,
    metadata,
    report,
  };
}

function parseCliArgs(argv: string[]): {
  paths: Record<RulesetId, string>;
  outDir: string;
  maxRules: number;
} {
  const root = process.cwd();
  const paths: Record<RulesetId, string> = {
    ads: path.join(root, 'lists', 'ads.txt'),
    trackers: path.join(root, 'lists', 'trackers.txt'),
    annoyances: path.join(root, 'lists', 'annoyances.txt'),
    youtube: path.join(root, 'lists', 'youtube.txt'),
  };
  let outDir = path.join(root, 'rules');
  let maxRules = 25000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--ads' && next) {
      paths.ads = path.resolve(next);
      i++;
    } else if (arg === '--trackers' && next) {
      paths.trackers = path.resolve(next);
      i++;
    } else if (arg === '--annoyances' && next) {
      paths.annoyances = path.resolve(next);
      i++;
    } else if (arg === '--youtube' && next) {
      paths.youtube = path.resolve(next);
      i++;
    } else if (arg === '--out' && next) {
      outDir = path.resolve(next);
      i++;
    } else if (arg === '--max-rules' && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) maxRules = parsed;
      i++;
    }
  }

  return { paths, outDir, maxRules };
}

function runCli(): void {
  const { paths, outDir, maxRules } = parseCliArgs(process.argv.slice(2));
  const sources = {} as Record<RulesetId, string>;

  for (const id of RULESET_IDS) {
    if (!fs.existsSync(paths[id])) {
      throw new Error(`Filter list file not found for "${id}": ${paths[id]}`);
    }
    sources[id] = fs.readFileSync(paths[id], 'utf8');
  }

  const output = convertFilterSources({
    sources,
    maxTotalStaticRules: maxRules,
  });

  fs.mkdirSync(outDir, { recursive: true });

  for (const id of RULESET_IDS) {
    fs.writeFileSync(
      path.join(outDir, `dnr-${id}.json`),
      JSON.stringify(output.dnrRulesets[id], null, 2) + '\n',
      'utf8',
    );
  }

  fs.writeFileSync(
    path.join(outDir, 'cosmetic-rules.json'),
    JSON.stringify(output.cosmeticBundle, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(outDir, 'youtube-config.json'),
    JSON.stringify(output.youtubeConfig, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(outDir, 'ruleset-meta.json'),
    JSON.stringify(output.metadata, null, 2) + '\n',
    'utf8',
  );

  console.log('[convert-filters] Conversion complete:');
  for (const id of RULESET_IDS) {
    const r = output.report[id];
    console.log(
      `  - ${id.padEnd(11)} network=${String(r.networkKept).padStart(4)} (truncated=${r.networkTruncated}, skipped=${r.skipped}) | cosmetic=${r.cosmeticKept}`,
    );
  }
  console.log(
    `  Total static DNR rules: ${output.metadata.totalStaticNetworkRules} / budget ${output.metadata.staticRuleBudget}`,
  );
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runCli();
}
