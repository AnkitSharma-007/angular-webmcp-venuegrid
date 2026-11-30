import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { FakeClock } from '../../../testing/fake-clock';
import type { FakeModelContext, FakeToolClient } from '../../../testing/fake-model-context';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import type { Attendee } from '../domain/attendee';
import type { TableNode } from '../domain/venue';
import { AccessControlStore } from '../state/access-control-store';
import { AttendeeStore } from '../state/attendee-store';
import { CLOCK } from '../state/clock';
import { FloorPlanStore } from '../state/floor-plan-store';
import { LayoutAnalysis } from '../state/layout-analysis';
import { createSeedScenario } from '../state/seed-scenario';
import { APP_TOOLS, VIEW_SETTLE_TIMEOUT_MS, provideAppWebMcpTools } from './app-tools';
import { OUTPUT_BUDGET } from './tool-guard';
import { VG_INVOCATION_SOURCE } from './tool-catalog';
import { GuardRejectionSchema } from './tool-schemas';
import { WebMcpBridge } from './webmcp-bridge';
import { WEBMCP_RUNTIME, type ModelContextLike, type WebMcpRuntime } from './webmcp-runtime';

const MIN = 60_000;

/** R5.6, in rule order. The tool output omits the engine's `id` and `quickFix` fields. */
const SEED_ISSUES = [
  {
    code: 'INSUFFICIENT_WALKWAY',
    severity: 'error',
    entityIds: ['table_5', 'table_4'],
    message: 'Walkway too narrow: "table_5" is 0.65m from "table_4" (minimum clearance is 1.20m).',
    suggestedFix: 'Move unpinned "table_5" at least 0.55m farther away (e.g., x >= 15.20m).',
  },
  {
    code: 'OVER_CAPACITY',
    severity: 'error',
    entityIds: ['table_1'],
    message: 'Table "table_1" has 7 attendees seated, exceeding capacity of 6.',
    suggestedFix:
      'Relocate 1 unpinned attendee to an open table (open seats: table_2 [2], table_3 [3], table_4 [3], table_5 [4], table_6 [4]).',
  },
  {
    code: 'KEEP_APART_BROKEN',
    severity: 'error',
    entityIds: ['table_2', 'att_04', 'att_09'],
    message:
      'Keep-apart conflict at "table_2": Priya Nair (att_04) and Rohan Mehta (att_09) cannot share a table ("Competing founders").',
    suggestedFix:
      'Reassign one unpinned attendee to another table, e.g., seat_attendee att_09 -> table_5 (4 open seats).',
  },
  {
    code: 'SEAT_TOGETHER_BROKEN',
    severity: 'error',
    entityIds: ['table_3', 'table_4', 'att_14', 'att_15'],
    message:
      'Seat-together conflict: Elena Vance (att_14) at "table_3" and Marcus Chen (att_15) at "table_4" must share a table ("Co-authors").',
    suggestedFix:
      'Move unpinned att_15 to table_3 (3 open seats) or att_14 to table_4 (3 open seats).',
  },
] as const;

const SEED_SUMMARY =
  '4 issues (4 errors, 0 warnings). Apply each suggestedFix, then call check_layout_rules again.';

interface RouterStub {
  url: string;
  navigate: ReturnType<typeof vi.fn<(commands: readonly unknown[]) => Promise<boolean>>>;
}

interface SetupOptions {
  url?: string;
  /** Tool names the stub bridge reports as registered. */
  registered?: string[];
  runtime?: WebMcpRuntime;
}

function setup(options: SetupOptions = {}) {
  const router: RouterStub = {
    url: options.url ?? '/studio',
    navigate: vi.fn(async (_commands: readonly unknown[]) => true),
  };
  const registered = options.registered ?? [];
  const bridge = {
    waitForTools: vi.fn(async (_names: readonly string[], _options: { timeoutMs: number }) => true),
    tools: () => registered.map((name) => ({ name })),
  };
  TestBed.configureTestingModule({
    providers: [
      provideVgTestingCore(),
      { provide: Router, useValue: router },
      { provide: WebMcpBridge, useValue: bridge },
      ...(options.runtime ? [{ provide: WEBMCP_RUNTIME, useValue: options.runtime }] : []),
      provideAppWebMcpTools(),
    ],
  });
  // Creating the application runs the environment initializer that registers the tools.
  TestBed.inject(ApplicationRef);
  const context = globalThis.__vgFakeModelContext as FakeModelContext;
  return {
    router,
    bridge,
    context,
    acl: TestBed.inject(AccessControlStore),
    clock: TestBed.inject(CLOCK) as FakeClock,
    floorPlan: TestBed.inject(FloorPlanStore),
    roster: TestBed.inject(AttendeeStore),
    analysis: TestBed.inject(LayoutAnalysis),
    call: (name: string, args: unknown, client?: Partial<FakeToolClient>) =>
      context.invoke(name, args, client),
  };
}

