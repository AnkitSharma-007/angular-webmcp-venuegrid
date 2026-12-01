import { inject, type WebMcpToolDescriptor } from '@angular/core';
import type { z } from 'zod';
import { fullName, type PairingRule } from '../../core/domain/attendee';
import { ActivityPulseStore } from '../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../core/state/attendee-store';
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { StudioCommands } from '../../core/state/studio-commands';
import { defineVgTool } from '../../core/webmcp/define-tool';
import { toolAnnotations } from '../../core/webmcp/tool-catalog';
import type { VgToolSpec } from '../../core/webmcp/tool-guard';
import {
  DefinePairingRuleInput,
  DefinePairingRuleOutput,
  QueryAttendeesInput,
  QueryAttendeesOutput,
  TOOL_BUDGETS,
} from '../../core/webmcp/tool-schemas';

type QueryInput = z.infer<typeof QueryAttendeesInput>;
type QueryOutput = z.infer<typeof QueryAttendeesOutput>;
type RuleInput = z.infer<ReturnType<typeof DefinePairingRuleInput>>;
type RuleOutput = z.infer<typeof DefinePairingRuleOutput>;

/** `query_attendees` returns at most this many records; `totalCount` says how many matched. */
const QUERY_PAGE_SIZE = 10;

const TYPE_TEXT = { seat_together: 'seat together', keep_apart: 'keep apart' } as const;

// query_attendees -----------------------------------------------------------------------------

/** Too many characters for the budget: drop records from the end; `totalCount` still says how many matched. */
function fitQueryResult(out: QueryOutput): QueryOutput {
  for (let kept = out.attendees.length - 1; kept >= 0; kept -= 1) {
    const candidate: QueryOutput = {
      ...out,
      returnedCount: kept,
      attendees: out.attendees.slice(0, kept),
    };
    if (JSON.stringify(candidate).length <= TOOL_BUDGETS.outputMax) return candidate;
  }
  return { ...out, returnedCount: 0, attendees: [] };
}

const QUERY_ATTENDEES_SPEC: VgToolSpec<QueryInput, QueryOutput> = {
  name: 'query_attendees',
  description:
    'Searches the attendee roster by name, company or role and returns up to 10 compact records with VIP flag, dietary option, table id and pinned flag. Use onlyUnassigned to find attendees who still need seats.',
  minTier: 'observe_only',
  input: () => QueryAttendeesInput,
  output: QueryAttendeesOutput,
  annotations: toolAnnotations('query_attendees'),
  fitToBudget: fitQueryResult,

  handler: (args) => {
    const needle = args.search?.trim().toLowerCase() ?? '';
    const matches = [...inject(AttendeeStore).attendees()]
      .filter(
        (attendee) =>
          (!args.onlyUnassigned || attendee.tableId === null) &&
          (!args.onlyVip || attendee.isVip) &&
          (needle === '' ||
            [fullName(attendee), attendee.company, attendee.role].some((text) =>
              text.toLowerCase().includes(needle),
            )),
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const page = matches.slice(0, QUERY_PAGE_SIZE).map((attendee) => ({
      id: attendee.id,
      fullName: fullName(attendee),
      company: attendee.company,
      isVip: attendee.isVip,
      dietaryOption: attendee.dietaryOption,
      tableId: attendee.tableId,
      pinned: attendee.pinned,
    }));
    return { totalCount: matches.length, returnedCount: page.length, attendees: page };
  },
};

// define_pairing_rule -------------------------------------------------------------------------

/**
 * The ids on the roster right now. The schema reads them while it validates a call, which happens
 * inside the injection context. When the schema is only built to publish its JSON Schema there is no
 * context and no roster to read, so it sees none; a real call can never get here without a context,
 * and an empty roster would reject every id rather than accept an unknown one.
 */
function knownAttendeeIds(): ReadonlySet<string> {
  try {
    return new Set(
      inject(AttendeeStore)
        .attendees()
        .map((attendee) => attendee.id),
    );
  } catch {
    return new Set<string>();
  }
}

const sameMembers = (rule: PairingRule, a: string, b: string): boolean =>
  rule.attendeeIds.includes(a) && rule.attendeeIds.includes(b);

const ruleRefusal = (message: string): RuleOutput => ({
  success: false,
  ruleId: null,
  immediateConflict: null,
  message,
});

const DEFINE_PAIRING_RULE_SPEC: VgToolSpec<RuleInput, RuleOutput> = {
  name: 'define_pairing_rule',
  description:
    'Creates a seat_together or keep_apart rule between two different attendees with a short reason. Returns the new rule id and whether current seating already conflicts with it.',
  minTier: 'attendees_unlocked',
  input: () => DefinePairingRuleInput(knownAttendeeIds),
  output: DefinePairingRuleOutput,
  annotations: toolAnnotations('define_pairing_rule'),

  handler: (args, ctx) => {
    const roster = inject(AttendeeStore);
    const names = [args.attendeeIdA, args.attendeeIdB].map((id) => {
      const attendee = roster.byId().get(id);
      return attendee ? fullName(attendee) : id;
    });
    const pair = `${names[0]} and ${names[1]}`;

    const existing = roster
      .rules()
      .find((rule) => sameMembers(rule, args.attendeeIdA, args.attendeeIdB));
    if (existing?.type === args.type) {
      return ruleRefusal(
        `${existing.id} already says ${TYPE_TEXT[args.type]} for ${pair}. No new rule was created.`,
      );
    }
    if (existing) {
      return ruleRefusal(
        `Contradicts ${existing.id}, which says ${TYPE_TEXT[existing.type]} for ${pair} ("${existing.reason}"). Ask the organizer to remove it first.`,
      );
    }

    const created = inject(StudioCommands).addPairingRule(args, ctx.actor);
    if (!created.ok) return ruleRefusal(created.message);

    const { rule } = created;
    const conflict =
      inject(LayoutAnalysis)
        .issues()
        .find(
          (issue) =>
            (issue.code === 'KEEP_APART_BROKEN' || issue.code === 'SEAT_TOGETHER_BROKEN') &&
            issue.entityIds.includes(args.attendeeIdA) &&
            issue.entityIds.includes(args.attendeeIdB),
        )?.message ?? null;

    const seatedAt = rule.attendeeIds
      .map((id) => roster.byId().get(id)?.tableId)
      .filter((tableId): tableId is string => typeof tableId === 'string');
    inject(ActivityPulseStore).emit({
      toolName: 'define_pairing_rule',
      tableIds: [...new Set(seatedAt)],
      summary: `Agent · define_pairing_rule → ${rule.id} created`,
    });
    return {
      success: true,
      ruleId: rule.id,
      immediateConflict: conflict,
      message: `Created ${rule.id}: ${TYPE_TEXT[rule.type]} for ${pair} ("${rule.reason}").${conflict ? ' Current seating already conflicts with it.' : ''}`,
    };
  },
};

/**
 * The attendees view's route-scoped tools. `attendees.routes.ts` provides them, so they register
 * when the route is entered and unregister when it is left (D10).
 */
export const ATTENDEE_TOOLS: WebMcpToolDescriptor[] = [
  defineVgTool(QUERY_ATTENDEES_SPEC),
  defineVgTool(DEFINE_PAIRING_RULE_SPEC),
];
