import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { FakeModelContext, type FakeTool } from '../../../testing/fake-model-context';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import { CLOCK } from '../../core/state/clock';
import { installRegistryTap } from '../../core/webmcp/registry-tap';
import { WEBMCP_RUNTIME, type WebMcpMode } from '../../core/webmcp/webmcp-runtime';
import { COPY_FEEDBACK_MS, WebMcpInspector, prettyJson, tokenizeJson } from './webmcp-inspector';

const INPUT_SCHEMA = {
  type: 'object',
  properties: { severity: { type: 'string', enum: ['error', 'all'] } },
  additionalProperties: false,
};
const OUTPUT_SCHEMA = { anyOf: [{ type: 'object', properties: { isClear: { type: 'boolean' } } }] };

function tool(name: string, extra: Partial<FakeTool> = {}): FakeTool {
  return {
    name,
    description: `Tool ${name}`,
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
    execute: () => ({ ok: true }),
    ...extra,
  };
}

const APP_TOOL_NAMES = ['inspect_venue_state', 'check_layout_rules', 'switch_studio_view'];

describe('tokenizeJson', () => {
  it('tints keys and strings apart and keeps every character', () => {
    const text = prettyJson({ name: 'x', count: 2, ok: true, none: null, list: ['a'] });
    const tokens = tokenizeJson(text);
    expect(tokens.map((token) => token.text).join('')).toBe(text);
    expect(tokens.filter((token) => token.kind === 'key').map((token) => token.text)).toEqual([
      '"name"',
      '"count"',
      '"ok"',
      '"none"',
      '"list"',
    ]);
    expect(tokens.filter((token) => token.kind === 'string').map((token) => token.text)).toEqual([
      '"x"',
      '"a"',
    ]);
    expect(tokens.filter((token) => token.kind === 'literal').map((token) => token.text)).toEqual([
      '2',
      'true',
      'null',
    ]);
  });

  it('keeps escaped quotes and colons inside one string token', () => {
    const text = prettyJson({ note: 'say "hi": now' });
    const strings = tokenizeJson(text).filter((token) => token.kind === 'string');
    expect(strings.map((token) => token.text)).toEqual([JSON.stringify('say "hi": now')]);
  });
});

