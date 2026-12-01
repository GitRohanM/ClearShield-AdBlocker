import assert from 'node:assert/strict';
import test from 'node:test';
import { convertFilterSources } from '../scripts/convert-filters.js';
import { generateManifest } from '../scripts/generate-manifest.js';
import { buildCappedDnrRules, isCrossBrowserSafeRegex, parseFilterList } from '../src/shared/rule-parser.js';
import { isSafeCssSelector, validateYouTubeConfig } from '../src/youtube/config-schema.js';
import { stripYouTubeAds } from '../src/youtube/player-sanitizer.js';

test('generateManifest emits browser-appropriate MV3 manifests with minimal permissions', () => {
  const chromium = generateManifest('chromium', '1.0.0');
  assert.equal(chromium.manifest_version, 3);
  assert.deepEqual(chromium.background, { service_worker: 'background/index.js' });
  assert.equal(chromium.minimum_chrome_version, '111');
  assert.equal(chromium.browser_specific_settings, undefined);
  assert.equal(chromium.web_accessible_resources, undefined);
  assert.deepEqual(chromium.permissions, ['declarativeNetRequest', 'storage', 'activeTab']);

  const firefox = generateManifest('firefox', '1.0.0');
  assert.equal(firefox.manifest_version, 3);
  assert.deepEqual(firefox.background, { scripts: ['background/index.js'] });
  assert.equal(firefox.browser_specific_settings?.gecko.strict_min_version, '128.0');
  assert.deepEqual(firefox.browser_specific_settings?.gecko.data_collection_permissions.required, [
    'none',
  ]);
  assert.equal(firefox.minimum_chrome_version, undefined);

  const safari = generateManifest('safari', '1.0.0');
  assert.equal(safari.manifest_version, 3);
  assert.deepEqual(safari.background, { service_worker: 'background/index.js' });
  assert.equal(safari.web_accessible_resources?.length, 1);
  assert.deepEqual(safari.web_accessible_resources?.[0].matches, ['*://*.youtube.com/*']);

  const universal = generateManifest('universal', '1.0.0');
  assert.equal(universal.manifest_version, 3);
  assert.deepEqual(universal.background, {
    service_worker: 'background/index.js',
    scripts: ['background/index.js'],
  });
  assert.equal(universal.browser_specific_settings?.gecko.strict_min_version, '128.0');
  assert.equal(universal.web_accessible_resources?.length, 1);
  assert.equal(universal.minimum_chrome_version, undefined);

  // Verify MAIN-world YouTube content script is declared at document_start
  const ytMain = chromium.content_scripts.find((cs) => cs.world === 'MAIN');
  assert.ok(ytMain);
  assert.equal(ytMain.run_at, 'document_start');
  assert.deepEqual(ytMain.matches, ['*://*.youtube.com/*']);
});

test('parseFilterList converts network rules, exceptions, cosmetic selectors, and rejects unsafe patterns', () => {
  const sample = `
    [Adblock Plus 2.0]
    ! Comment line
    ||ads.example.com^$third-party,script
    @@||trusted.example.com^$document
    /adserver\\/[0-9]+\\.js/$script
    /(?<=bad)lookbehind/$script
    ##.generic-ad-box
    ~safe.example.org##.only-other-sites
    news.example.com##.top-banner > .ad-unit
    news.example.com#@#.generic-ad-box
    example.com##+js(set, foo, bar)
    example.com##body { background: url(https://evil.test) }
    !@yt-player-key customAdKey
    !@yt-anti-adblock ytd-enforcement-message-view-model
  `;

  const parsed = parseFilterList(sample);

  assert.equal(parsed.network.length, 3);
  const blockRule = parsed.network[0].rule;
  assert.equal(blockRule.action.type, 'block');
  assert.equal(blockRule.condition.urlFilter, '||ads.example.com^');
  assert.equal(blockRule.condition.domainType, 'thirdParty');
  assert.deepEqual(blockRule.condition.resourceTypes, ['script']);

  const docAllow = parsed.network[1].rule;
  assert.equal(docAllow.action.type, 'allowAllRequests');
  assert.equal(docAllow.priority, 400);

  const regexRule = parsed.network[2].rule;
  assert.equal(regexRule.condition.regexFilter, 'adserver\\/[0-9]+\\.js');

  // Lookbehind regex rejected for RE2/Oniguruma safety
  assert.equal(isCrossBrowserSafeRegex('(?<=bad)lookbehind'), false);

  // Cosmetic extraction & safety
  assert.ok(parsed.cosmetic.generic.includes('.generic-ad-box'));
  assert.ok(parsed.cosmetic.excludedGeneric['safe.example.org']?.includes('.only-other-sites'));
  assert.ok(parsed.cosmetic.domains['news.example.com']?.includes('.top-banner > .ad-unit'));
  assert.ok(parsed.cosmetic.exceptions['news.example.com']?.includes('.generic-ad-box'));

  // Scriptlets and CSS breakout attempts must be excluded
  assert.equal(isSafeCssSelector('body { background: url(https://evil.test) }'), false);
  assert.equal(isSafeCssSelector('</style><script>alert(1)</script>'), false);
  assert.equal(isSafeCssSelector('.parent > .child:has(ytd-ad-slot-renderer)'), true);

  // Declarative YouTube directives parsed cleanly
  assert.deepEqual(parsed.youtubeDirectives.playerAdKeys, ['customAdKey']);
  assert.deepEqual(parsed.youtubeDirectives.antiAdblockSelectors, [
    'ytd-enforcement-message-view-model',
  ]);
});

