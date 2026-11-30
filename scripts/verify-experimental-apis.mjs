#!/usr/bin/env node
// Phase 0 experimental API gate (checks P0-01 .. P0-20).
//
// Reads files under node_modules and package.json with `fs`. The only package it imports is `zod`.
// It is read-only by default, so running it as part of the gate never dirties the working tree.
// With `--record <path>` it also writes a JSON record of the results.
// Exit code: 1 when any REQUIRED check fails, otherwise 0.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NM = join(ROOT, 'node_modules');

function readText(relativePath) {
  const full = join(NM, relativePath);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function packageVersion(name) {
  return readJson(join(NM, name, 'package.json'))?.version ?? null;
}

/** First line of a match, trimmed and shortened, used as evidence. */
function evidenceOf(match) {
  const line = match[0].split('\n')[0].trim().replace(/\s+/g, ' ');
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

/** Returns `{ ok, evidence }` for the first match of `regex` in `text`. */
function matchFirst(text, regex, missing) {
  const match = regex.exec(text);
  return match ? { ok: true, evidence: evidenceOf(match) } : { ok: false, evidence: missing };
}

/** Extracts a brace-delimited block that starts at the first match of `startRegex`. */
function extractBlock(text, startRegex) {
  const match = startRegex.exec(text);
  if (!match) {
    return '';
  }
  const open = text.indexOf('{', match.index);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        return text.slice(match.index, i + 1);
      }
    }
  }
  return text.slice(match.index);
}

// Source files, read once.
const CORE_DTS = readText('@angular/core/types/core.d.ts');
const CORE_MJS = readText('@angular/core/fesm2022/core.mjs');
const WEBMCP_TYPES = readText('@angular/core/third_party/webmcp-types/dist/index.d.ts');
const ROUTER_DTS = readText('@angular/router/types/router.d.ts');
const FORMS_SIGNALS_DTS = readText('@angular/forms/types/signals.d.ts');
const FORMS_STRUCTURE_DTS = readText('@angular/forms/types/_structure-chunk.d.ts');
const FORMS_SIGNALS_MJS = readText('@angular/forms/fesm2022/signals.mjs');
const MCPB_DTS = readText('@mcp-b/webmcp-polyfill/dist/index.d.ts');
const W3C_JS = readText('@w3c/webmcp-polyfill/dist/index.js');
const MATERIAL_INDEX = readText('@angular/material/_index.scss');
const MATERIAL_COLLECTION = readJson(join(NM, '@angular/material/schematics/collection.json'));
const PACKAGE_JSON = readJson(join(ROOT, 'package.json')) ?? {};

/** @type {Array<{id:string, level:'REQUIRED'|'ADAPT'|'INFO', title:string, fallback:string, run:() => Promise<object>|object}>} */
const CHECKS = [];
const adapters = {
  outputSchemaTyped: false,
  tapMode: 'intercept',
  polyfillAsyncApi: false,
  executeToolTarget: 'unknown',
};

function check(id, level, title, fallback, run) {
  CHECKS.push({ id, level, title, fallback, run });
}

check('P0-01', 'REQUIRED', 'Installed @angular/core is 22.3.x', 'stop', () => {
  const version = packageVersion('@angular/core');
  return { ok: /^22\.3\./.test(version ?? ''), evidence: `@angular/core@${version}` };
});

check('P0-02', 'REQUIRED', 'core.d.ts declares provideExperimentalWebMcpTools', 'F-API', () =>
  matchFirst(
    CORE_DTS,
    /declare function provideExperimentalWebMcpTools<const \w+ extends object>\(\s*tools: \w*ToolDescriptor<\w+>\[\]\s*\): EnvironmentProviders/,
    'provideExperimentalWebMcpTools signature not found',
  ),
);

check(
  'P0-03',
  'REQUIRED',
  'core.d.ts declares declareExperimentalWebMcpTool(tool, injector?): Promise<void>',
  'F5',
  () =>
    matchFirst(
      CORE_DTS,
      /declare function declareExperimentalWebMcpTool<const \w+ extends object>\(\s*tool: \w*ToolDescriptor<\w+>,\s*injector\?: Injector\s*\): Promise<void>/,
      'declareExperimentalWebMcpTool signature not found',
    ),
);

check(
  'P0-04',
  'ADAPT',
  'WebMcpToolDescriptor and WebMcpClient type aliases are exported',
  'F-TYPES',
  () => {
    const descriptor = /\bToolDescriptor as WebMcpToolDescriptor\b/.exec(CORE_DTS);
    const client = /\bClient as WebMcpClient\b/.exec(CORE_DTS);
    return {
      ok: Boolean(descriptor && client),
      evidence: descriptor && client ? `${descriptor[0]}; ${client[0]}` : 'alias exports not found',
    };
  },
);

