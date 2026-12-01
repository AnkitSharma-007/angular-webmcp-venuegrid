import {
  ApplicationRef,
  EnvironmentInjector,
  createEnvironmentInjector,
  provideExperimentalWebMcpTools,
  type Type,
  type WebMcpToolDescriptor,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import type { FakeModelContext } from '../testing/fake-model-context';
import { MemoryStorage } from '../testing/memory-storage';
import { provideVgTestingCore } from '../testing/testing-providers';
import { App } from './app';
import { VG_TOOL_NAMES } from './core/domain/tool-registry';
import { AccessControlStore } from './core/state/access-control-store';
import { ActivityLog } from './core/state/activity-log';
import { ActivityPulseStore } from './core/state/activity-pulse-store';
import { AppStorage, InMemoryStorage, STORAGE_KEYS } from './core/state/app-storage';
import { AttendeeStore } from './core/state/attendee-store';
import { SystemClock, TimedIdFactory } from './core/state/clock';
import { FloorPlanStore } from './core/state/floor-plan-store';
import { LayoutAnalysis } from './core/state/layout-analysis';
import { StudioCommands } from './core/state/studio-commands';
import { ThemePreference } from './core/state/theme-preference';
import { APP_TOOLS } from './core/webmcp/app-tools';
import { defineVgTool, TOOL_BUDGETS } from './core/webmcp/define-tool';
import { TOOL_CATALOG } from './core/webmcp/tool-catalog';
import { OUTPUT_BUDGET } from './core/webmcp/tool-guard';
import {
  GuardRejectionSchema,
  TOOL_OUTPUT_SCHEMAS,
  formatZodIssues,
  toToolJsonSchema,
  toolInputSchema,
} from './core/webmcp/tool-schemas';
import { WebMcpBridge } from './core/webmcp/webmcp-bridge';
import {
  AttendeeForm,
  ENROLL_ATTENDEE_DESCRIPTION,
  ENROLL_TOOL_NAME,
} from './features/attendees/attendee-form/attendee-form';
import { AttendeesPage } from './features/attendees/attendees-page/attendees-page';
import { ATTENDEE_TOOLS } from './features/attendees/attendee-tools';
import { PairingRuleDialog } from './features/attendees/pairing-rule-dialog/pairing-rule-dialog';
import { ControlsPage } from './features/controls/controls-page/controls-page';
import { CanvasViewportState } from './features/studio/canvas-viewport-state';
import { ActivityTimeline } from './features/studio/activity-timeline/activity-timeline';
import { CanvasToolbar } from './features/studio/canvas-toolbar/canvas-toolbar';
import { FloorCanvas } from './features/studio/floor-canvas/floor-canvas';
import { RuleIssuesPanel } from './features/studio/rule-issues-panel/rule-issues-panel';
import { StudioPage } from './features/studio/studio-page/studio-page';
import { TableInspector } from './features/studio/table-inspector/table-inspector';
import { EDIT_FOCUSED_TABLE_SPEC, STUDIO_TOOLS } from './features/studio/studio-tools';
import { AgentToast } from './shell/agent-toast/agent-toast';
import { ApprovalBar } from './shell/approval-bar/approval-bar';
import { BrandMark } from './shell/brand-mark/brand-mark';
import { GettingStarted } from './shell/getting-started/getting-started';
import { OnboardingProgress } from './shell/getting-started/onboarding-progress';
import { ShortcutRegistry } from './shell/shortcut-sheet/shortcut-registry';
import { ShortcutSheet } from './shell/shortcut-sheet/shortcut-sheet';
import { ResetConfirm } from './shell/studio-hud/reset-confirm/reset-confirm';
import { StudioHud } from './shell/studio-hud/studio-hud';
import { UndoNotice } from './shell/undo-notice/undo-notice';
import { WebMcpInspector } from './shell/webmcp-inspector/webmcp-inspector';

/** The 12 frozen tool names (IMPLEMENTATION_PLAN.md §2), written out so a rename cannot go unnoticed. */
const FROZEN_TOOL_NAMES = [
  'inspect_venue_state',
  'check_layout_rules',
  'switch_studio_view',
  'reposition_table',
  'add_floor_table',
  'seat_attendee',
  'propose_auto_seating',
  'reset_venue_layout',
  'edit_focused_table',
  'query_attendees',
  'define_pairing_rule',
  'enroll_attendee',
] as const;

/** Every storage key the app may write (R3.3). */
const EXPECTED_STORAGE_KEYS = [
  'venuegrid.v1.floorPlan',
  'venuegrid.v1.attendees',
  'venuegrid.v1.policy',
  'venuegrid.v1.audit',
  'venuegrid.v1.theme',
  'venuegrid.v1.ui',
  'venuegrid.v1.onboarding',
  'venuegrid.v1.backup',
] as const;

/** Every component in the app. A new component must be added here, which puts it under the guards. */
const COMPONENTS: readonly Type<unknown>[] = [
  App,
  ActivityTimeline,
  AgentToast,
  ApprovalBar,
  AttendeeForm,
  AttendeesPage,
  BrandMark,
  CanvasToolbar,
  ControlsPage,
  FloorCanvas,
  GettingStarted,
  PairingRuleDialog,
  ResetConfirm,
  RuleIssuesPanel,
  ShortcutSheet,
  StudioHud,
  StudioPage,
  TableInspector,
  WebMcpInspector,
];

/** Every other exported class: services, stores and registries. */
const SERVICES: readonly Type<unknown>[] = [
  ActivityLog,
  ActivityPulseStore,
  AccessControlStore,
  AppStorage,
  AttendeeStore,
  CanvasViewportState,
  FloorPlanStore,
  InMemoryStorage,
  LayoutAnalysis,
  OnboardingProgress,
  ShortcutRegistry,
  StudioCommands,
  SystemClock,
  ThemePreference,
  TimedIdFactory,
  UndoNotice,
  WebMcpBridge,
];

interface ToolFacts {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface JsonProperty {
  description?: unknown;
}

const IMPERATIVE_TOOLS: readonly WebMcpToolDescriptor[] = [
  ...APP_TOOLS,
  ...STUDIO_TOOLS,
  ...ATTENDEE_TOOLS,
  defineVgTool(EDIT_FOCUSED_TABLE_SPEC),
];

/** The Signal Form tool is published by Angular from the form's config, so it is described by its constants. */
const FORM_TOOL: ToolFacts = {
  name: ENROLL_TOOL_NAME,
  description: ENROLL_ATTENDEE_DESCRIPTION,
  inputSchema: toToolJsonSchema(toolInputSchema('enroll_attendee'), 'input'),
};

const ALL_TOOLS: readonly ToolFacts[] = [
  ...IMPERATIVE_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema as Record<string, unknown>,
  })),
  FORM_TOOL,
];

