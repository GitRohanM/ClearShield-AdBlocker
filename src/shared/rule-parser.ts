/**
 * Shared EasyList / uBlock Origin filter-list parser used both at build time
 * (`scripts/convert-filters.ts`) and at runtime (custom user rules & opt-in
 * data-only filter list updates).
 *
 * Strictly declarative — never evaluates or executes any rule content.
 */
import type { DnrRule, DnrRuleCondition } from './browser-api.js';
import type { CosmeticRulesetData } from './types.js';
import { isSafeCssSelector } from '../youtube/config-schema.js';

export interface ParsedNetworkCandidate {
  rule: Omit<DnrRule, 'id'>;
  /** Higher score = kept first if a ruleset hits browser rule-count caps */
  score: number;
  isRegex: boolean;
  sourceLine: number;
  raw: string;
}

export interface YouTubeDirectives {
  playerAdKeys: string[];
  feedAdRendererKeys: string[];
  interceptUrlPatterns: string[];
  antiAdblockSelectors: string[];
}

export interface ParseFilterListResult {
  network: ParsedNetworkCandidate[];
  cosmetic: CosmeticRulesetData;
  youtubeDirectives: YouTubeDirectives;
  errors: string[];
  skipped: number;
}

const RESOURCE_TYPE_MAP: Record<string, string> = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  object: 'object',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  ping: 'ping',
  beacon: 'ping',
  media: 'media',
  font: 'font',
  websocket: 'websocket',
  other: 'other',
  document: 'main_frame',
  main_frame: 'main_frame',
  csp_report: 'csp_report',
};

const UNSUPPORTED_MODIFIERS = new Set([
  'popup',
  'popunder',
  'generichide',
  'elemhide',
  'genericblock',
  'badfilter',
  'webrtc',
  'inline-script',
  'inline-font',
  'all',
  'empty',
  'mp4',
  'cname',
]);

function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return false;
  }
  return true;
}

/**
 * Checks whether a regex pattern is safe for both Chromium/Firefox (RE2) and
 * Safari (WebKit/Oniguruma) DNR compilers.
 */
export function isCrossBrowserSafeRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 200 || !isAscii(pattern)) return false;
  // RE2 does not support lookarounds or backreferences
  if (/\(\?[=!<]/.test(pattern)) return false;
  if (/\\[1-9]/.test(pattern)) return false;
  // Reject catastrophic nested quantifier shapes like (.+)+ or (a*)*
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function normalizeDomainToken(token: string): string | null {
  const clean = token.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  if (!clean || clean.length > 253) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(clean)) {
    return null;
  }
  return clean;
}

function pushUnique(target: string[], value: string): void {
  if (!target.includes(value)) {
    target.push(value);
  }
}

function pushUniqueMap(map: Record<string, string[]>, key: string, value: string): void {
  if (!map[key]) {
    map[key] = [value];
  } else if (!map[key].includes(value)) {
    map[key].push(value);
  }
}

/**
 * Parses a cosmetic filter line (`##`, `#@#`) into the cosmetic ruleset bucket.
 */
function parseCosmeticLine(
  line: string,
  lineNum: number,
  cosmetic: CosmeticRulesetData,
  errors: string[],
): boolean {
  // Ignore uBlock extended/scriptlet/HTML rules (#?#, #$#, ##+js, #@#+js)
  if (/#[?$%]#/.test(line) || /#@?#\+js\(/.test(line)) {
    return false;
  }

  let isException = false;
  let splitIdx = line.indexOf('#@#');
  let sepLen = 3;
  if (splitIdx !== -1) {
    isException = true;
  } else {
    splitIdx = line.indexOf('##');
    sepLen = 2;
  }
  if (splitIdx === -1) return false;

  const domainPart = line.slice(0, splitIdx).trim();
  const selector = line.slice(splitIdx + sepLen).trim();

  if (!isSafeCssSelector(selector)) {
    errors.push(`Line ${lineNum}: skipped unsupported or unsafe CSS selector "${selector.slice(0, 60)}"`);
    return false;
  }

  if (!domainPart) {
    if (!isException) {
      pushUnique(cosmetic.generic, selector);
      return true;
    }
    return false;
  }

  const rawDomains = domainPart.split(',').map((d) => d.trim()).filter(Boolean);
  const included: string[] = [];
  const excluded: string[] = [];

  for (const rawDomain of rawDomains) {
    if (rawDomain.startsWith('~')) {
      const normalized = normalizeDomainToken(rawDomain.slice(1));
      if (normalized) excluded.push(normalized);
    } else {
      const normalized = normalizeDomainToken(rawDomain);
      if (normalized) included.push(normalized);
    }
  }

  if (isException) {
    for (const domain of included) {
      pushUniqueMap(cosmetic.exceptions, domain, selector);
    }
    return included.length > 0;
  }

  if (included.length === 0 && excluded.length > 0) {
    // `~example.com##.ad` -> generic selector excluded on example.com
    pushUnique(cosmetic.generic, selector);
    for (const domain of excluded) {
      pushUniqueMap(cosmetic.excludedGeneric, domain, selector);
    }
    return true;
  }

  for (const domain of included) {
    pushUniqueMap(cosmetic.domains, domain, selector);
  }
  for (const domain of excluded) {
    pushUniqueMap(cosmetic.exceptions, domain, selector);
  }
  return included.length > 0;
}