check(
  'P0-05',
  'ADAPT',
  'Bundled ModelContextTool has no typed outputSchema (expected absent, D3 adapter)',
  'F1',
  () => {
    const block = extractBlock(WEBMCP_TYPES, /interface ModelContextTool\s*\{/);
    const typed = /\boutputSchema\b/.test(block);
    adapters.outputSchemaTyped = typed;
    return {
      ok: block.length > 0 && !typed,
      evidence:
        block.length === 0
          ? 'interface ModelContextTool not found'
          : typed
            ? 'outputSchema IS typed: use F1 (assign it directly)'
            : 'outputSchema absent from ModelContextTool: outputSchemaTyped=false (D3 Object.assign adapter)',
    };
  },
);

check('P0-06', 'REQUIRED', 'ToolAnnotations has readOnlyHint and consequentialHint', 'stop', () => {
  const block = extractBlock(WEBMCP_TYPES, /interface ToolAnnotations\s*\{/);
  const readOnly = /readOnlyHint\??: boolean/.exec(block);
  const consequential = /consequentialHint\??: boolean/.exec(block);
  return {
    ok: Boolean(readOnly && consequential),
    evidence:
      readOnly && consequential
        ? `${readOnly[0]}; ${consequential[0]}`
        : 'annotation hints not found',
  };
});

check('P0-07', 'ADAPT', 'ToolExecuteCallbackOptions has signal: AbortSignal', 'F2', () => {
  const block = extractBlock(WEBMCP_TYPES, /interface ToolExecuteCallbackOptions\s*\{/);
  return matchFirst(block, /signal: AbortSignal;/, 'signal: AbortSignal not found');
});

check(
  'P0-08',
  'ADAPT',
  'core.mjs resolves document.modelContext ?? navigator.modelContext at call time',
  'F6',
  () =>
    matchFirst(
      CORE_MJS,
      /document\.modelContext\s*\?\?\s*globalThis\.navigator\.modelContext/,
      'context lookup not found',
    ),
);

check(
  'P0-09',
  'ADAPT',
  'core.mjs wraps execute with AbortSignal.any and spreads ...tool',
  'F2 / F1',
  () => {
    const block = extractBlock(CORE_MJS, /async function declareExperimentalWebMcpTool\(/);
    const any = /AbortSignal\.any\(/.exec(block);
    const spread = /\.\.\.tool\b/.exec(block);
    const clientSpread = /\.\.\.client\b/.exec(block);
    return {
      ok: Boolean(any && spread && clientSpread),
      evidence:
        any && spread && clientSpread
          ? `${any[0]} ... ${spread[0]}, ${clientSpread[0]}`
          : 'AbortSignal.any / ...tool / ...client not all found in declareExperimentalWebMcpTool',
    };
  },
);

check(
  'P0-10',
  'REQUIRED',
  'router.d.ts declares withAutoCleanupInjectors(): AutoCleanupInjectorsFeature',
  'F3',
  () =>
    matchFirst(
      ROUTER_DTS,
      /declare function withAutoCleanupInjectors\(\): AutoCleanupInjectorsFeature/,
      'withAutoCleanupInjectors not found',
    ),
);

check(
  'P0-11',
  'REQUIRED',
  '@angular/forms/signals exports provideExperimentalWebMcpForms(): EnvironmentProviders',
  'F4',
  () => {
    const declaration =
      /declare function provideExperimentalWebMcpForms\(\): EnvironmentProviders/.exec(
        FORMS_SIGNALS_DTS,
      );
    const exported = /^export \{[^}]*\bprovideExperimentalWebMcpForms\b/m.test(FORMS_SIGNALS_DTS);
    return {
      ok: Boolean(declaration && exported),
      evidence:
        declaration && exported ? `${declaration[0]} (exported)` : 'declaration or export missing',
    };
  },
);

check(
  'P0-12',
  'ADAPT',
  'form option experimentalWebMcpTool { name, description, annotations? }',
  'F4',
  () => {
    const block = extractBlock(FORMS_STRUCTURE_DTS, /experimentalWebMcpTool\?:\s*\{/);
    const ok =
      /\bname: string;/.test(block) &&
      /\bdescription: string;/.test(block) &&
      /\bannotations\?:/.test(block);
    return {
      ok,
      evidence: ok
        ? 'experimentalWebMcpTool?: { name: string; description: string; annotations?: {...} }'
        : 'option shape not found',
    };
  },
);

check(
  'P0-13',
  'ADAPT',
  'submit(form, options?) overload and FormSubmitOptions.action returns Promise<TreeValidationResult>',
  'F-SUBMIT',
  () => {
    const overload =
      /declare function submit<TModel>\(form: FieldTree<TModel>, options\?: [^)]*\): Promise<boolean>/.exec(
        FORMS_STRUCTURE_DTS,
      );
    const block = extractBlock(FORMS_STRUCTURE_DTS, /interface FormSubmitOptions<[^>]*>\s*\{/);
    const action = /action:\s*\([\s\S]*?\)\s*=>\s*Promise<TreeValidationResult>/.exec(block);
    return {
      ok: Boolean(overload && action),
      evidence:
        overload && action
          ? `${evidenceOf(overload)}; action => Promise<TreeValidationResult>`
          : 'submit overload or action type not found',
    };
  },
);

check('P0-14', 'ADAPT', 'Signal Forms field directive selector is [formField]', 'F10', () =>
  matchFirst(
    FORMS_SIGNALS_MJS,
    /selector:\s*["']\[formField\]["']/,
    'selector [formField] not found',
  ),
);

check('P0-15', 'REQUIRED', '@mcp-b/webmcp-polyfill exports installWebMCP(): void', 'F6', () => {
  const result = matchFirst(
    MCPB_DTS,
    /export declare function installWebMCP\(\): void/,
    'installWebMCP not exported',
  );
  const deprecated = /@deprecated/.test(MCPB_DTS);
  return {
    ok: result.ok,
    evidence: `${result.evidence}${result.ok && deprecated ? ' (deprecated wrapper)' : ''}`,
  };
});

check(
  'P0-16',
  'INFO',
  'W3C core gates on isSecureContext and drops outputSchema',
  'D4, D16',
  () => {
    const secure = /!globalThis\.isSecureContext/.test(W3C_JS);
    const definition = /function readToolDefinition[\s\S]*?\n\}/.exec(W3C_JS)?.[0] ?? '';
    const drops = definition.length > 0 && !/outputSchema/.test(definition);
    const frozen = /Object\.(freeze|seal|preventExtensions)\(/.test(W3C_JS);
    adapters.tapMode = frozen ? 'toolchange' : 'intercept';
    adapters.polyfillAsyncApi =
      /async registerTool\(/.test(W3C_JS) &&
      /async getTools\(/.test(W3C_JS) &&
      /async executeTool\(/.test(W3C_JS);
    adapters.executeToolTarget = /readExecutionTarget\(tool\)/.test(W3C_JS)
      ? 'registered-tool'
      : 'name';
    return {
      ok: secure && drops,
      evidence:
        `isSecureContext gate=${secure}; outputSchema dropped=${drops}; context frozen=${frozen} (tapMode=${adapters.tapMode}); ` +
        `async registerTool/getTools/executeTool=${adapters.polyfillAsyncApi}; executeTool target=${adapters.executeToolTarget}`,
    };
  },
);

check(
  'P0-17',
  'REQUIRED',
  'zod major is 4 with toJSONSchema, strictObject and ZodObject.strict',
  'F8',
  async () => {
    const version = packageVersion('zod');
    let evidence = `zod@${version}`;
    let runtimeOk = false;
    try {
      const z = await import('zod');
      const types = [typeof z.toJSONSchema, typeof z.strictObject, typeof z.object({}).strict];
      runtimeOk = types.every((type) => type === 'function');
      evidence += `; toJSONSchema/strictObject/.strict = ${types.join('/')}`;
    } catch (error) {
      evidence += `; import failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    return { ok: /^4\./.test(version ?? '') && runtimeOk, evidence };
  },
);

check(
  'P0-18',
  'REQUIRED',
  '@angular/material/_index.scss forwards theme and theme-overrides',
  'F9',
  () => {
    const forwarded = new Set();
    for (const statement of MATERIAL_INDEX.matchAll(/@forward\s+[^;]*?\bshow\b([^;]*);/g)) {
      for (const name of statement[1].split(/[\s,]+/)) {
        if (name) {
          forwarded.add(name);
        }
      }
    }
    const ok = forwarded.has('theme') && forwarded.has('theme-overrides');
    return {
      ok,
      evidence: ok
        ? '@forward ... show theme, theme-overrides'
        : 'theme / theme-overrides not forwarded',
    };
  },
);

check(
  'P0-19',
  'ADAPT',
  '@angular/material theme-color schematic exposes the colour options',
  'hand-write palettes',
  () => {
    const schematics = MATERIAL_COLLECTION?.schematics ?? {};
    const entry = Object.entries(schematics).find(
      ([name, value]) => name === 'theme-color' || (value.aliases ?? []).includes('theme-color'),
    );
    const schemaPath = entry ? join(NM, '@angular/material/schematics', entry[1].schema) : '';
    const schema = schemaPath ? readJson(schemaPath) : null;
    const properties = Object.keys(schema?.properties ?? {});
    const expected = [
      'primaryColor',
      'secondaryColor',
      'tertiaryColor',
      'neutralColor',
      'errorColor',
      'isScss',
    ];
    const missing = expected.filter((name) => !properties.includes(name));
    return {
      ok: Boolean(entry) && missing.length === 0,
      evidence: entry
        ? `schematic "${entry[0]}" (alias theme-color); options: ${properties.join(', ')}${missing.length ? `; missing: ${missing.join(', ')}` : ''}`
        : 'theme-color schematic not found',
    };
  },
);

check(
  'P0-20',
  'REQUIRED',
  'No Playwright, Cypress, WebdriverIO or Puppeteer in package.json',
  'remove',
  () => {
    const all = {
      ...PACKAGE_JSON.dependencies,
      ...PACKAGE_JSON.devDependencies,
      ...PACKAGE_JSON.optionalDependencies,
      ...PACKAGE_JSON.peerDependencies,
    };
    const forbidden = Object.keys(all).filter((name) =>
      /playwright|cypress|webdriverio|^wdio|puppeteer/i.test(name),
    );
    return {
      ok: forbidden.length === 0,
      evidence: forbidden.length === 0 ? 'none found' : `forbidden: ${forbidden.join(', ')}`,
    };
  },
);

function parseArgs(argv) {
  const index = argv.indexOf('--record');
  if (index === -1) {
    return { record: null };
  }
  const target = argv[index + 1];
  if (!target || target.startsWith('--')) {
    console.error('verify-experimental-apis: --record needs a file path');
    process.exit(2);
  }
  return { record: resolve(process.cwd(), target) };
}

function pad(text, width) {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

async function main() {
  const { record } = parseArgs(process.argv.slice(2));
  const results = [];

  for (const item of CHECKS) {
    let outcome;
    try {
      outcome = await item.run();
    } catch (error) {
      outcome = {
        ok: false,
        evidence: `check threw: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    let status;
    if (outcome.ok) {
      status = 'PASS';
    } else if (item.level === 'REQUIRED') {
      status = 'FAIL';
    } else if (item.level === 'ADAPT') {
      status = 'ADAPT';
    } else {
      status = 'INFO';
    }
    results.push({
      id: item.id,
      level: item.level,
      title: item.title,
      status,
      evidence: outcome.evidence,
      fallback: item.fallback,
    });
  }

  console.log('Phase 0 experimental API verification');
  console.log('-------------------------------------');
  for (const result of results) {
    console.log(
      `${pad(result.id, 7)} ${pad(result.level, 9)} ${pad(result.status, 6)} ${result.title}`,
    );
    console.log(
      `${' '.repeat(25)}${result.evidence}${result.status === 'PASS' ? '' : `  [fallback: ${result.fallback}]`}`,
    );
  }

  const failures = results.filter((result) => result.status === 'FAIL');
  const adapts = results.filter((result) => result.status === 'ADAPT');
  console.log('-------------------------------------');
  console.log(`adapters: ${JSON.stringify(adapters)}`);
  console.log(
    `PASS ${results.filter((r) => r.status === 'PASS').length} | ADAPT ${adapts.length} | FAIL ${failures.length} | INFO ${results.filter((r) => r.status === 'INFO').length}`,
  );

  if (record) {
    const versions = {
      node: process.version,
      angularCore: packageVersion('@angular/core'),
      angularForms: packageVersion('@angular/forms'),
      angularRouter: packageVersion('@angular/router'),
      angularMaterial: packageVersion('@angular/material'),
      angularCdk: packageVersion('@angular/cdk'),
      zod: packageVersion('zod'),
      mcpbWebmcpPolyfill: packageVersion('@mcp-b/webmcp-polyfill'),
      w3cWebmcpPolyfill: packageVersion('@w3c/webmcp-polyfill'),
      webmcpTypes: packageVersion('webmcp-types'),
    };
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(
      record,
      `${JSON.stringify({ checkedAt: new Date().toISOString(), versions, checks: results, adapters }, null, 2)}\n`,
    );
    console.log(`record written: ${record}`);
  }

  if (failures.length > 0) {
    console.error(`REQUIRED checks failed: ${failures.map((failure) => failure.id).join(', ')}`);
    process.exit(1);
  }
}

await main();
