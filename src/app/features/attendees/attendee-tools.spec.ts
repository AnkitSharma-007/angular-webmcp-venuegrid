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
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { StudioCommands } from '../../core/state/studio-commands';
import { GuardRejectionSchema } from '../../core/webmcp/tool-schemas';
import { ATTENDEE_TOOLS } from './attendee-tools';

interface QueryResult {
  totalCount: number;
  returnedCount: number;
  attendees: Array<{
    id: string;
    fullName: string;
    company: string;
    isVip: boolean;
    dietaryOption: string;
    tableId: string | null;
    pinned: boolean;
  }>;
}

describe('attendee route tools', () => {
  let context: FakeModelContext;
  let routeInjector: EnvironmentInjector;
  let routeLeft: boolean;
  let acl: AccessControlStore;
  let roster: AttendeeStore;
  let analysis: LayoutAnalysis;
  let commands: StudioCommands;
  let pulses: ActivityPulseStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    acl = TestBed.inject(AccessControlStore);
    roster = TestBed.inject(AttendeeStore);
    analysis = TestBed.inject(LayoutAnalysis);
    commands = TestBed.inject(StudioCommands);
    pulses = TestBed.inject(ActivityPulseStore);
    routeLeft = false;
    routeInjector = createEnvironmentInjector(
      [provideExperimentalWebMcpTools(ATTENDEE_TOOLS)],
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
  const query = async (args: unknown) => (await call('query_attendees', args)) as QueryResult;
  const rule = (args: Record<string, unknown>) =>
    call('define_pairing_rule', { type: 'keep_apart', reason: 'Not on the same team', ...args });

  describe('registration', () => {
    it('registers both tools when the route injector is created', () => {
      expect(ATTENDEE_TOOLS).toHaveLength(2);
      expect(context.names()).toEqual(['define_pairing_rule', 'query_attendees']);
    });

    it('unregisters both tools when the route injector is destroyed', () => {
      leaveRoute();

      expect(context.names()).toEqual([]);
    });

    it('publishes annotations from the catalog and strict input schemas', () => {
      expect(context.tool('query_attendees')?.annotations).toEqual({
        readOnlyHint: true,
        consequentialHint: false,
      });
      expect(context.tool('define_pairing_rule')?.annotations).toEqual({
        readOnlyHint: false,
        consequentialHint: false,
      });
      for (const name of context.names()) {
        const tool = context.tool(name);
        expect(tool?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
        expect((tool?.outputSchema as { anyOf: unknown[] }).anyOf).toHaveLength(2);
        expect(tool?.description.length).toBeLessThanOrEqual(500);
      }
    });
  });

  describe('query_attendees', () => {
    it('returns the three unassigned attendees of the seed', async () => {
      const out = await query({ onlyUnassigned: true });

      expect(out.totalCount).toBe(3);
      expect(out.returnedCount).toBe(3);
      expect(out.attendees.map((a) => [a.id, a.fullName, a.tableId])).toEqual([
        ['att_22', 'Maya Lin', null],
        ['att_23', 'Lucas Silva', null],
        ['att_24', 'Zara Ahmed', null],
      ]);
      expect(out.attendees[0]).toEqual({
        id: 'att_22',
        fullName: 'Maya Lin',
        company: 'Halden Architecture',
        isVip: true,
        dietaryOption: 'vegan',
        tableId: null,
        pinned: false,
      });
    });

    it('returns the first ten records by id, the total, and stays within the budget', async () => {
      const out = await call('query_attendees', {});
      const result = out as QueryResult;

      expect(result.totalCount).toBe(24);
      expect(result.returnedCount).toBe(10);
      expect(result.attendees.map((a) => a.id)).toEqual(
        Array.from({ length: 10 }, (_, i) => `att_${String(i + 1).padStart(2, '0')}`),
      );
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(1_500);
    });

    it('matches name, company and role without regard to case', async () => {
      expect((await query({ search: 'MAYA' })).attendees.map((a) => a.id)).toEqual(['att_22']);
      expect((await query({ search: 'signal ledger' })).attendees.map((a) => a.id)).toEqual([
        'att_20',
        'att_21',
        'att_24',
      ]);
      expect((await query({ search: 'founder' })).attendees.map((a) => a.id)).toEqual([
        'att_04',
        'att_09',
      ]);
      expect((await query({ search: 'nobody' })).totalCount).toBe(0);
    });

    it('combines the filters', async () => {
      const vip = await query({ onlyVip: true });
      expect(vip.attendees.map((a) => a.id)).toEqual([
        'att_01',
        'att_02',
        'att_03',
        'att_04',
        'att_10',
        'att_22',
      ]);

      const unassignedVip = await query({ onlyVip: true, onlyUnassigned: true });
      expect(unassignedVip.attendees.map((a) => a.id)).toEqual(['att_22']);
    });

    it('shows pinned flags and table ids', async () => {
      const out = await query({ search: 'amara' });

      expect(out.attendees[0]).toMatchObject({ id: 'att_01', tableId: 'table_1', pinned: true });
    });

    it('keeps the result inside the budget when the records are long', async () => {
      roster.setAttendees(
        roster.attendees().map((a) => ({
          ...a,
          firstName: `${a.firstName}-with-a-very-long-given-name`,
          company: `${a.company} International Holdings and Partners`,
        })),
      );

      const out = await call('query_attendees', {});
      const result = out as QueryResult;

      expect(JSON.stringify(out).length).toBeLessThanOrEqual(1_500);
      expect(result.totalCount).toBe(24);
      expect(result.returnedCount).toBe(result.attendees.length);
      expect(result.returnedCount).toBeLessThan(10);
      expect(result.returnedCount).toBeGreaterThan(0);
    });

    it('rejects an unknown property and a text flag', async () => {
      expect(
        GuardRejectionSchema.parse(await call('query_attendees', { injected: true })).outcome,
      ).toBe('VALIDATION_ERROR');
      expect(
        GuardRejectionSchema.parse(await call('query_attendees', { onlyVip: 'yes' })).fieldErrors,
      ).toEqual(['onlyVip: expected boolean, received string.']);
    });

    it('still works under observe_only', async () => {
      acl.grant('observe_only', null);

      expect((await query({ onlyUnassigned: true })).totalCount).toBe(3);
    });

    it('still works after the grant is revoked', async () => {
      acl.revoke();

      expect((await query({})).totalCount).toBe(24);
    });
  });

  describe('define_pairing_rule', () => {
    it('refuses a keep_apart rule that contradicts rule_02', async () => {
      const out = (await rule({ attendeeIdA: 'att_14', attendeeIdB: 'att_15' })) as {
        success: boolean;
        ruleId: string | null;
        message: string;
      };

      expect(out.success).toBe(false);
      expect(out.ruleId).toBeNull();
      expect(out.message).toBe(
        'Contradicts rule_02, which says seat together for Elena Vance and Marcus Chen ("Co-authors"). Ask the organizer to remove it first.',
      );
      expect(roster.rules()).toHaveLength(3);
    });

    it('refuses a duplicate, whichever way round the pair is written', async () => {
      const out = (await rule({
        type: 'seat_together',
        attendeeIdA: 'att_21',
        attendeeIdB: 'att_20',
      })) as { success: boolean; message: string };

      expect(out.success).toBe(false);
      expect(out.message).toBe(
        'rule_03 already says seat together for Ava Thompson and Noah Williams. No new rule was created.',
      );
      expect(roster.rules()).toHaveLength(3);
    });

    it('reports the conflict a new rule has with the current seating', async () => {
      const out = await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_13' });

      expect(out).toEqual({
        success: true,
        ruleId: 'rule_04',
        immediateConflict:
          'Keep-apart conflict at "table_3": Hannah Kim (att_12) and Arjun Patel (att_13) cannot share a table ("Not on the same team").',
        message:
          'Created rule_04: keep apart for Hannah Kim and Arjun Patel ("Not on the same team"). Current seating already conflicts with it.',
      });
      expect(roster.rules().at(-1)).toEqual({
        id: 'rule_04',
        type: 'keep_apart',
        attendeeIds: ['att_12', 'att_13'],
        reason: 'Not on the same team',
      });
      expect(analysis.issueCount()).toBe(5);
    });

    it('creates a satisfied rule with no conflict', async () => {
      const out = (await rule({
        type: 'seat_together',
        attendeeIdA: 'att_12',
        attendeeIdB: 'att_13',
        reason: 'Pair programmers',
      })) as { success: boolean; immediateConflict: string | null; message: string };

      expect(out.success).toBe(true);
      expect(out.immediateConflict).toBeNull();
      expect(out.message).toBe(
        'Created rule_04: seat together for Hannah Kim and Arjun Patel ("Pair programmers").',
      );
      expect(analysis.issueCount()).toBe(4);
    });

    it('is pending, without a conflict, while an attendee has no table', async () => {
      const out = await rule({ attendeeIdA: 'att_22', attendeeIdB: 'att_23' });

      expect(out).toMatchObject({ success: true, ruleId: 'rule_04', immediateConflict: null });
    });

    it('numbers the next rule after the highest id', async () => {
      await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_13' });

      expect(await rule({ attendeeIdA: 'att_16', attendeeIdB: 'att_18' })).toMatchObject({
        ruleId: 'rule_05',
      });
    });

    it('logs the rule as an agent change and halos the tables of both attendees', async () => {
      await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_15' });

      expect(TestBed.inject(ActivityLog).entries()[0]).toMatchObject({
        actor: 'agent',
        label: 'Added a rule: keep apart Hannah Kim and Marcus Chen',
      });
      expect(pulses.pulses()[0]).toMatchObject({
        toolName: 'define_pairing_rule',
        tableIds: ['table_3', 'table_4'],
      });
      expect(pulses.latestToast()?.summary).toBe('Agent · define_pairing_rule → rule_04 created');
    });

    it('shows only the toast when neither attendee has a table', async () => {
      commands.seatAttendee('att_12', null);
      await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_22' });

      expect(pulses.pulses()).toEqual([]);
      expect(pulses.latestToast()?.summary).toBe('Agent · define_pairing_rule → rule_04 created');
    });

    it('rejects the same attendee twice and an unknown id, and creates nothing', async () => {
      const same = GuardRejectionSchema.parse(
        await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_12' }),
      );
      const unknown = GuardRejectionSchema.parse(
        await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_99' }),
      );

      expect(same.outcome).toBe('VALIDATION_ERROR');
      expect(same.fieldErrors).toEqual(['attendeeIdB: attendeeIdB must differ from attendeeIdA.']);
      expect(unknown.outcome).toBe('VALIDATION_ERROR');
      expect(unknown.fieldErrors).toEqual([
        'attendeeIdB: Unknown attendee id "att_99". Use query_attendees to list valid ids.',
      ]);
      expect(roster.rules()).toHaveLength(3);
    });

    it('rejects a missing reason, an unknown type and an extra property', async () => {
      const missing = GuardRejectionSchema.parse(
        await call('define_pairing_rule', {
          type: 'keep_apart',
          attendeeIdA: 'att_12',
          attendeeIdB: 'att_13',
        }),
      );
      const type = await rule({ type: 'swap', attendeeIdA: 'att_12', attendeeIdB: 'att_13' });
      const extra = await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_13', injected: true });

      expect(missing.outcome).toBe('VALIDATION_ERROR');
      expect(GuardRejectionSchema.parse(type).outcome).toBe('VALIDATION_ERROR');
      expect(GuardRejectionSchema.parse(extra).outcome).toBe('VALIDATION_ERROR');
      expect(roster.rules()).toHaveLength(3);
    });

    it('is blocked under observe_only while query_attendees keeps working', async () => {
      acl.grant('observe_only', null);

      const blocked = GuardRejectionSchema.parse(
        await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_13' }),
      );

      expect(blocked).toMatchObject({
        outcome: 'POLICY_BLOCKED',
        requiredTier: 'attendees_unlocked',
      });
      expect(roster.rules()).toHaveLength(3);
      expect((await query({ onlyUnassigned: true })).totalCount).toBe(3);
    });

    it('runs under attendees_unlocked, the tier it needs', async () => {
      acl.grant('attendees_unlocked', null);

      expect(await rule({ attendeeIdA: 'att_12', attendeeIdB: 'att_13' })).toMatchObject({
        success: true,
      });
    });

    it('audits a refusal as refused', async () => {
      await rule({ attendeeIdA: 'att_14', attendeeIdB: 'att_15' });

      expect(acl.audit()[0]).toMatchObject({ toolName: 'define_pairing_rule', outcome: 'SUCCESS' });
      expect(acl.audit()[0].summary.startsWith('Refused: Contradicts rule_02')).toBe(true);
    });
  });
});