/**
 * Splits a network rule into pattern and optional `$options` suffix,
 * taking care not to split inside a `/regex/` literal.
 */
function splitPatternAndOptions(rawPattern: string): { pattern: string; optionsRaw: string } {
  if (rawPattern.startsWith('/')) {
    const lastSlash = rawPattern.lastIndexOf('/');
    if (lastSlash > 0) {
      const rest = rawPattern.slice(lastSlash + 1);
      if (rest.startsWith('$')) {
        return {
          pattern: rawPattern.slice(0, lastSlash + 1),
          optionsRaw: rest.slice(1),
        };
      }
      if (rest === '') {
        return { pattern: rawPattern, optionsRaw: '' };
      }
    }
  }

  const dollarIdx = rawPattern.lastIndexOf('$');
  if (dollarIdx === -1) {
    return { pattern: rawPattern, optionsRaw: '' };
  }
  return {
    pattern: rawPattern.slice(0, dollarIdx),
    optionsRaw: rawPattern.slice(dollarIdx + 1),
  };
}

/**
 * Parses a single network filter line into a DNR candidate rule (without ID).
 */
function parseNetworkLine(
  line: string,
  lineNum: number,
  errors: string[],
): ParsedNetworkCandidate | null {
  let working = line.trim();
  let isException = false;
  if (working.startsWith('@@')) {
    isException = true;
    working = working.slice(2);
  }

  const { pattern, optionsRaw } = splitPatternAndOptions(working);
  if (!pattern && !optionsRaw) return null;

  const condition: DnrRuleCondition = {};
  let isImportant = false;
  let isDocumentAllow = false;
  let isRegex = false;

  // Pattern handling
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
    const regexBody = pattern.slice(1, -1);
    if (!isCrossBrowserSafeRegex(regexBody)) {
      errors.push(`Line ${lineNum}: skipped unsafe or non-RE2 regex "${pattern.slice(0, 60)}"`);
      return null;
    }
    condition.regexFilter = regexBody;
    isRegex = true;
  } else if (pattern) {
    if (!isAscii(pattern)) {
      errors.push(`Line ${lineNum}: skipped non-ASCII urlFilter "${pattern.slice(0, 60)}"`);
      return null;
    }
    condition.urlFilter = pattern;
  }

  const includeTypes: string[] = [];
  const excludeTypes: string[] = [];

  if (optionsRaw) {
    const tokens = optionsRaw.split(',').map((t) => t.trim()).filter(Boolean);
    for (const token of tokens) {
      const lower = token.toLowerCase();

      if (lower.startsWith('domain=')) {
        const domainSpec = token.slice(7);
        const initDomains: string[] = [];
        const exclInitDomains: string[] = [];
        for (const item of domainSpec.split('|')) {
          if (!item) continue;
          if (item.startsWith('~')) {
            const d = normalizeDomainToken(item.slice(1));
            if (d) exclInitDomains.push(d);
          } else {
            const d = normalizeDomainToken(item);
            if (d) initDomains.push(d);
          }
        }
        if (initDomains.length > 0) condition.initiatorDomains = initDomains;
        if (exclInitDomains.length > 0) condition.excludedInitiatorDomains = exclInitDomains;
        continue;
      }

      if (lower.startsWith('redirect=') || lower.startsWith('redirect-rule=') || lower.startsWith('csp=') || lower.startsWith('removeparam=') || lower.startsWith('denyallow=') || lower.startsWith('header=')) {
        return null;
      }

      if (lower === 'third-party' || lower === '3p') {
        condition.domainType = 'thirdParty';
        continue;
      }
      if (lower === '~third-party' || lower === 'first-party' || lower === '1p') {
        condition.domainType = 'firstParty';
        continue;
      }
      if (lower === 'match-case') {
        condition.isUrlFilterCaseSensitive = true;
        continue;
      }
      if (lower === 'important') {
        isImportant = true;
        continue;
      }
      if (lower === 'document' || lower === 'doc') {
        if (isException) {
          isDocumentAllow = true;
          continue;
        }
        return null;
      }
      if (UNSUPPORTED_MODIFIERS.has(lower)) {
        return null;
      }

      if (lower.startsWith('~')) {
        const mapped = RESOURCE_TYPE_MAP[lower.slice(1)];
        if (mapped) {
          pushUnique(excludeTypes, mapped);
          continue;
        }
        return null;
      }

      const mapped = RESOURCE_TYPE_MAP[lower];
      if (mapped) {
        pushUnique(includeTypes, mapped);
        continue;
      }

      // Unknown option: skip conservatively so we never emit malformed DNR JSON
      return null;
    }
  }

  if (isDocumentAllow) {
    condition.resourceTypes = ['main_frame', 'sub_frame'];
  } else if (includeTypes.length > 0) {
    condition.resourceTypes = includeTypes;
  } else if (excludeTypes.length > 0) {
    condition.excludedResourceTypes = excludeTypes;
  } else {
    // Avoid accidentally blocking top-level document navigations for plain block rules
    if (!isException) {
      condition.excludedResourceTypes = ['main_frame'];
    }
  }

  // Must have at least a urlFilter, regexFilter, or initiatorDomains
  if (!condition.urlFilter && !condition.regexFilter && !condition.initiatorDomains) {
    return null;
  }

  // Priority hierarchy:
  // - allowAllRequests / $document exception: 400
  // - important block: 300
  // - regular exception (@@): 200
  // - domain-scoped block: 120
  // - generic block: 100
  let priority = 100;
  if (isDocumentAllow) {
    priority = 400;
  } else if (isImportant && !isException) {
    priority = 300;
  } else if (isException) {
    priority = 200;
  } else if (condition.initiatorDomains?.length) {
    priority = 120;
  }

  // Ranking score when trimming to browser static/dynamic rule limits:
  // Keep exceptions, domain-anchored rules (`||domain^`), and important rules first.
  let score = 50;
  if (isException) score += 40;
  if (isImportant) score += 25;
  if (condition.urlFilter?.startsWith('||')) score += 30;
  if (condition.domainType === 'thirdParty') score += 10;
  if (condition.initiatorDomains?.length) score += 8;
  if (isRegex) score -= 20;

  const actionType: DnrRule['action']['type'] = isDocumentAllow
    ? 'allowAllRequests'
    : isException
      ? 'allow'
      : 'block';

  return {
    rule: {
      priority,
      action: { type: actionType },
      condition,
    },
    score,
    isRegex,
    sourceLine: lineNum,
    raw: line,
  };
}

