/**
 * Cross-browser extension build pipeline using esbuild.
 * Usage:
 *   tsx scripts/build.ts chromium
 *   tsx scripts/build.ts firefox
 *   tsx scripts/build.ts safari
 *   tsx scripts/build.ts all
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { generateManifest, type BuildTarget } from './generate-manifest.js';
import { zipDirectory } from './zip-dir.js';

const ROOT = process.cwd();
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};

const TARGET_OUT_DIRS: Record<BuildTarget, string> = {
  chromium: path.join(ROOT, 'dist', 'chromium'),
  firefox: path.join(ROOT, 'dist', 'firefox'),
  safari: path.join(ROOT, 'dist', 'safari-src'),
  universal: path.join(ROOT, 'dist', 'universal'),
};

interface EntrySpec {
  in: string;
  out: string;
  noPolyfill?: boolean;
}

const ENTRIES: EntrySpec[] = [
  { in: 'src/background/index.ts', out: 'background/index.js' },
  { in: 'src/content/cosmetic-filter.ts', out: 'content/cosmetic-filter.js' },
  { in: 'src/youtube/youtube-isolated.ts', out: 'youtube/youtube-isolated.js' },
  // MAIN world script runs inside youtube.com page context: must have zero extension APIs
  { in: 'src/youtube/youtube-main.ts', out: 'youtube/youtube-main.js', noPolyfill: true },
  { in: 'src/popup/popup.ts', out: 'popup/popup.js' },
  { in: 'src/options/options.ts', out: 'options/options.js' },
];

const STATIC_FILES: Array<{ from: string; to: string }> = [
  { from: 'src/popup/popup.html', to: 'popup/popup.html' },
  { from: 'src/popup/popup.css', to: 'popup/popup.css' },
  { from: 'src/options/options.html', to: 'options/options.html' },
  { from: 'src/options/options.css', to: 'options/options.css' },
];

function copyDir(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Required directory missing: ${srcDir}`);
  }
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function assertMainWorldPurity(bundlePath: string): void {
  const code = fs.readFileSync(bundlePath, 'utf8');
  if (code.includes('webextension-polyfill') || /\bchrome\.runtime\b|\bbrowser\.runtime\b/.test(code)) {
    throw new Error(
      `MAIN-world bundle ${bundlePath} must not reference webextension-polyfill or extension runtime APIs.`,
    );
  }
}

async function buildTarget(target: BuildTarget): Promise<void> {
  const outDir = TARGET_OUT_DIRS[target];
  const iconsDir = path.join(ROOT, 'assets', 'icons');
  const rulesDir = path.join(ROOT, 'rules');

  if (!fs.existsSync(iconsDir) || fs.readdirSync(iconsDir).length === 0) {
    throw new Error('Icons missing in assets/icons. Run `npm run generate:icons` first.');
  }
  if (!fs.existsSync(path.join(rulesDir, 'dnr-ads.json'))) {
    throw new Error('Generated rules missing in rules/. Run `npm run convert-filters` first.');
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const startTime = Date.now();

  // Bundle each entry point as a self-contained IIFE so content scripts,
  // MAIN-world scripts, service workers, and Firefox event pages all load cleanly
  // with zero cross-chunk ESM import issues or CSP friction.
  await Promise.all(
    ENTRIES.map(async (entry) => {
      const outfile = path.join(outDir, entry.out);
      fs.mkdirSync(path.dirname(outfile), { recursive: true });

      await esbuild.build({
        entryPoints: [path.join(ROOT, entry.in)],
        outfile,
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: ['chrome111', 'firefox128', 'safari16.4'],
        minify: process.env.NODE_ENV === 'production',
        sourcemap: process.env.NODE_ENV === 'production' ? false : 'inline',
        legalComments: 'none',
        define: {
          'process.env.BUILD_TARGET': JSON.stringify(target),
        },
      });

      if (entry.noPolyfill) {
        assertMainWorldPurity(outfile);
      }
    }),
  );

  // Copy UI HTML/CSS
  for (const file of STATIC_FILES) {
    const dst = path.join(outDir, file.to);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file.from), dst);
  }

  // Copy icons and compiled declarative rulesets
  copyDir(iconsDir, path.join(outDir, 'icons'));
  copyDir(rulesDir, path.join(outDir, 'rules'));

  // Emit target-specific manifest.json
  const manifest = generateManifest(target, PKG.version);
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );

  // Also emit a clean POSIX-slash, root-level ZIP for the universal build
  if (target === 'universal') {
    const zipPath = path.join(ROOT, 'dist', 'clearshield-universal.zip');
    zipDirectory(outDir, zipPath);
    console.log(`[build:${target}] Packaged -> ${path.relative(ROOT, zipPath)}`);
  }

  const elapsed = Date.now() - startTime;
  console.log(`[build:${target}] Built -> ${path.relative(ROOT, outDir)} (${elapsed}ms)`);
}

async function main(): Promise<void> {
  const arg = (process.argv[2] ?? 'all').toLowerCase();
  const targets: BuildTarget[] =
    arg === 'all'
      ? ['chromium', 'firefox', 'safari', 'universal']
      : arg === 'chromium' || arg === 'firefox' || arg === 'safari' || arg === 'universal'
        ? [arg]
        : (() => {
            throw new Error(
              `Unknown build target "${arg}". Use chromium, firefox, safari, universal, or all.`,
            );
          })();

  for (const target of targets) {
    await buildTarget(target);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