const bytes = (value: unknown): number => JSON.stringify(value).length;

function extraTable(index: number): TableNode {
  return {
    id: `table_${index}`,
    label: `T${index} · Additional Guest Table ${index}`,
    shape: 'round',
    x: 3 + index,
    y: 9,
    widthMeters: 2,
    heightMeters: 2,
    capacity: 6,
    isVipZone: false,
    pinned: false,
  };
}

describe('app-wide tools: registration', () => {
  it('registers exactly the three app tools once the application exists', () => {
    const { context } = setup();

    expect(APP_TOOLS).toHaveLength(3);
    expect(context.names()).toEqual([
      'check_layout_rules',
      'inspect_venue_state',
      'switch_studio_view',
    ]);
  });

  it('publishes annotations from the catalog and an outputSchema with the guard envelope', () => {
    const { context } = setup();

    expect(context.tool('inspect_venue_state')?.annotations).toEqual({
      readOnlyHint: true,
      consequentialHint: false,
    });
    expect(context.tool('check_layout_rules')?.annotations).toEqual({
      readOnlyHint: true,
      consequentialHint: false,
    });
    expect(context.tool('switch_studio_view')?.annotations).toEqual({
      readOnlyHint: false,
      consequentialHint: false,
    });
    for (const name of context.names()) {
      const { outputSchema } = context.tool(name) ?? {};
      expect((outputSchema as { anyOf: unknown[] }).anyOf).toHaveLength(2);
    }
  });

  it('keeps every description and input schema within the documented budgets', () => {
    const { context } = setup();

    for (const name of context.names()) {
      const tool = context.tool(name);
      expect(tool?.description.length).toBeLessThanOrEqual(500);
      expect(name.length).toBeLessThanOrEqual(30);
      expect(tool?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });

  it('unregisters the tools when the application is destroyed', () => {
    const { context } = setup();

    TestBed.resetTestingModule();

    expect(context.names()).toEqual([]);
  });
});

describe('inspect_venue_state', () => {
  it('matches the seed scenario and stays within the output budget', async () => {
    const { call } = setup();
    const seed = createSeedScenario(TEST_NOW);

    const out = await call('inspect_venue_state', {});

    expect(out).toEqual({
      currentView: 'studio',
      policy: { tier: 'floor_and_attendees', isActive: true, remainingSeconds: 900 },
      venue: { widthMeters: 20, heightMeters: 14, minWalkwayMeters: 1.2 },
      tables: seed.tables.map((table) => ({
        id: table.id,
        label: table.label,
        x: table.x,
        y: table.y,
        widthMeters: table.widthMeters,
        heightMeters: table.heightMeters,
        capacity: table.capacity,
        occupied: seed.attendees.filter((attendee) => attendee.tableId === table.id).length,
        isVipZone: table.isVipZone,
        pinned: table.pinned,
      })),
      unassignedCount: 3,
      issueCount: 4,
    });
    const { tables } = out as {
      tables: Array<{ id: string; occupied: number; capacity: number; pinned: boolean }>;
    };
    expect(tables).toHaveLength(6);
    expect(tables[0]).toMatchObject({ id: 'table_1', occupied: 7, capacity: 6, pinned: true });
    expect(bytes(out)).toBeLessThanOrEqual(OUTPUT_BUDGET);
    expect(bytes(out)).toBeGreaterThan(1_000);
  });

  it.each([
    ['/studio', 'studio'],
    ['/attendees?filter=vip#top', 'attendees'],
    ['/controls/', 'controls'],
    ['/', 'unknown'],
    ['/somewhere-else', 'unknown'],
  ])('derives currentView from the router url %s', async (url, expected) => {
    const { call } = setup({ url });

    expect(await call('inspect_venue_state', {})).toMatchObject({ currentView: expected });
  });

  it('counts the remaining time down and rounds it up to whole seconds', async () => {
    const { call, clock } = setup();
    clock.advance(5 * MIN + 1_500);

    expect(await call('inspect_venue_state', {})).toMatchObject({
      policy: { tier: 'floor_and_attendees', isActive: true, remainingSeconds: 599 },
    });
  });

  it('keeps working after the grant is revoked and reports observe_only', async () => {
    const { call, acl } = setup();
    acl.revoke();

    const out = await call('inspect_venue_state', {});

    expect(GuardRejectionSchema.safeParse(out).success).toBe(false);
    expect(out).toMatchObject({
      policy: { tier: 'observe_only', isActive: false, remainingSeconds: 0 },
      issueCount: 4,
    });
  });

  it('keeps working at the exact moment the grant expires', async () => {
    const { call, clock } = setup();
    clock.advance(15 * MIN);

    expect(await call('inspect_venue_state', {})).toMatchObject({
      policy: { tier: 'observe_only', isActive: false, remainingSeconds: 0 },
    });
  });

  it('reports a grant without an expiry as null seconds', async () => {
    const { call, acl } = setup();
    acl.grant('full_supervised', null);

    expect(await call('inspect_venue_state', {})).toMatchObject({
      policy: { tier: 'full_supervised', isActive: true, remainingSeconds: null },
    });
  });

  it('leaves out tables from the end, and says how many, when the snapshot would exceed the budget', async () => {
    const { call, floorPlan } = setup();
    const seeded = floorPlan.tables();
    floorPlan.setTables([...seeded, ...[7, 8, 9, 10, 11, 12].map(extraTable)]);

    const out = (await call('inspect_venue_state', {})) as {
      tables: Array<{ id: string }>;
      omittedTableCount?: number;
    };

    expect(bytes(out)).toBeLessThanOrEqual(OUTPUT_BUDGET);
    expect(out.omittedTableCount).toBeGreaterThan(0);
    expect(out.tables.length + (out.omittedTableCount ?? 0)).toBe(12);
    expect(out.tables.map((table) => table.id)).toEqual(
      floorPlan
        .tables()
        .slice(0, out.tables.length)
        .map((table) => table.id),
    );
  });

  it('rejects any input, because the tool takes none', async () => {
    const { call } = setup();

    const out = await call('inspect_venue_state', { injected: true });

    expect(GuardRejectionSchema.parse(out)).toMatchObject({
      outcome: 'VALIDATION_ERROR',
      fieldErrors: ['injected: unknown property; allowed properties are .'],
    });
  });

  it('writes an audit line attributed to the external agent, or to the simulator when marked', async () => {
    const { call, acl } = setup();

    await call('inspect_venue_state', {});
    await call('inspect_venue_state', {}, { [VG_INVOCATION_SOURCE]: 'dev_simulator' });

    const [simulated, external] = acl.audit();
    expect(external).toMatchObject({
      toolName: 'inspect_venue_state',
      source: 'external_agent',
      outcome: 'SUCCESS',
    });
    expect(simulated).toMatchObject({
      toolName: 'inspect_venue_state',
      source: 'dev_simulator',
      outcome: 'SUCCESS',
    });
  });
});

describe('check_layout_rules', () => {
  it('returns the R5.6 projection for the seed, without id or quickFix', async () => {
    const { call } = setup();

    const out = await call('check_layout_rules', {});

    expect(out).toEqual({
      isClear: false,
      issueCount: 4,
      summary: SEED_SUMMARY,
      issues: SEED_ISSUES,
    });
    expect(bytes(out)).toBeLessThanOrEqual(OUTPUT_BUDGET);
    expect(JSON.stringify(out)).not.toContain('quickFix');
    expect(JSON.stringify(out)).not.toContain('"id"');
  });

  it('returns the same four issues for severity "all" and "error"', async () => {
    const { call } = setup();

    for (const severity of ['all', 'error']) {
      expect(await call('check_layout_rules', { severity })).toMatchObject({
        issueCount: 4,
        issues: SEED_ISSUES,
      });
    }
  });

  it('returns no issues for severity "warning", but never calls a layout with errors clear', async () => {
    const { call } = setup();

    expect(await call('check_layout_rules', { severity: 'warning' })).toEqual({
      isClear: false,
      issueCount: 0,
      summary: SEED_SUMMARY,
      issues: [],
    });
  });

  it('reports a clear layout', async () => {
    const { call, floorPlan, roster } = setup();
    floorPlan.setTables([]);
    roster.setAttendees([]);
    roster.setRules([]);

    expect(await call('check_layout_rules', {})).toEqual({
      isClear: true,
      issueCount: 0,
      summary: 'Layout clear: 0 issues.',
      issues: [],
    });
  });

  it('keeps working after the grant is revoked', async () => {
    const { call, acl } = setup();
    acl.revoke();

    expect(await call('check_layout_rules', {})).toMatchObject({ issueCount: 4 });
  });

  it('drops issues from the end to fit the budget and keeps the full count', async () => {
    const { call, floorPlan, analysis } = setup();
    // Twelve tables on top of each other: dozens of overlap errors.
    floorPlan.setTables(
      Array.from({ length: 12 }, (_, i) => ({ ...extraTable(i + 1), x: 10, y: 7 })),
    );
    const all = analysis.issues();
    expect(all.length).toBeGreaterThan(20);

    const out = (await call('check_layout_rules', {})) as {
      issueCount: number;
      summary: string;
      issues: Array<{ code: string; entityIds: string[] }>;
    };

    expect(bytes(out)).toBeLessThanOrEqual(OUTPUT_BUDGET);
    expect(out.issueCount).toBe(all.length);
    expect(out.issues.length).toBeGreaterThan(0);
    expect(out.issues.length).toBeLessThan(all.length);
    expect(
      out.summary.endsWith(
        ` Showing ${out.issues.length} of ${all.length}; call again with severity "error".`,
      ),
    ).toBe(true);
    expect(out.issues.map((issue) => issue.entityIds)).toEqual(
      all.slice(0, out.issues.length).map((issue) => issue.entityIds),
    );
  });

  it('drops warnings before errors when the budget is exceeded', async () => {
    const { call, floorPlan, roster, analysis } = setup();
    // Fix the walkway error, then make every guest at a non-VIP table a VIP: many warnings.
    const moved = floorPlan
      .tables()
      .map((table) => (table.id === 'table_5' ? { ...table, x: 15.2 } : table));
    floorPlan.setTables(moved);
    const vipTables = new Set(moved.filter((table) => table.isVipZone).map((table) => table.id));
    roster.setAttendees(
      roster
        .attendees()
        .map((a: Attendee) =>
          a.tableId !== null && !vipTables.has(a.tableId) ? { ...a, isVip: true } : a,
        ),
    );
    const all = analysis.issues();
    const errors = all.filter((issue) => issue.severity === 'error');
    const warnings = all.filter((issue) => issue.severity === 'warning');
    expect(errors.length).toBeGreaterThan(0);
    expect(warnings.length).toBeGreaterThan(5);

    const out = (await call('check_layout_rules', {})) as {
      issueCount: number;
      issues: Array<{ severity: string; entityIds: string[] }>;
    };

    expect(bytes(out)).toBeLessThanOrEqual(OUTPUT_BUDGET);
    expect(out.issueCount).toBe(all.length);
    const keptWarnings = out.issues.filter((issue) => issue.severity === 'warning');
    expect(out.issues.filter((issue) => issue.severity === 'error')).toHaveLength(errors.length);
    expect(keptWarnings.length).toBeGreaterThan(0);
    expect(keptWarnings.length).toBeLessThan(warnings.length);
    // The warnings that survive are the first ones, in the engine's order.
    expect(keptWarnings.map((issue) => issue.entityIds)).toEqual(
      warnings.slice(0, keptWarnings.length).map((issue) => issue.entityIds),
    );
  });

  it('rejects an unknown severity and an unknown property with guidance', async () => {
    const { call } = setup();

    expect(
      GuardRejectionSchema.parse(await call('check_layout_rules', { severity: 'critical' })),
    ).toMatchObject({
      outcome: 'VALIDATION_ERROR',
    });
    expect(
      GuardRejectionSchema.parse(await call('check_layout_rules', { injected: true })),
    ).toMatchObject({
      outcome: 'VALIDATION_ERROR',
      fieldErrors: ['injected: unknown property; allowed properties are severity.'],
    });
  });
});

describe('switch_studio_view', () => {
  it('navigates, waits for the view tools, and lists the tools the bridge reports', async () => {
    const { call, router, bridge } = setup({
      url: '/studio',
      registered: [
        'inspect_venue_state',
        'query_attendees',
        'define_pairing_rule',
        'enroll_attendee',
      ],
    });

    const out = await call('switch_studio_view', { view: 'attendees' });

    expect(router.navigate).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledWith(['/', 'attendees']);
    expect(bridge.waitForTools).toHaveBeenCalledWith(
      ['query_attendees', 'define_pairing_rule', 'enroll_attendee'],
      {
        timeoutMs: VIEW_SETTLE_TIMEOUT_MS,
      },
    );
    expect(VIEW_SETTLE_TIMEOUT_MS).toBe(1_500);
    expect(out).toEqual({
      activeView: 'attendees',
      availableRouteTools: ['query_attendees', 'define_pairing_rule', 'enroll_attendee'],
    });
  });

  it('waits for navigation to finish before it waits for the tools', async () => {
    const { call, router, bridge } = setup();
    let finishNavigation: (arrived: boolean) => void = () => undefined;
    router.navigate.mockImplementation(
      () => new Promise<boolean>((resolve) => (finishNavigation = resolve)),
    );

    const pending = call('switch_studio_view', { view: 'studio' });
    await Promise.resolve();
    expect(bridge.waitForTools).not.toHaveBeenCalled();

    finishNavigation(true);
    await pending;

    expect(bridge.waitForTools).toHaveBeenCalledTimes(1);
  });

  it('returns whatever is registered when the wait times out, and never throws', async () => {
    const { call, bridge } = setup({ registered: ['reposition_table', 'seat_attendee'] });
    bridge.waitForTools.mockResolvedValue(false);

    const out = await call('switch_studio_view', { view: 'studio' });

    expect(out).toEqual({
      activeView: 'studio',
      availableRouteTools: ['reposition_table', 'seat_attendee'],
    });
  });

  it('lists no route tools for the controls view', async () => {
    const { call, bridge } = setup({ registered: ['reposition_table'] });

    const out = await call('switch_studio_view', { view: 'controls' });

    expect(bridge.waitForTools).toHaveBeenCalledWith([], { timeoutMs: VIEW_SETTLE_TIMEOUT_MS });
    expect(out).toEqual({ activeView: 'controls', availableRouteTools: [] });
  });

  it('passes the settle promise to waitForToolsUntil when the browser has it', async () => {
    const waitForToolsUntil = vi.fn<(settled: Promise<unknown>) => void>();
    const context: ModelContextLike = {
      registerTool: () => undefined,
      getTools: () => [],
      addEventListener: () => undefined,
      waitForToolsUntil,
    };
    const { call } = setup({ runtime: { mode: 'native', context, tap: null } });

    await call('switch_studio_view', { view: 'studio' });

    expect(waitForToolsUntil).toHaveBeenCalledTimes(1);
    expect(waitForToolsUntil.mock.calls[0][0]).toBeInstanceOf(Promise);
  });

  it('reports where the user really is when the navigation is blocked', async () => {
    const { call, router, bridge } = setup({ url: '/controls' });
    router.navigate.mockResolvedValue(false);

    const out = await call('switch_studio_view', { view: 'attendees' });

    expect(bridge.waitForTools).not.toHaveBeenCalled();
    expect(out).toEqual({ activeView: 'controls', availableRouteTools: [] });
  });

  it('does not reject when the navigation fails', async () => {
    const { call, router } = setup({ url: '/studio' });
    router.navigate.mockRejectedValue(new Error('chunk failed to load'));

    expect(await call('switch_studio_view', { view: 'attendees' })).toEqual({
      activeView: 'studio',
      availableRouteTools: [],
    });
  });

  it('rejects an unknown view without navigating', async () => {
    const { call, router } = setup();

    const out = GuardRejectionSchema.parse(await call('switch_studio_view', { view: 'settings' }));

    expect(out.outcome).toBe('VALIDATION_ERROR');
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('keeps working after the grant is revoked', async () => {
    const { call, acl } = setup({ registered: ['reposition_table'] });
    acl.revoke();

    expect(await call('switch_studio_view', { view: 'studio' })).toEqual({
      activeView: 'studio',
      availableRouteTools: ['reposition_table'],
    });
  });
});
