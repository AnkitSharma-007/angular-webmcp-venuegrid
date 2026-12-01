import {
  EnvironmentInjector,
  createEnvironmentInjector,
  provideExperimentalWebMcpTools,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { FakeModelContext } from '../../../testing/fake-model-context';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { AccessControlStore } from '../../core/state/access-control-store';
import { ActivityLog } from '../../core/state/activity-log';
import { ActivityPulseStore } from '../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../core/state/attendee-store';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { StudioCommands } from '../../core/state/studio-commands';
import { GuardRejectionSchema } from '../../core/webmcp/tool-schemas';
import { STUDIO_TOOLS } from './studio-tools';

const NEW_TABLE = {
  label: 'T7',
  shape: 'round',
  x: 17,
  y: 11,
  widthMeters: 2,
  heightMeters: 2,
  capacity: 6,
  isVipZone: false,
};

describe('studio route tools', () => {
  let context: FakeModelContext;
  let routeInjector: EnvironmentInjector;
  let routeLeft: boolean;
  let acl: AccessControlStore;
  let floorPlan: FloorPlanStore;
  let roster: AttendeeStore;
  let analysis: LayoutAnalysis;
  let commands: StudioCommands;
  let pulses: ActivityPulseStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    acl = TestBed.inject(AccessControlStore);
    floorPlan = TestBed.inject(FloorPlanStore);
    roster = TestBed.inject(AttendeeStore);
    analysis = TestBed.inject(LayoutAnalysis);
    commands = TestBed.inject(StudioCommands);
    pulses = TestBed.inject(ActivityPulseStore);
    routeLeft = false;
    routeInjector = createEnvironmentInjector(
      [provideExperimentalWebMcpTools(STUDIO_TOOLS)],
      TestBed.inject(EnvironmentInjector),
    );
  });

  afterEach(() => {
    leaveRoute();
  });

  /** Leaving the route destroys its injector, once. */
  const leaveRoute = (): void => {
    if (routeLeft) return;
    routeLeft = true;
    routeInjector.destroy();
  };

  const call = (name: string, args: unknown) => context.invoke(name, args);
  const table = (id: string) => floorPlan.tableById().get(id);
  const seatOf = (id: string) => roster.byId().get(id)?.tableId;

  describe('registration', () => {
    it('registers its route tools when the route injector is created', () => {
      expect(context.names()).toEqual(['add_floor_table', 'reposition_table', 'seat_attendee']);
    });

    it('unregisters every tool when the route injector is destroyed', () => {
      leaveRoute();

      expect(context.names()).toEqual([]);
    });

    it('publishes annotations and guard-aware output schemas from the catalog', () => {
      expect(context.tool('reposition_table')?.annotations).toEqual({
        readOnlyHint: false,
        consequentialHint: false,
      });
      for (const name of context.names()) {
        const tool = context.tool(name);
        expect((tool?.outputSchema as { anyOf: unknown[] }).anyOf).toHaveLength(2);
        expect(tool?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      }
    });
  });

  describe('reposition_table', () => {
    it('lists the valid ids for an unknown table', async () => {
      const out = (await call('reposition_table', { tableId: 'table_99', x: 5, y: 5 })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'Unknown table id "table_99". Valid ids: table_1, table_2, table_3, table_4, table_5, table_6.',
      );
    });

    it('refuses a pinned table and names the unpinned ones', async () => {
      const out = await call('reposition_table', { tableId: 'table_1', x: 7, y: 5 });

      expect(out).toEqual({
        success: false,
        message:
          'Table "table_1" is pinned by the organizer. Move a neighboring unpinned table instead (unpinned: table_2, table_3, table_4, table_5, table_6).',
        table: null,
        remainingIssues: 4,
      });
      expect(table('table_1')).toMatchObject({ x: 7, y: 4.4 });
    });

    it('refuses an out-of-bounds center with the legal range', async () => {
      const out = (await call('reposition_table', { tableId: 'table_3', x: 19.5, y: 7.8 })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe('Legal centers for "table_3": x 1.50..18.50, y 0.80..13.20.');
      expect(table('table_3')?.x).toBe(6.5);
      expect(floorPlan.undoStack()).toHaveLength(0);
    });

    it('moves an unpinned table, rounds to centimeters and reports the remaining issues', async () => {
      const out = await call('reposition_table', { tableId: 'table_5', x: 15.2, y: 7.8 });

      expect(out).toEqual({
        success: true,
        message: 'Moved T5 to 15.20m, 7.80m.',
        table: { id: 'table_5', x: 15.2, y: 7.8 },
        remainingIssues: 3,
      });
      expect(table('table_5')).toMatchObject({ x: 15.2, y: 7.8 });
      expect(floorPlan.undoStack().at(-1)).toMatchObject({
        actor: 'agent',
        label: 'Moved T5 to 15.20m, 7.80m',
      });

      await call('reposition_table', { tableId: 'table_5', x: 15.2049, y: 7.8 });
      expect(table('table_5')?.x).toBe(15.2);
    });

    it('names the new issues a move causes', async () => {
      const out = (await call('reposition_table', { tableId: 'table_5', x: 12.5, y: 7.8 })) as {
        success: boolean;
        message: string;
        remainingIssues: number;
      };

      expect(out.success).toBe(true);
      expect(out.message).toMatch(/^Moved T5 to 12\.50m, 7\.80m\. New issues: /);
      expect(out.message).toContain('"table_5"');
      expect(out.remainingIssues).toBe(analysis.issueCount());
    });

    it('treats a move to the same place as a success that changes nothing', async () => {
      const out = (await call('reposition_table', { tableId: 'table_5', x: 14.65, y: 7.8 })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(true);
      expect(out.message).toBe('T5 is already at 14.65m, 7.80m. No change was made.');
      expect(floorPlan.undoStack()).toHaveLength(0);
      expect(pulses.pulses()).toEqual([]);
    });

    it('halos the table and shows a toast', async () => {
      await call('reposition_table', { tableId: 'table_5', x: 15.2, y: 7.8 });

      expect(pulses.pulses()).toHaveLength(1);
      expect(pulses.pulses()[0]).toMatchObject({
        toolName: 'reposition_table',
        tableIds: ['table_5'],
      });
      expect(pulses.latestToast()?.summary).toBe('Agent · reposition_table → T5 (15.20m, 7.80m)');
    });

    it('rejects a text coordinate and an extra property with guidance', async () => {
      const text = GuardRejectionSchema.parse(
        await call('reposition_table', { tableId: 'table_5', x: 'twelve', y: 7.8 }),
      );
      const extra = GuardRejectionSchema.parse(
        await call('reposition_table', { tableId: 'table_5', x: 12, y: 7.8, injected: true }),
      );

      expect(text).toMatchObject({
        outcome: 'VALIDATION_ERROR',
        fieldErrors: ['x: expected number, received string.'],
      });
      expect(extra.outcome).toBe('VALIDATION_ERROR');
      expect(table('table_5')?.x).toBe(14.65);
    });
  });

  describe('add_floor_table', () => {
    it('creates table_7 and reports a clean placement', async () => {
      const out = await call('add_floor_table', NEW_TABLE);

      expect(out).toEqual({
        success: true,
        createdTableId: 'table_7',
        message: 'Added T7 (table_7) at 17.00m, 11.00m.',
        spatialWarnings: [],
      });
      expect(table('table_7')).toMatchObject({
        label: 'T7',
        capacity: 6,
        isVipZone: false,
        pinned: false,
      });
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'agent' });
      expect(pulses.pulses()[0]).toMatchObject({ tableIds: ['table_7'] });
      expect(pulses.latestToast()?.summary).toBe('Agent · add_floor_table → T7 added');
    });

    it('reports the spatial warnings of the new table', async () => {
      const out = (await call('add_floor_table', { ...NEW_TABLE, x: 11.5, y: 9 })) as {
        success: boolean;
        message: string;
        spatialWarnings: string[];
      };

      expect(out.success).toBe(true);
      expect(out.spatialWarnings.length).toBeGreaterThan(0);
      expect(out.spatialWarnings.every((text) => text.includes('table_7'))).toBe(true);
      expect(out.message).toContain('Fix them with reposition_table.');
      expect(out.spatialWarnings).toEqual(
        analysis
          .issues()
          .filter((issue) => issue.entityIds.includes('table_7'))
          .map((issue) => issue.message),
      );
    });

    it('numbers the new table after the highest id in use', async () => {
      commands.removeTable('table_3');

      expect(await call('add_floor_table', NEW_TABLE)).toMatchObject({ createdTableId: 'table_7' });
    });

    it('rejects a round table whose width and height differ', async () => {
      const out = GuardRejectionSchema.parse(
        await call('add_floor_table', { ...NEW_TABLE, heightMeters: 3 }),
      );

      expect(out.outcome).toBe('VALIDATION_ERROR');
      expect(out.fieldErrors).toEqual([
        'heightMeters: Round tables need heightMeters equal to widthMeters (the diameter).',
      ]);
      expect(floorPlan.tables()).toHaveLength(6);
    });

    it('rejects a missing field and an oversized table', async () => {
      const { isVipZone: _omitted, ...incomplete } = NEW_TABLE;

      expect(GuardRejectionSchema.parse(await call('add_floor_table', incomplete)).outcome).toBe(
        'VALIDATION_ERROR',
      );
      expect(
        GuardRejectionSchema.parse(await call('add_floor_table', { ...NEW_TABLE, widthMeters: 25 }))
          .outcome,
      ).toBe('VALIDATION_ERROR');
    });

    it('refuses a table outside the room with the legal range', async () => {
      const out = (await call('add_floor_table', { ...NEW_TABLE, x: 19.5 })) as {
        success: boolean;
        message: string;
        createdTableId: string | null;
      };

      expect(out).toMatchObject({ success: false, createdTableId: null });
      expect(out.message).toBe('Legal centers for a 2m by 2m table: x 1.00..19.00, y 1.00..13.00.');
      expect(floorPlan.tables()).toHaveLength(6);
    });

    it('refuses to go beyond the table limit', async () => {
      for (let n = 0; n < 6; n += 1) await call('add_floor_table', { ...NEW_TABLE, y: 11 });
      expect(floorPlan.tables()).toHaveLength(12);

      const out = (await call('add_floor_table', NEW_TABLE)) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'The room already has the maximum of 12 tables. Remove one before adding another.',
      );
      expect(floorPlan.tables()).toHaveLength(12);
    });
  });

  describe('seat_attendee', () => {
    it('lists the valid ids for an unknown attendee or table', async () => {
      const attendee = (await call('seat_attendee', {
        attendeeId: 'att_99',
        tableId: 'table_2',
      })) as {
        message: string;
      };
      const unknownTable = (await call('seat_attendee', {
        attendeeId: 'att_22',
        tableId: 'table_99',
      })) as { message: string };

      expect(attendee.message).toBe(
        'Unknown attendee id "att_99". Valid ids: att_01, att_02, att_03, att_04, att_05, att_06, att_07, att_08, att_09, att_10, att_11, att_12, att_13, att_14, att_15, att_16, att_17, att_18, att_19, att_20, ….',
      );
      expect(unknownTable.message).toBe(
        'Unknown table id "table_99". Valid ids: table_1, table_2, table_3, table_4, table_5, table_6. Use "" to unassign.',
      );
    });

    it('refuses a pinned attendee', async () => {
      const out = (await call('seat_attendee', { attendeeId: 'att_01', tableId: 'table_2' })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'Amara Okafor (att_01) is pinned at "table_1" and cannot be moved. Pick an unpinned attendee.',
      );
      expect(seatOf('att_01')).toBe('table_1');
    });

    it('refuses to seat anyone at a pinned table and lists the open tables', async () => {
      const out = (await call('seat_attendee', { attendeeId: 'att_22', tableId: 'table_1' })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'Table "table_1" is pinned by the organizer, so agents cannot seat attendees there. Tables with open seats: table_2 (2 open), table_3 (3 open), table_4 (3 open), table_5 (4 open), table_6 (4 open).',
      );
      expect(seatOf('att_22')).toBeNull();
    });

    it('refuses a full table and lists the tables that still have room', async () => {
      commands.setTablePinned('table_1', false);

      const out = (await call('seat_attendee', { attendeeId: 'att_22', tableId: 'table_1' })) as {
        success: boolean;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'Table "table_1" is full. Tables with open seats: table_2 (2 open), table_3 (3 open), table_4 (3 open), table_5 (4 open), table_6 (4 open).',
      );
      expect(seatOf('att_22')).toBeNull();
    });

    it('seats an unassigned attendee and halos the table', async () => {
      const out = await call('seat_attendee', { attendeeId: 'att_23', tableId: 'table_5' });

      expect(out).toEqual({
        success: true,
        message: 'Seated Lucas Silva at T5 · Partner Showcase.',
        triggeredIssues: [],
      });
      expect(seatOf('att_23')).toBe('table_5');
      expect(pulses.pulses()[0]).toMatchObject({ tableIds: ['table_5'] });
      expect(pulses.latestToast()?.summary).toBe('Agent · seat_attendee → Lucas Silva to T5');
    });

    it('moves att_09 to table_5, which clears the keep-apart conflict, and halos both tables', async () => {
      const before = analysis.issues().map((issue) => issue.code);
      expect(before).toContain('KEEP_APART_BROKEN');

      const out = (await call('seat_attendee', { attendeeId: 'att_09', tableId: 'table_5' })) as {
        success: boolean;
        message: string;
        triggeredIssues: string[];
      };

      expect(out).toEqual({
        success: true,
        message: 'Moved Rohan Mehta from T2 to T5 · Partner Showcase.',
        triggeredIssues: [],
      });
      expect(analysis.issues().map((issue) => issue.code)).not.toContain('KEEP_APART_BROKEN');
      expect(pulses.pulses()[0].tableIds).toEqual(['table_2', 'table_5']);
    });

    it('returns the issues a move triggers', async () => {
      // Co-hosts att_20 and att_21 must share a table; moving one breaks that rule.
      const out = (await call('seat_attendee', { attendeeId: 'att_21', tableId: 'table_5' })) as {
        triggeredIssues: string[];
      };

      expect(out.triggeredIssues).toHaveLength(1);
      expect(out.triggeredIssues[0]).toContain('att_20');
      expect(out.triggeredIssues[0]).toContain('att_21');
    });

    it('unassigns with an empty table id', async () => {
      const out = await call('seat_attendee', { attendeeId: 'att_20', tableId: '' });

      expect(out).toMatchObject({
        success: true,
        message: 'Unassigned Noah Williams from T6 · Press & Community.',
      });
      expect(seatOf('att_20')).toBeNull();
      expect(pulses.pulses()[0].tableIds).toEqual(['table_6']);
      expect(pulses.latestToast()?.summary).toBe(
        'Agent · seat_attendee → Noah Williams unassigned',
      );
    });

    it('treats a request that is already true as a no-op', async () => {
      const same = await call('seat_attendee', { attendeeId: 'att_20', tableId: 'table_6' });
      const none = await call('seat_attendee', { attendeeId: 'att_22', tableId: '' });

      expect(same).toMatchObject({
        success: true,
        message: 'Noah Williams already sits at T6 · Press & Community. No change was made.',
      });
      expect(none).toMatchObject({
        success: true,
        message: 'Maya Lin is already unassigned.',
      });
      expect(floorPlan.undoStack()).toHaveLength(0);
      expect(pulses.pulses()).toEqual([]);
    });

    it('records the change for the shared undo and the activity log', async () => {
      await call('seat_attendee', { attendeeId: 'att_23', tableId: 'table_5' });

      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'agent' });
      expect(TestBed.inject(ActivityLog).entries()[0]).toMatchObject({
        actor: 'agent',
        label: 'Seated Lucas Silva at T5 · Partner Showcase',
      });
    });
  });

  describe('session policy', () => {
    it('blocks every route tool under observe_only and changes nothing', async () => {
      acl.grant('observe_only', null);
      const before = JSON.stringify([floorPlan.tables(), roster.attendees()]);

      const outs = [
        await call('reposition_table', { tableId: 'table_5', x: 15.2, y: 7.8 }),
        await call('add_floor_table', NEW_TABLE),
        await call('seat_attendee', { attendeeId: 'att_23', tableId: 'table_5' }),
      ].map((out) => GuardRejectionSchema.parse(out));

      expect(outs.map((out) => out.outcome)).toEqual(Array(3).fill('POLICY_BLOCKED'));
      expect(outs.map((out) => out.requiredTier)).toEqual([
        'floor_and_attendees',
        'floor_and_attendees',
        'attendees_unlocked',
      ]);
      expect(JSON.stringify([floorPlan.tables(), roster.attendees()])).toBe(before);
    });

    it('lets seat_attendee run under attendees_unlocked but blocks table tools', async () => {
      acl.grant('attendees_unlocked', null);

      expect(
        await call('seat_attendee', { attendeeId: 'att_23', tableId: 'table_5' }),
      ).toMatchObject({ success: true });
      expect(GuardRejectionSchema.parse(await call('add_floor_table', NEW_TABLE)).outcome).toBe(
        'POLICY_BLOCKED',
      );
    });

    it('writes an audit line that marks a refusal as refused', async () => {
      await call('reposition_table', { tableId: 'table_1', x: 7, y: 5 });

      expect(acl.audit()[0]).toMatchObject({ toolName: 'reposition_table', outcome: 'SUCCESS' });
      expect(acl.audit()[0].summary.startsWith('Refused: ')).toBe(true);
    });
  });
});