describe('WebMcpInspector', () => {
  let fixture: ComponentFixture<WebMcpInspector>;
  let host: HTMLElement;
  let context: FakeModelContext;
  let clock: FakeClock;
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  async function create(mode: WebMcpMode = 'polyfill'): Promise<void> {
    context = new FakeModelContext();
    TestBed.configureTestingModule({
      providers: [
        provideVgTestingCore(),
        {
          provide: WEBMCP_RUNTIME,
          useValue: { mode, context, tap: installRegistryTap(context, () => TEST_NOW) },
        },
      ],
    });
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(WebMcpInspector);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  }

  async function settle(): Promise<void> {
    // The clipboard call resolves in a microtask, which `whenStable` does not wait for.
    await Promise.resolve();
    TestBed.tick();
    await fixture.whenStable();
  }

  function stubClipboard(writeText: (text: string) => Promise<void>): void {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const names = (): string[] =>
    Array.from(host.querySelectorAll('.tool-name')).map((element) => text(element));

  afterEach(() => {
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('shows the runtime badge and a live tool count in the header', async () => {
    await create('native');
    expect(text(host.querySelector('.runtime'))).toBe('Native Chrome WebMCP');
    expect(host.querySelector('.dot.is-native')).not.toBeNull();
    expect(text(host.querySelector('.count'))).toBe('0 tools');

    await context.registerTool(tool('inspect_venue_state'));
    await settle();
    expect(text(host.querySelector('.count'))).toBe('1 tool');
  });

  it.each([
    ['polyfill', 'Polyfill runtime', '.is-polyfill'],
    ['unavailable', 'Unavailable', '.is-unavailable'],
  ] as const)('names the %s runtime', async (mode, label, dot) => {
    await create(mode);
    expect(text(host.querySelector('.runtime'))).toBe(label);
    expect(host.querySelector(`.dot${dot}`)).not.toBeNull();
  });

  it('says why the list is empty when no tool is registered', async () => {
    await create('unavailable');
    expect(text(host.querySelector('.empty'))).toBe(
      'No WebMCP tools are registered. The runtime is unavailable in insecure contexts; open the app on localhost or HTTPS.',
    );
    expect(host.querySelector('.group')).toBeNull();
  });

  it('lists the three app tools under one APP group with their tag chips', async () => {
    await create();
    for (const name of APP_TOOL_NAMES) await context.registerTool(tool(name));
    await settle();

    expect(host.querySelectorAll('.group')).toHaveLength(1);
    expect(text(host.querySelector('.scope-pill'))).toBe('APP');
    expect(names()).toEqual(['check_layout_rules', 'inspect_venue_state', 'switch_studio_view']);

    const rows = Array.from(host.querySelectorAll('.tool'));
    const chips = (row: Element): string[] =>
      Array.from(row.querySelectorAll('.chip')).map((chip) => text(chip));
    expect(chips(rows[0])).toEqual(['readOnly', 'zodGuarded']);
    expect(chips(rows[2])).toEqual(['zodGuarded']);
  });

  it('groups tools by lifecycle scope with a pill for each', async () => {
    await create();
    for (const name of [
      'enroll_attendee',
      'edit_focused_table',
      'seat_attendee',
      'inspect_venue_state',
    ]) {
      await context.registerTool(tool(name));
    }
    await settle();

    const pills = Array.from(host.querySelectorAll<HTMLElement>('.scope-pill'));
    expect(pills.map((pill) => text(pill))).toEqual(['APP', 'ROUTE', 'EPHEMERAL', 'SIGNAL FORM']);
    expect(pills.map((pill) => pill.dataset['scope'])).toEqual([
      'APP',
      'ROUTE',
      'EPHEMERAL',
      'SIGNAL_FORM',
    ]);
  });

  it('shows a newly registered ephemeral tool live and removes it when it is aborted', async () => {
    await create();
    for (const name of APP_TOOL_NAMES) await context.registerTool(tool(name));
    await settle();
    expect(names()).toHaveLength(3);

    const controller = new AbortController();
    await context.registerTool(tool('edit_focused_table'), { signal: controller.signal });
    await settle();
    expect(names()).toContain('edit_focused_table');
    expect(text(host.querySelector('.count'))).toBe('4 tools');
    expect(text(host.querySelector('.scope-pill[data-scope="EPHEMERAL"]'))).toBe('EPHEMERAL');

    controller.abort();
    await settle();
    expect(names()).not.toContain('edit_focused_table');
    expect(host.querySelector('.scope-pill[data-scope="EPHEMERAL"]')).toBeNull();
    expect(text(host.querySelector('.count'))).toBe('3 tools');
  });

  describe('expanding a tool', () => {
    async function openFirst(): Promise<void> {
      await create();
      await context.registerTool(tool('check_layout_rules'));
      await settle();
      host.querySelector<HTMLButtonElement>('.tool-toggle')?.click();
      await settle();
    }

    it('shows the pretty-printed input and output schemas with tinted keys and strings', async () => {
      await openFirst();
      const toggle = host.querySelector('.tool-toggle');
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');

      const blocks = Array.from(host.querySelectorAll('.schema'));
      expect(blocks.map((block) => text(block.querySelector('.vg-eyebrow')))).toEqual([
        'Input schema',
        'Output schema',
      ]);
      expect(blocks[0].querySelector('.json')?.textContent).toBe(prettyJson(INPUT_SCHEMA));
      expect(blocks[1].querySelector('.json')?.textContent).toBe(prettyJson(OUTPUT_SCHEMA));
      expect(Array.from(blocks[0].querySelectorAll('.tok-key')).map((key) => text(key))).toContain(
        '"severity"',
      );
      expect(
        Array.from(blocks[0].querySelectorAll('.tok-string')).map((value) => text(value)),
      ).toContain('"error"');
    });

    it('collapses again on a second press', async () => {
      await openFirst();
      host.querySelector<HTMLButtonElement>('.tool-toggle')?.click();
      await settle();
      expect(host.querySelector('.schema')).toBeNull();
      expect(host.querySelector('.tool-toggle')?.getAttribute('aria-expanded')).toBe('false');
    });

    it('omits the output block when the tool publishes no output schema', async () => {
      await create();
      const { outputSchema: _omitted, ...withoutOutput } = tool('check_layout_rules');
      await context.registerTool(withoutOutput);
      await settle();
      host.querySelector<HTMLButtonElement>('.tool-toggle')?.click();
      await settle();
      expect(host.querySelectorAll('.schema')).toHaveLength(1);
    });

    it('copies the exact schema text through the clipboard', async () => {
      const writeText = vi.fn(async (_text: string) => undefined);
      stubClipboard(writeText);
      await openFirst();

      const buttons = host.querySelectorAll<HTMLButtonElement>('.copy');
      buttons[0].click();
      await settle();
      expect(writeText).toHaveBeenLastCalledWith(prettyJson(INPUT_SCHEMA));
      expect(text(host.querySelectorAll('.copy')[0])).toBe('Copied');
      expect(text(host.querySelectorAll('.copy')[1])).toBe('Copy');

      buttons[1].click();
      await settle();
      expect(writeText).toHaveBeenLastCalledWith(prettyJson(OUTPUT_SCHEMA));
      expect(text(host.querySelectorAll('.copy')[0])).toBe('Copy');
      expect(text(host.querySelectorAll('.copy')[1])).toBe('Copied');
    });

    it('goes back to "Copy" after the feedback window', async () => {
      stubClipboard(async () => undefined);
      await openFirst();
      host.querySelector<HTMLButtonElement>('.copy')?.click();
      await settle();
      expect(text(host.querySelector('.copy'))).toBe('Copied');

      clock.advance(COPY_FEEDBACK_MS);
      await settle();
      expect(text(host.querySelector('.copy'))).toBe('Copy');
    });

    it('says so when the clipboard is missing or refuses', async () => {
      Reflect.deleteProperty(navigator, 'clipboard');
      await openFirst();
      host.querySelector<HTMLButtonElement>('.copy')?.click();
      await settle();
      expect(text(host.querySelector('.copy'))).toBe('Not available');
      expect(text(host.querySelector('.visually-hidden'))).toBe(
        'Copy is not available in this browser',
      );

      stubClipboard(async () => {
        throw new DOMException('denied', 'NotAllowedError');
      });
      host.querySelector<HTMLButtonElement>('.copy')?.click();
      await settle();
      expect(text(host.querySelector('.copy'))).toBe('Not available');
    });
  });
});
