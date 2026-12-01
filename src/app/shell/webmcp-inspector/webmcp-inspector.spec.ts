import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FakeClock } from '../../../testing/fake-clock';
import { FakeModelContext, type FakeTool } from '../../../testing/fake-model-context';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import type { AuditOutcome } from '../../core/domain/access-policy';
import { AccessControlStore } from '../../core/state/access-control-store';
import { CLOCK } from '../../core/state/clock';
import { provideAppWebMcpTools } from '../../core/webmcp/app-tools';
import { installRegistryTap } from '../../core/webmcp/registry-tap';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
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

  it('lists refused registrations, newest first, above the tool groups', async () => {
    await create();
    expect(host.querySelector('.error-group')).toBeNull();

    await context.registerTool(tool('seat_attendee'));
    await context.registerTool(tool('seat_attendee')).catch(() => undefined);
    TestBed.inject(WebMcpBridge).reportRegistrationError(
      'edit_focused_table',
      new DOMException('Registry closed', 'InvalidStateError'),
    );
    await settle();

    const rows = Array.from(host.querySelectorAll('.registration-error'));
    expect(rows.map((row) => text(row.querySelector('.error-tool')))).toEqual([
      'edit_focused_table',
      'seat_attendee',
    ]);
    expect(text(rows[0].querySelector('.error-kind'))).toBe('InvalidStateError');
    expect(text(rows[0].querySelector('.description'))).toBe('Registry closed');
    expect(names()).toEqual(['seat_attendee']);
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

describe('WebMcpInspector simulator and audit feed', () => {
  let fixture: ComponentFixture<WebMcpInspector>;
  let host: HTMLElement;
  let context: FakeModelContext;
  let acl: AccessControlStore;

  /** The real app tools (through ToolGuard) on a fake context, as `main.ts` wires them. */
  async function create(): Promise<void> {
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    TestBed.configureTestingModule({
      providers: [
        provideVgTestingCore(),
        provideRouter([]),
        {
          provide: WEBMCP_RUNTIME,
          useValue: {
            mode: 'polyfill',
            context,
            tap: installRegistryTap(context, () => TEST_NOW),
          },
        },
        provideAppWebMcpTools(),
      ],
    });
    // Creating the application runs the initializer that registers the three app tools.
    TestBed.inject(ApplicationRef);
    acl = TestBed.inject(AccessControlStore);
    fixture = TestBed.createComponent(WebMcpInspector);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  }

  async function settle(): Promise<void> {
    await Promise.resolve();
    TestBed.tick();
    await fixture.whenStable();
  }

  /** Lets an async handler (tool call, guard, audit write) finish, then renders. */
  async function flush(): Promise<void> {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    await settle();
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const query = <T extends HTMLElement>(selector: string): T => {
    const found = host.querySelector<T>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };
  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => text(candidate) === label,
    );
    if (!found) throw new Error(`No button labelled ${label}`);
    return found;
  };

  async function openTab(label: string): Promise<void> {
    button(label).click();
    await settle();
  }

  async function chooseTool(name: string): Promise<void> {
    const select = query<HTMLSelectElement>('#vg-sim-tool');
    select.value = name;
    select.dispatchEvent(new Event('change'));
    await settle();
  }

  function typePayload(value: string): void {
    const area = query<HTMLTextAreaElement>('#vg-sim-payload');
    area.value = value;
    area.dispatchEvent(new Event('input'));
  }

  describe('Simulator', () => {
    it('lists the active tools and pre-fills the catalog example', async () => {
      await create();
      await openTab('Simulator');
      const options = Array.from(host.querySelectorAll('#vg-sim-tool option')).map((option) =>
        text(option),
      );
      expect(options).toEqual(['check_layout_rules', 'inspect_venue_state', 'switch_studio_view']);
      expect(query<HTMLTextAreaElement>('#vg-sim-payload').value).toBe(
        prettyJson({ severity: 'error' }),
      );

      await chooseTool('switch_studio_view');
      expect(query<HTMLTextAreaElement>('#vg-sim-payload').value).toBe(
        prettyJson({ view: 'attendees' }),
      );
    });

    it('runs the malformed payload test through the guard and logs it as a dev_simulator call', async () => {
      await create();
      await openTab('Simulator');
      await chooseTool('check_layout_rules');

      button('Run Malformed Payload Test').click();
      await flush();

      expect(query<HTMLTextAreaElement>('#vg-sim-payload').value).toContain('"injected": true');
      const result = text(query('.result .json'));
      expect(result).toContain('"outcome": "VALIDATION_ERROR"');
      expect(acl.audit()[0]).toMatchObject({
        toolName: 'check_layout_rules',
        outcome: 'VALIDATION_ERROR',
        source: 'dev_simulator',
      });

      await openTab('Live Audit Feed');
      const top = query('.audit-row');
      expect(text(top.querySelector('.outcome'))).toBe('VALIDATION_ERROR');
      expect(text(top.querySelector('.audit-source'))).toBe('dev_simulator');
      expect(text(top.querySelector('.audit-tool'))).toBe('check_layout_rules');
    });

    it('executes a tool and shows the result with a latency badge', async () => {
      await create();
      await openTab('Simulator');
      await chooseTool('inspect_venue_state');

      button('Execute Tool').click();
      await flush();

      expect(text(query('.latency'))).toMatch(/^\d+\.\d ms$/);
      expect(text(query('.result .vg-eyebrow'))).toContain('inspect_venue_state');
      expect(text(query('.result .json'))).toContain('"issueCount": 4');
      expect(acl.audit()[0]).toMatchObject({ outcome: 'SUCCESS', source: 'dev_simulator' });
    });

    it('shows an inline error for invalid JSON and never invokes the tool', async () => {
      await create();
      const invoke = vi.spyOn(TestBed.inject(WebMcpBridge), 'invoke');
      await openTab('Simulator');

      typePayload('{ "severity": ');
      button('Execute Tool').click();
      await flush();
      expect(text(query('.field-error'))).toContain('That is not valid JSON');
      expect(query('#vg-sim-payload').getAttribute('aria-invalid')).toBe('true');

      typePayload('[1, 2]');
      button('Execute Tool').click();
      await flush();
      expect(text(query('.field-error'))).toContain('must be a JSON object');

      expect(invoke).not.toHaveBeenCalled();
      expect(acl.audit()).toHaveLength(0);
      expect(host.querySelector('.result')).toBeNull();

      typePayload('{}');
      await settle();
      expect(host.querySelector('.field-error')).toBeNull();
    });

    it('cancels a running call by aborting its signal', async () => {
      await create();
      let seen: AbortSignal | undefined;
      await context.registerTool({
        name: 'slow_probe',
        description: 'Waits until it is cancelled',
        execute: (_input, client) =>
          new Promise((resolve) => {
            seen = client.signal;
            client.signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }));
          }),
      });
      await settle();
      await openTab('Simulator');
      await chooseTool('slow_probe');

      expect(button('Cancel').disabled).toBe(true);
      button('Execute Tool').click();
      await flush();
      expect(seen?.aborted).toBe(false);
      expect(button('Cancel').disabled).toBe(false);
      expect(button('Execute Tool').disabled).toBe(true);
      expect(text(query('[role="status"]'))).toBe('Running…');

      button('Cancel').click();
      await flush();
      expect(seen?.aborted).toBe(true);
      expect(text(query('.result .json'))).toContain('"cancelled": true');
      expect(button('Execute Tool').disabled).toBe(false);
      expect(button('Cancel').disabled).toBe(true);
    });

    it('falls back to another tool when the selected one goes away', async () => {
      await create();
      const controller = new AbortController();
      await context.registerTool(
        { name: 'zz_temp', description: 'Temporary', execute: () => ({ ok: true }) },
        { signal: controller.signal },
      );
      await settle();
      await openTab('Simulator');
      await chooseTool('zz_temp');
      expect(query<HTMLTextAreaElement>('#vg-sim-payload').value).toBe('{}');

      controller.abort();
      await settle();
      expect(query<HTMLSelectElement>('#vg-sim-tool').value).toBe('check_layout_rules');
      expect(query<HTMLTextAreaElement>('#vg-sim-payload').value).toBe(
        prettyJson({ severity: 'error' }),
      );
    });

    it('explains the empty state when nothing is registered', async () => {
      TestBed.configureTestingModule({ providers: provideVgTestingCore() });
      fixture = TestBed.createComponent(WebMcpInspector);
      host = fixture.nativeElement as HTMLElement;
      await settle();
      await openTab('Simulator');
      expect(text(query('.empty'))).toContain('No WebMCP tools are registered.');
      expect(host.querySelector('#vg-sim-tool')).toBeNull();
    });
  });

  describe('Live Audit Feed', () => {
    it('says so when no tool has been called', async () => {
      await create();
      await openTab('Live Audit Feed');
      expect(text(query('.empty'))).toBe(
        'No tool calls yet. Try the Simulator in the WebMCP Inspector.',
      );
    });

    it('lists calls newest first with an outcome badge, source, tool and duration', async () => {
      await create();
      const outcomes: AuditOutcome[] = [
        'SUCCESS',
        'VALIDATION_ERROR',
        'POLICY_BLOCKED',
        'PENDING_APPROVAL',
        'DECLINED_BY_USER',
        'CANCELLED',
        'RUNTIME_ERROR',
      ];
      for (const [index, outcome] of outcomes.entries()) {
        acl.recordAudit({
          toolName: `tool_${index}`,
          source: index % 2 === 0 ? 'external_agent' : 'signal_form',
          outcome,
          summary: `Summary ${index}`,
          durationMs: index + 3,
        });
      }
      await openTab('Live Audit Feed');

      const rows = Array.from(host.querySelectorAll('.audit-row'));
      expect(rows).toHaveLength(7);
      expect(rows.map((row) => text(row.querySelector('.outcome')))).toEqual(
        [...outcomes].reverse(),
      );
      expect(text(rows[0].querySelector('.audit-tool'))).toBe('tool_6');
      expect(text(rows[0].querySelector('.audit-source'))).toBe('external_agent');
      expect(text(rows[0].querySelector('.audit-duration'))).toBe('9 ms');
      expect(text(rows[0].querySelector('.audit-summary'))).toBe('Summary 6');
      expect(rows[6].querySelector('.outcome')?.getAttribute('data-outcome')).toBe('SUCCESS');
    });

    it('adds a row live when a call happens', async () => {
      await create();
      await openTab('Live Audit Feed');
      expect(host.querySelectorAll('.audit-row')).toHaveLength(0);

      acl.recordAudit({
        toolName: 'inspect_venue_state',
        source: 'external_agent',
        outcome: 'SUCCESS',
        summary: 'Read the floor plan',
      });
      await settle();
      expect(host.querySelectorAll('.audit-row')).toHaveLength(1);
    });
  });

  describe('tabs', () => {
    it('moves between tabs with the arrow keys, Home and End', async () => {
      await create();
      const list = query('[role="tablist"]');
      const press = async (key: string): Promise<void> => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        await settle();
      };
      const selected = (): string => text(host.querySelector('[role="tab"][aria-selected="true"]'));

      expect(selected()).toBe('Active Tools');
      await press('ArrowRight');
      expect(selected()).toBe('Simulator');
      await press('End');
      expect(selected()).toBe('Live Audit Feed');
      await press('ArrowRight');
      expect(selected()).toBe('Active Tools');
      await press('ArrowLeft');
      expect(selected()).toBe('Live Audit Feed');
      await press('Home');
      expect(selected()).toBe('Active Tools');
      expect(
        host.querySelector('[role="tab"][aria-selected="false"]')?.getAttribute('tabindex'),
      ).toBe('-1');
    });
  });
});