describe('release guards', () => {
  describe('tool inventory and budgets', () => {
    it('has 11 imperative tools and one form tool', () => {
      expect(IMPERATIVE_TOOLS).toHaveLength(11);
      expect(ALL_TOOLS).toHaveLength(12);
    });

    it('uses only the 12 frozen names, each exactly once', () => {
      const names = ALL_TOOLS.map((tool) => tool.name);

      expect(new Set(names).size).toBe(names.length);
      for (const name of names) expect(FROZEN_TOOL_NAMES).toContain(name);
      expect([...names].sort()).toEqual([...FROZEN_TOOL_NAMES].sort());
    });

    it('keeps the registry, the catalog and the output schemas on the same 12 names', () => {
      expect([...VG_TOOL_NAMES]).toEqual([...FROZEN_TOOL_NAMES]);
      expect(TOOL_CATALOG.map((entry) => entry.name)).toEqual([...FROZEN_TOOL_NAMES]);
      expect(Object.keys(TOOL_OUTPUT_SCHEMAS).sort()).toEqual(
        FROZEN_TOOL_NAMES.filter((name) => name !== 'enroll_attendee').sort(),
      );
    });

    it('keeps every name within 30 characters and every description within 500', () => {
      for (const tool of ALL_TOOLS) {
        expect(tool.name.length, tool.name).toBeLessThanOrEqual(TOOL_BUDGETS.nameMax);
        expect(tool.name.length, tool.name).toBeLessThanOrEqual(30);
        expect(tool.description.length, tool.name).toBeGreaterThan(0);
        expect(tool.description.length, tool.name).toBeLessThanOrEqual(500);
      }
    });

    it('describes every parameter in 150 characters or fewer', () => {
      for (const tool of ALL_TOOLS) {
        const properties = (tool.inputSchema['properties'] ?? {}) as Record<string, JsonProperty>;
        for (const [parameter, definition] of Object.entries(properties)) {
          const where = `${tool.name}.${parameter}`;
          expect(typeof definition.description, where).toBe('string');
          const text = definition.description as string;
          expect(text.length, where).toBeGreaterThan(0);
          expect(text.length, where).toBeLessThanOrEqual(TOOL_BUDGETS.parameterDescriptionMax);
          expect(text.length, where).toBeLessThanOrEqual(150);
        }
      }
    });

    it('publishes a closed input schema with a required list for every tool', () => {
      for (const tool of ALL_TOOLS) {
        expect(tool.inputSchema['type'], tool.name).toBe('object');
        expect(tool.inputSchema['additionalProperties'], tool.name).toBe(false);
        expect(Array.isArray(tool.inputSchema['required']), tool.name).toBe(true);
      }
    });

    it('budgets tool output at 1,500 characters', () => {
      expect(OUTPUT_BUDGET).toBe(1_500);
    });
  });

  describe('malformed payloads', () => {
    let context: FakeModelContext;
    let acl: AccessControlStore;
    let scratch: EnvironmentInjector;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [
          ...provideVgTestingCore(),
          { provide: Router, useValue: { url: '/studio', navigate: vi.fn() } },
        ],
      });
      TestBed.inject(ApplicationRef);
      context = globalThis.__vgFakeModelContext as FakeModelContext;
      acl = TestBed.inject(AccessControlStore);
      // The strongest policy, so a rejection can only come from validation.
      acl.grant('full_supervised', null);
      scratch = createEnvironmentInjector(
        [provideExperimentalWebMcpTools([...IMPERATIVE_TOOLS])],
        TestBed.inject(EnvironmentInjector),
      );
    });

    afterEach(() => {
      scratch.destroy();
    });

    it('registers all 11 imperative tools in the scratch injector', () => {
      expect(context.names()).toEqual(
        FROZEN_TOOL_NAMES.filter((name) => name !== 'enroll_attendee').sort(),
      );
    });

    it('turns the catalog malformedExample of every imperative tool into a VALIDATION_ERROR', async () => {
      for (const entry of TOOL_CATALOG) {
        if (entry.name === 'enroll_attendee') continue;

        const result = GuardRejectionSchema.parse(
          await context.invoke(entry.name, entry.malformedExample),
        );

        expect(result.outcome, entry.name).toBe('VALIDATION_ERROR');
        expect(result.fieldErrors.length, entry.name).toBeGreaterThan(0);
        expect(result.fieldErrors.join(' '), entry.name).toContain('injected');
        expect(result.retryHint, entry.name).toContain(entry.name);
      }
      expect(acl.audit().filter((row) => row.outcome === 'VALIDATION_ERROR')).toHaveLength(11);
    });

    it('rejects the malformedExample of the form tool with the same strict schema', () => {
      const entry = TOOL_CATALOG.find((candidate) => candidate.name === 'enroll_attendee');
      expect(entry).toBeDefined();
      const schema = toolInputSchema('enroll_attendee');

      const parsed = schema.safeParse(entry?.malformedExample);

      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const formatted = formatZodIssues(
          parsed.error,
          entry?.malformedExample,
          schema,
          'enroll_attendee',
        );
        expect(formatted.fieldErrors.join(' ')).toContain('injected');
        expect(formatted.fieldErrors.join(' ')).toContain('firstName');
      }
    });

    it('rejects every example that is valid except for one unknown property', async () => {
      for (const entry of TOOL_CATALOG) {
        if (entry.name === 'enroll_attendee') continue;

        const result = GuardRejectionSchema.parse(
          await context.invoke(entry.name, { ...entry.example, injected: true }),
        );

        expect(result.outcome, entry.name).toBe('VALIDATION_ERROR');
      }
    });
  });

  describe('storage keys', () => {
    it('stores everything under the eight venuegrid.v1 keys', () => {
      expect(Object.values(STORAGE_KEYS).sort()).toEqual([...EXPECTED_STORAGE_KEYS].sort());
      for (const key of Object.values(STORAGE_KEYS)) expect(key).toMatch(/^venuegrid\.v1\.\w+$/);
    });

    it('writes only known keys when the app saves its state', () => {
      const storage = new MemoryStorage();
      TestBed.configureTestingModule({ providers: [...provideVgTestingCore({ storage })] });

      TestBed.inject(AccessControlStore).grant('attendees_unlocked', null);
      TestBed.inject(ThemePreference).set('dark');
      TestBed.inject(OnboardingProgress).dismiss();
      const floorPlan = TestBed.inject(FloorPlanStore);
      floorPlan.setUi({ showClearances: true });
      TestBed.inject(StudioCommands).restoreSeed('human');
      TestBed.inject(StudioCommands).moveTable('table_5', 15.25, 7.75, 'human');
      TestBed.tick();

      const written = Object.keys(storage.snapshot());
      expect(written.length).toBeGreaterThan(0);
      for (const key of written) expect(Object.values(STORAGE_KEYS)).toContain(key);
      expect(written).toEqual(expect.arrayContaining([STORAGE_KEYS.policy, STORAGE_KEYS.theme]));
    });
  });

  describe('naming conventions', () => {
    it('has no class whose name ends in Component or Service', () => {
      for (const type of [...COMPONENTS, ...SERVICES]) {
        expect(type.name, type.name).not.toMatch(/(Component|Service)$/);
      }
    });

    it('lists 19 components and no duplicates', () => {
      expect(COMPONENTS).toHaveLength(19);
      expect(new Set(COMPONENTS).size).toBe(COMPONENTS.length);
    });
  });

  describe('selectors', () => {
    interface ComponentDef {
      selectors: string[][];
    }
    const definitionOf = (type: Type<unknown>): ComponentDef | undefined =>
      (type as unknown as { ɵcmp?: ComponentDef }).ɵcmp;

    it('starts every component selector with vg-', () => {
      for (const type of COMPONENTS) {
        const definition = definitionOf(type);
        expect(definition, type.name).toBeDefined();
        const selectors = definition?.selectors ?? [];
        expect(selectors.length, type.name).toBeGreaterThan(0);
        for (const selector of selectors) {
          expect(selector[0], type.name).toMatch(/^vg-[a-z]+(-[a-z]+)*$/);
        }
      }
    });

    it('gives every component its own selector', () => {
      const names = COMPONENTS.map((type) => definitionOf(type)?.selectors[0]?.[0]);

      expect(new Set(names).size).toBe(COMPONENTS.length);
    });
  });

  describe('themes', () => {
    it('applies both themes to the document and stores the choice', () => {
      const storage = new MemoryStorage();
      TestBed.configureTestingModule({ providers: [...provideVgTestingCore({ storage })] });
      const theme = TestBed.inject(ThemePreference);

      theme.set('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      theme.set('light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.theme] ?? 'null')).toBe('light');
    });
  });
});
