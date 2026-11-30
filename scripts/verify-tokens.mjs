#!/usr/bin/env node
// Design token gate.
//
// 1. Both theme blocks in src/styles/_tokens.scss define exactly the same token names.
// 2. WCAG contrast: text pairs >= 4.5:1, graphic pairs >= 3:1, in both themes.
//    Tokens with an alpha channel are composited over the same theme's --vg-surface first.
// 3. No raw hex color in src/app/**/*.scss (only _tokens.scss may hold hex values).
// 4. --vg-agent* tokens are referenced only inside the allow-listed folders (the teal rule).
//
// Read-only. Exit code 1, with a readable table, when any check fails.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS_FILE = join(ROOT, 'src', 'styles', '_tokens.scss');
const APP_DIR = join(ROOT, 'src', 'app');
const STYLES_DIR = join(ROOT, 'src', 'styles');

const TEXT_MIN = 4.5;
const GRAPHIC_MIN = 3;

/** [foreground, background] token names, without the `--vg-` prefix. */
const TEXT_PAIRS = [
  ['ink', 'surface'],
  ['ink', 'canvas-bg'],
  ['ink-muted', 'surface'],
  ['ink-muted', 'surface-muted'],
  ['ink-muted', 'canvas-bg'],
  ['cobalt', 'surface'],
  ['emerald', 'surface'],
  ['emerald', 'emerald-soft'],
  ['vermilion', 'surface'],
  ['vermilion', 'vermilion-soft'],
  ['brass-ink', 'surface'],
  ['brass-ink', 'brass-soft'],
  ['agent-ink', 'surface'],
  ['agent-ink', 'canvas-bg'],
  ['on-cobalt', 'cobalt'],
];

const GRAPHIC_PAIRS = [
  ['agent', 'canvas-bg'],
  ['brass', 'canvas-bg'],
];

/** Folders (relative to src/app) that may reference the agent teal tokens. */
const TEAL_ALLOWED_FOLDERS = [
  'shell/agent-toast/',
  'features/studio/floor-canvas/',
  'shell/webmcp-inspector/',
  'shell/studio-hud/',
  'features/studio/table-inspector/',
  'features/attendees/attendee-form/',
  'shell/approval-bar/',
  'features/studio/activity-timeline/',
  'shell/getting-started/',
];

const failures = [];

function fail(check, detail) {
  failures.push({ check, detail });
}

// ---------------------------------------------------------------------------------------------
// Parsing

/** Returns the body of the first rule whose selector (text before `{`) matches `selectorTest`. */
function ruleBody(source, selectorTest) {
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    if (selectorTest(match[1].replace(/\s+/g, ' ').trim())) {
      return match[2];
    }
  }
  return null;
}