test('buildCappedDnrRules and convertFilterSources prioritize rules and enforce caps gracefully', () => {
  const manyLines: string[] = [];
  for (let i = 0; i < 40; i++) {
    manyLines.push(`/generic-path-${i}/banner.png`);
  }
  manyLines.push('||high-priority-ad.example^$third-party');
  manyLines.push('@@||must-keep-exception.example^$document');

  const parsed = parseFilterList(manyLines.join('\n'));
  const { rules, truncated } = buildCappedDnrRules(parsed.network, 1, 5, 2);

  assert.equal(rules.length, 5);
  assert.equal(truncated, 37);
  // Highest-scored exception and domain-anchored rules must be retained first
  assert.equal(rules[0].condition.urlFilter, '||must-keep-exception.example^');
  assert.equal(rules[1].condition.urlFilter, '||high-priority-ad.example^');

  const converted = convertFilterSources({
    sources: {
      ads: manyLines.join('\n'),
      trackers: '||tracker1.example^\n||tracker2.example^',
      annoyances: '###cookie-wall',
      youtube: '!@yt-player-key adPlacements\n||youtube.com/pagead/*$domain=youtube.com',
    },
    maxTotalStaticRules: 120,
  });

  assert.ok(converted.metadata.totalStaticNetworkRules <= 120);
  assert.equal(converted.dnrRulesets.ads.length, 42);
  assert.equal(converted.dnrRulesets.trackers.length, 2);
  assert.equal(converted.dnrRulesets.youtube.length, 1);
  assert.ok(converted.youtubeConfig.playerAdKeys.includes('adPlacements'));
});

test('stripYouTubeAds removes player ads, feed ad cards, and enforcement prompts while preserving legitimate video data', () => {
  const payload: Record<string, unknown> = {
    videoDetails: { videoId: 'abc123', title: 'Legitimate Video' },
    adPlacements: [{ adPlacementRenderer: { config: {} } }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
    playabilityStatus: {
      status: 'ERROR',
      errorScreen: {
        bkaEnforcementMessageViewModel: {
          title: 'Ad blockers are not allowed on YouTube',
        },
      },
    },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            items: [
              { richItemRenderer: { content: { videoRenderer: { videoId: 'keep-me' } } } },
              { richItemRenderer: { content: { adSlotRenderer: { id: 'drop-me' } } } },
              { promotedSparklesWebRenderer: { id: 'drop-promoted' } },
            ],
          },
        ],
      },
    },
  };

  const config = validateYouTubeConfig({}).config;
  const result = stripYouTubeAds(payload, config, {
    stripPlayerAds: true,
    handleAntiAdblock: true,
  });

  assert.ok(result.strippedCount >= 5);
  assert.deepEqual(payload.adPlacements, []);
  assert.deepEqual(payload.playerAds, []);
  assert.deepEqual(payload.adSlots, []);
  assert.equal((payload.videoDetails as { videoId: string }).videoId, 'abc123');
  assert.equal((payload.playabilityStatus as { status: string }).status, 'OK');
  assert.equal((payload.playabilityStatus as Record<string, unknown>).errorScreen, undefined);

  const items = (
    (payload.contents as Record<string, unknown>).twoColumnBrowseResultsRenderer as {
      tabs: Array<{ items: unknown[] }>;
    }
  ).tabs[0].items;
  assert.equal(items.length, 1);

  // Legitimate region/private errors must NOT be altered
  const regionLocked = {
    playabilityStatus: {
      status: 'UNPLAYABLE',
      errorScreen: {
        playerErrorMessageRenderer: {
          reason: { simpleText: 'Video unavailable in your country' },
        },
      },
    },
  };
  stripYouTubeAds(regionLocked, config, { stripPlayerAds: true, handleAntiAdblock: true });
  assert.equal(regionLocked.playabilityStatus.status, 'UNPLAYABLE');
  assert.ok(regionLocked.playabilityStatus.errorScreen);
});

test('validateYouTubeConfig sanitizes invalid inputs and preserves valid data-only entries', () => {
  const res = validateYouTubeConfig({
    playerAdKeys: ['adPlacements', 'invalid key with spaces', 'playerAds'],
    cosmeticSelectors: ['ytd-ad-slot-renderer', '</style><script>x()</script>'],
    interceptUrlPatterns: ['/youtubei/v1/player', 'javascript:alert(1)'],
  });

  assert.equal(res.valid, false);
  assert.deepEqual(res.config.playerAdKeys, ['adPlacements', 'playerAds']);
  assert.deepEqual(res.config.cosmeticSelectors, ['ytd-ad-slot-renderer']);
  assert.deepEqual(res.config.interceptUrlPatterns, ['/youtubei/v1/player']);
});