/**
 * Parses full EasyList/uBlock-style filter text into network DNR candidates,
 * cosmetic rules, and optional declarative YouTube directives.
 */
export function parseFilterList(text: string): ParseFilterListResult {
  const network: ParsedNetworkCandidate[] = [];
  const cosmetic: CosmeticRulesetData = {
    generic: [],
    domains: {},
    exceptions: {},
    excludedGeneric: {},
  };
  const youtubeDirectives: YouTubeDirectives = {
    playerAdKeys: [],
    feedAdRendererKeys: [],
    interceptUrlPatterns: [],
    antiAdblockSelectors: [],
  };
  const errors: string[] = [];
  let skipped = 0;

  const lines = text.split(/\r?\n/);
  const dedupeNetwork = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    // Declarative data-only directives for the isolated YouTube module
    if (trimmed.startsWith('!@yt-')) {
      const spaceIdx = trimmed.indexOf(' ');
      if (spaceIdx !== -1) {
        const directive = trimmed.slice(0, spaceIdx);
        const value = trimmed.slice(spaceIdx + 1).trim();
        if (directive === '!@yt-player-key' && value) {
          pushUnique(youtubeDirectives.playerAdKeys, value);
        } else if (directive === '!@yt-feed-key' && value) {
          pushUnique(youtubeDirectives.feedAdRendererKeys, value);
        } else if (directive === '!@yt-intercept-url' && value) {
          pushUnique(youtubeDirectives.interceptUrlPatterns, value);
        } else if (directive === '!@yt-anti-adblock' && value && isSafeCssSelector(value)) {
          pushUnique(youtubeDirectives.antiAdblockSelectors, value);
        }
      }
      continue;
    }

    // Standard comments and Adblock header
    if (trimmed.startsWith('!') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      continue;
    }

    // Cosmetic rules (`##`, `#@#`, `#?#`, etc.)
    if (trimmed.includes('##') || trimmed.includes('#@#') || /#[?$%]#/.test(trimmed)) {
      const parsed = parseCosmeticLine(trimmed, lineNum, cosmetic, errors);
      if (!parsed) skipped++;
      continue;
    }

    const candidate = parseNetworkLine(trimmed, lineNum, errors);
    if (!candidate) {
      skipped++;
      continue;
    }

    const dedupeKey = JSON.stringify(candidate.rule);
    if (dedupeNetwork.has(dedupeKey)) {
      continue;
    }
    dedupeNetwork.add(dedupeKey);
    network.push(candidate);
  }

  return { network, cosmetic, youtubeDirectives, errors, skipped };
}

/**
 * Prioritizes and assigns sequential DNR rule IDs while enforcing total and
 * regex rule limits gracefully.
 */
export function buildCappedDnrRules(
  candidates: ParsedNetworkCandidate[],
  startId: number,
  maxTotal: number,
  maxRegex: number,
): { rules: DnrRule[]; truncated: number } {
  const sorted = [...candidates].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.sourceLine - b.sourceLine;
  });

  const rules: DnrRule[] = [];
  let regexCount = 0;
  let nextId = startId;

  for (const item of sorted) {
    if (rules.length >= maxTotal) break;
    if (item.isRegex) {
      if (regexCount >= maxRegex) continue;
      regexCount++;
    }
    rules.push({
      id: nextId++,
      ...item.rule,
    });
  }

  return {
    rules,
    truncated: Math.max(0, candidates.length - rules.length),
  };
}
