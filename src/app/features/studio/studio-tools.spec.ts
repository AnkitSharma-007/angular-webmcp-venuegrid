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

  /** Starts a call that waits for the organizer and returns it with the request that is now queued. */
  async function startApprovalCall(name: string, args: unknown, signal?: AbortSignal) {
    const pending = context.invoke(name, args, signal ? { signal } : {});
    await vi.waitFor(() => expect(acl.approvals()).toHaveLength(1));
    return { pending, request: acl.approvals()[0] };
  }

  describe('registration', () => {
    it('registers its five route tools when the route injector is created', () => {
      expect(context.names()).toEqual([
        'add_floor_table',
        'propose_auto_seating',
        'reposition_table',
        'reset_venue_layout',
        'seat_attendee',
      ]);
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

  describe('propose_auto_seating', () => {
    const tool = 'propose_auto_seating';

    it('asks the organizer with one chip per guest and the reason for each seat', async () => {
      const { request } = await startApprovalCall(tool, { groupByDietary: false });

      expect(request).toMatchObject({
        toolName: tool,
        minTier: 'attendees_unlocked',
        headline: 'Seat 3 unassigned attendees automatically',
      });
      expect(request.items).toEqual([
        { label: 'Maya Lin → T2 · Founders VIP', detail: 'VIP zone seat' },
        { label: 'Lucas Silva → T5 · Partner Showcase', detail: 'Most open seats' },
        { label: 'Zara Ahmed → T6 · Press & Community', detail: 'Most open seats' },
      ]);
      expect(roster.unassigned()).toHaveLength(3);
      expect(acl.audit()[0]).toMatchObject({ toolName: tool, outcome: 'PENDING_APPROVAL' });
    });

    it('seats everyone when approved, with halos 250 ms apart and one agent log entry', async () => {
      const emit = vi.spyOn(pulses, 'emit');
      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });

      acl.approve(request.id);
      const out = await pending;

      expect(out).toEqual({
        status: 'approved',
        appliedCount: 3,
        summary:
          'Seated 3 attendees: Maya Lin → T2 · Founders VIP, Lucas Silva → T5 · Partner Showcase, Zara Ahmed → T6 · Press & Community.',
      });
      expect(roster.unassigned()).toHaveLength(0);
      expect([seatOf('att_22'), seatOf('att_23'), seatOf('att_24')]).toEqual([
        'table_2',
        'table_5',
        'table_6',
      ]);
      expect(emit.mock.calls.map(([request]) => [request.tableIds, request.delayMs])).toEqual([
        [['table_2'], 0],
        [['table_5'], 250],
        [['table_6'], 500],
      ]);
      const log = TestBed.inject(ActivityLog).entries();
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actor: 'agent',
        label: 'Applied seating plan: seated 3 guests',
      });
      expect(floorPlan.undoStack()).toHaveLength(1);
      expect(acl.audit()[0]).toMatchObject({ outcome: 'SUCCESS', approval: 'approved' });
    });

    it('changes nothing and reports the note when the organizer declines', async () => {
      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });

      acl.decline(request.id, 'Keep T1 unchanged');
      const out = (await pending) as { status: string; summary: string };

      expect(out).toEqual({
        status: 'declined',
        appliedCount: 0,
        summary: 'Organizer declined the seating plan. Note: "Keep T1 unchanged"',
      });
      expect(roster.unassigned()).toHaveLength(3);
      expect(floorPlan.undoStack()).toHaveLength(0);
      expect(acl.audit()[0]).toMatchObject({ outcome: 'DECLINED_BY_USER', approval: 'declined' });
    });

    it('leaves out the note clause when the organizer declines without one', async () => {
      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });

      acl.decline(request.id);

      expect(await pending).toMatchObject({
        status: 'declined',
        summary: 'Organizer declined the seating plan.',
      });
    });

    it('cancels, empties the approval queue and audits CANCELLED when the caller aborts', async () => {
      const controller = new AbortController();
      const { pending } = await startApprovalCall(
        tool,
        { groupByDietary: false },
        controller.signal,
      );

      controller.abort();
      const out = await pending;

      expect(out).toMatchObject({ status: 'cancelled', appliedCount: 0 });
      expect(acl.approvals()).toHaveLength(0);
      expect(roster.unassigned()).toHaveLength(3);
      expect(acl.audit()[0]).toMatchObject({ outcome: 'CANCELLED', approval: 'cancelled' });
    });

    it('cancels a pending request when the route injector is destroyed (D10)', async () => {
      const { pending } = await startApprovalCall(tool, { groupByDietary: false });

      leaveRoute();
      const out = await pending;

      expect(out).toMatchObject({ status: 'cancelled', appliedCount: 0 });
      expect(acl.approvals()).toHaveLength(0);
      expect(roster.unassigned()).toHaveLength(3);
      expect(context.names()).toEqual([]);
    });

    it('applies only the still-valid part of the plan and names who was skipped (D15)', async () => {
      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });

      commands.seatAttendee('att_23', 'table_3', 'human');
      acl.approve(request.id);
      const out = (await pending) as { status: string; appliedCount: number; summary: string };

      expect(out.status).toBe('approved');
      expect(out.appliedCount).toBe(2);
      expect(out.summary).toBe(
        'Seated 2 attendees: Maya Lin → T2 · Founders VIP, Zara Ahmed → T6 · Press & Community. Skipped Lucas Silva (already seated).',
      );
      expect(seatOf('att_23')).toBe('table_3');
      expect(seatOf('att_22')).toBe('table_2');
    });

    it('skips a seat that filled up and a table that became pinned while waiting', async () => {
      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });

      commands.setTablePinned('table_2', true, 'human');
      for (const id of ['att_05', 'att_06', 'att_07', 'att_08'])
        commands.seatAttendee(id, 'table_6', 'human');
      acl.approve(request.id);
      const out = (await pending) as { appliedCount: number; summary: string };

      expect(out.appliedCount).toBe(1);
      expect(out.summary).toContain(
        'Skipped Maya Lin (T2 is now pinned), Zara Ahmed (T6 is full).',
      );
      expect(seatOf('att_22')).toBeNull();
      expect(seatOf('att_24')).toBeNull();
      expect(seatOf('att_23')).toBe('table_5');
    });

    it('returns noop at once, without asking, when nobody is unassigned', async () => {
      for (const id of ['att_22', 'att_23', 'att_24'])
        commands.seatAttendee(id, 'table_3', 'human');

      const out = await call(tool, { groupByDietary: true });

      expect(out).toEqual({
        status: 'noop',
        appliedCount: 0,
        summary: 'Everyone is already seated, so there is nothing to plan.',
      });
      expect(acl.approvals()).toHaveLength(0);
      expect(acl.audit()[0]).toMatchObject({ outcome: 'SUCCESS' });
    });

    it('shows eight chips and a +k more chip for a long plan, within the output budget', async () => {
      // Twelve guests without a seat, plus the three from the seed, spread over open tables.
      commands.addTable({
        shape: 'rectangular',
        x: 17,
        y: 11,
        widthMeters: 3,
        heightMeters: 1.6,
        capacity: 16,
      });
      commands.addTable({
        shape: 'rectangular',
        x: 17,
        y: 3,
        widthMeters: 3,
        heightMeters: 1.6,
        capacity: 16,
      });
      for (let n = 1; n <= 12; n += 1) {
        roster.addAttendee({
          id: `att_${40 + n}`,
          firstName: `Guest${n}`,
          lastName: 'Example',
          company: 'Acme',
          role: 'Guest',
          isVip: false,
          dietaryOption: 'none',
          tags: ['Guest'],
          tableId: null,
          pinned: false,
        });
      }

      const { pending, request } = await startApprovalCall(tool, { groupByDietary: false });
      expect(request.items).toHaveLength(9);
      expect(request.items.at(-1)).toEqual({ label: '+7 more' });

      acl.approve(request.id);
      const out = (await pending) as { appliedCount: number; summary: string };

      expect(out.appliedCount).toBe(15);
      expect(out.summary).toContain(', and 10 more.');
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(1_500);
    });

    it('stays blocked under observe_only and never queues a request', async () => {
      acl.grant('observe_only', null);

      expect(GuardRejectionSchema.parse(await call(tool, { groupByDietary: false }))).toMatchObject(
        {
          outcome: 'POLICY_BLOCKED',
          requiredTier: 'attendees_unlocked',
        },
      );
      expect(acl.approvals()).toHaveLength(0);
    });

    it('rejects a missing flag without asking the organizer', async () => {
      expect(GuardRejectionSchema.parse(await call(tool, {})).outcome).toBe('VALIDATION_ERROR');
      expect(acl.approvals()).toHaveLength(0);
    });
  });

  describe('reset_venue_layout', () => {
    const tool = 'reset_venue_layout';

    it('is blocked under floor_and_attendees and asks nobody', async () => {
      const out = GuardRejectionSchema.parse(await call(tool, { mode: 'restore_seed_scenario' }));

      expect(out).toMatchObject({ outcome: 'POLICY_BLOCKED', requiredTier: 'full_supervised' });
      expect(out.message).toContain('Full Supervised');
      expect(acl.approvals()).toHaveLength(0);
    });

    describe('under full_supervised', () => {
      beforeEach(() => {
        acl.grant('full_supervised', null);
      });

      it('asks, then restores the seed scenario and clears the undo history', async () => {
        await call('reposition_table', { tableId: 'table_5', x: 15.2, y: 7.8 });
        await call('seat_attendee', { attendeeId: 'att_23', tableId: 'table_3' });
        await call('add_floor_table', NEW_TABLE);
        expect(analysis.issueCount()).not.toBe(4);

        const { pending, request } = await startApprovalCall(tool, {
          mode: 'restore_seed_scenario',
        });
        expect(request).toMatchObject({
          toolName: tool,
          minTier: 'full_supervised',
          headline: 'Restore the Summit Gala 2026 scenario',
        });
        expect(floorPlan.tables()).toHaveLength(7);

        acl.approve(request.id);
        const out = await pending;

        expect(out).toEqual({
          status: 'approved',
          message: 'Restored the Summit Gala 2026 scenario. The undo history was cleared.',
        });
        expect(analysis.issueCount()).toBe(4);
        expect(floorPlan.tables()).toHaveLength(6);
        expect(roster.unassigned()).toHaveLength(3);
        expect(floorPlan.canUndo()).toBe(false);
        // The session policy is not part of the scenario.
        expect(acl.policy().tier).toBe('full_supervised');
      });

      it('removes every unpinned table but keeps the pinned one, and unassigns its guests', async () => {
        const { pending, request } = await startApprovalCall(tool, {
          mode: 'clear_unpinned_tables',
        });
        expect(request.headline).toBe('Remove every unpinned table');
        expect(request.items.map((item) => item.label)).toEqual([
          'T2 · Founders VIP',
          'T3 · Platform Eng',
          'T4 · Product Craft',
          'T5 · Partner Showcase',
          'T6 · Press & Community',
        ]);

        acl.approve(request.id);
        const out = (await pending) as { status: string; message: string };

        expect(out.status).toBe('approved');
        expect(out.message).toBe('Removed T2, T3, T4, T5, T6. Kept T1 (pinned).');
        expect(floorPlan.tables().map((t) => t.id)).toEqual(['table_1']);
        expect(seatOf('att_01')).toBe('table_1');
        expect(seatOf('att_05')).toBe('table_1');
        expect(seatOf('att_04')).toBeNull();
        expect(seatOf('att_20')).toBeNull();
      });

      it('keeps an unpinned table that hosts a pinned attendee and says so', async () => {
        commands.setAttendeePinned('att_20', true, 'human');

        const { pending, request } = await startApprovalCall(tool, {
          mode: 'clear_unpinned_tables',
        });
        expect(request.items.map((item) => item.label)).not.toContain('T6 · Press & Community');
        acl.approve(request.id);
        const out = (await pending) as { message: string };

        expect(out.message).toBe(
          'Removed T2, T3, T4, T5. Kept T1 (pinned). Kept T6 because pinned attendees sit there.',
        );
        expect(floorPlan.tables().map((t) => t.id)).toEqual(['table_1', 'table_6']);
        expect(seatOf('att_20')).toBe('table_6');
        expect(seatOf('att_21')).toBe('table_6');
      });

      it('leaves everything alone when the organizer declines', async () => {
        const before = JSON.stringify([floorPlan.tables(), roster.attendees()]);
        const { pending, request } = await startApprovalCall(tool, {
          mode: 'clear_unpinned_tables',
        });

        acl.decline(request.id, 'Not now');

        expect(await pending).toEqual({
          status: 'declined',
          message: 'Organizer declined the reset. Note: "Not now"',
        });
        expect(JSON.stringify([floorPlan.tables(), roster.attendees()])).toBe(before);
      });

      it('cancels when the route injector is destroyed while the request waits (D10)', async () => {
        const { pending } = await startApprovalCall(tool, { mode: 'restore_seed_scenario' });

        leaveRoute();

        expect(await pending).toMatchObject({ status: 'cancelled' });
        expect(acl.approvals()).toHaveLength(0);
        expect(acl.audit()[0]).toMatchObject({ outcome: 'CANCELLED' });
      });

      it('does not apply an approved reset once the grant has been revoked meanwhile', async () => {
        const { pending, request } = await startApprovalCall(tool, {
          mode: 'clear_unpinned_tables',
        });

        acl.revoke();
        void request;

        expect(GuardRejectionSchema.parse(await pending).outcome).toBe('POLICY_BLOCKED');
        expect(floorPlan.tables()).toHaveLength(6);
      });

      it('rejects an unknown mode without asking', async () => {
        expect(GuardRejectionSchema.parse(await call(tool, { mode: 'wipe' })).outcome).toBe(
          'VALIDATION_ERROR',
        );
        expect(acl.approvals()).toHaveLength(0);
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
        await call('propose_auto_seating', { groupByDietary: false }),
        await call('reset_venue_layout', { mode: 'restore_seed_scenario' }),
      ].map((out) => GuardRejectionSchema.parse(out));

      expect(outs.map((out) => out.outcome)).toEqual(Array(5).fill('POLICY_BLOCKED'));
      expect(outs.map((out) => out.requiredTier)).toEqual([
        'floor_and_attendees',
        'floor_and_attendees',
        'attendees_unlocked',
        'attendees_unlocked',
        'full_supervised',
      ]);
      expect(acl.approvals()).toHaveLength(0);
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