function parseTokens(body) {
  const tokens = new Map();
  for (const match of body.matchAll(/--vg-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

/** Parses `#rgb`, `#rrggbb` and `rgba(r, g, b, a)` into `{ r, g, b, a }` (0..255, a 0..1). */
function parseColor(value) {
  const text = value.trim().toLowerCase();
  let match = /^#([0-9a-f]{3})$/.exec(text);
  if (match) {
    const [r, g, b] = [...match[1]].map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  match = /^#([0-9a-f]{6})$/.exec(text);
  if (match) {
    const n = parseInt(match[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(text);
  if (match) {
    return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] };
  }
  return null;
}

function composite(top, bottom) {
  const a = top.a;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

function luminance({ r, g, b }) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(foreground, background) {
  const l1 = luminance(foreground);
  const l2 = luminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// ---------------------------------------------------------------------------------------------
// Check 1 + 2: token parity and contrast

const source = readFileSync(TOKENS_FILE, 'utf8').replace(/\/\/[^\n]*/g, '');
const lightBody = ruleBody(
  source,
  (selector) => selector.includes(":root[data-theme='light']") && !selector.includes('dark'),
);
const darkBody = ruleBody(source, (selector) => selector === ":root[data-theme='dark']");

const themes = {};
if (lightBody === null)
  fail('parity', 'light theme block (:root, :root[data-theme=light]) not found');
if (darkBody === null) fail('parity', 'dark theme block (:root[data-theme=dark]) not found');
if (lightBody !== null && darkBody !== null) {
  themes.light = parseTokens(lightBody);
  themes.dark = parseTokens(darkBody);

  for (const [theme, other] of [
    ['light', 'dark'],
    ['dark', 'light'],
  ]) {
    for (const name of themes[theme].keys()) {
      if (!themes[other].has(name)) {
        fail('parity', `--vg-${name} is defined in ${theme} but missing in ${other}`);
      }
    }
  }
}

const rows = [];

function resolveColor(theme, name) {
  const raw = themes[theme].get(name);
  const color = raw === undefined ? null : parseColor(raw);
  if (color === null) {
    fail('contrast', `${theme}: --vg-${name} is missing or not a hex/rgba color (${raw})`);
  }
  return color;
}

function checkPairs(pairs, minimum, kind) {
  for (const theme of Object.keys(themes)) {
    const surface = resolveColor(theme, 'surface');
    if (surface === null) continue;
    for (const [fgName, bgName] of pairs) {
      const fgRaw = resolveColor(theme, fgName);
      const bgRaw = resolveColor(theme, bgName);
      if (fgRaw === null || bgRaw === null) continue;
      // Alpha tokens are composited over the surface, and the foreground over the final background.
      const background = composite(bgRaw, surface);
      const foreground = composite(fgRaw, background);
      const ratio = contrast(foreground, background);
      const ok = ratio >= minimum;
      rows.push({ kind, theme, pair: `${fgName} / ${bgName}`, ratio, minimum, ok });
      if (!ok) {
        fail(
          'contrast',
          `${theme}: ${fgName} on ${bgName} is ${ratio.toFixed(2)}:1, needs ${minimum}:1 (${kind})`,
        );
      }
    }
  }
}

if (Object.keys(themes).length === 2) {
  checkPairs(TEXT_PAIRS, TEXT_MIN, 'text');
  checkPairs(GRAPHIC_PAIRS, GRAPHIC_MIN, 'graphic');
}

// ---------------------------------------------------------------------------------------------
// Check 3 + 4: source greps

function walk(directory, accept) {
  const found = [];
  let entries = [];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...walk(full, accept));
    } else if (accept(full)) {
      found.push(full);
    }
  }
  return found;
}

const posix = (path) => relative(ROOT, path).split(sep).join('/');

// Raw hex colors in component styles.
const HEX = /#[0-9a-fA-F]{3,8}\b/g;
for (const file of walk(APP_DIR, (path) => path.endsWith('.scss'))) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    const hits = line.match(HEX);
    if (hits) {
      fail(
        'raw hex',
        `${posix(file)}:${index + 1} uses ${hits.join(', ')}; use a var(--vg-*) token`,
      );
    }
  });
}

// Teal rule: --vg-agent* outside the allow-list.
const tealFiles = [
  ...walk(APP_DIR, (path) => /\.(ts|html|scss)$/.test(path) && !path.endsWith('.spec.ts')),
  ...walk(STYLES_DIR, (path) => path.endsWith('.scss') && path !== TOKENS_FILE),
];
for (const file of tealFiles) {
  const relativeToApp = relative(APP_DIR, file).split(sep).join('/');
  const inApp = !relativeToApp.startsWith('..');
  if (inApp && TEAL_ALLOWED_FOLDERS.some((folder) => relativeToApp.startsWith(folder))) {
    continue;
  }
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (/--vg-agent/.test(line)) {
      fail(
        'teal rule',
        `${posix(file)}:${index + 1} references --vg-agent* outside its allow-list`,
      );
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Report

const pad = (value, width) => String(value).padEnd(width);
console.log(`${pad('KIND', 8)}${pad('THEME', 7)}${pad('PAIR', 34)}${pad('RATIO', 9)}MIN`);
for (const row of rows) {
  console.log(
    `${pad(row.kind, 8)}${pad(row.theme, 7)}${pad(row.pair, 34)}${pad(row.ratio.toFixed(2), 9)}${
      row.minimum
    } ${row.ok ? 'ok' : 'FAIL'}`,
  );
}
console.log('-'.repeat(64));

if (failures.length > 0) {
  console.log(`FAIL ${failures.length} problem(s):`);
  console.log(`${pad('CHECK', 12)}DETAIL`);
  for (const failure of failures) {
    console.log(`${pad(failure.check, 12)}${failure.detail}`);
  }
  process.exit(1);
}

console.log(
  `PASS parity (${themes.light?.size ?? 0} tokens per theme) | ${rows.length} contrast pairs | no raw hex | teal rule`,
);
