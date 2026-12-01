import * as z from 'zod';
import { VG_TOOL_NAMES, type VgToolName } from '../domain/tool-registry';
import {
  buildMalformedPayload,
  catalogEntry,
  routeToolsFor,
  TOOL_CATALOG,
  VG_INVOCATION_SOURCE,
} from './tool-catalog';
import {
  AddFloorTableInput,
  DefinePairingRuleInput,
  EditFocusedTableInput,
  EnrollAttendeePayload,
  formatZodIssues,
  GuardRejectionSchema,
  isStrictInputSchema,
  RepositionTableInput,
  toolInputSchema,
  TOOL_OUTPUT_SCHEMAS,
  toToolJsonSchema,
  type GuardedToolName,
} from './tool-schemas';

const KNOWN_IDS = new Set(['att_01', 'att_02', 'att_03']);
const knownIds = () => KNOWN_IDS;

const reject = (schema: z.ZodType, input: unknown, tool = 'test_tool') => {
  const result = schema.safeParse(input);
  if (result.success) throw new Error('Expected the payload to be rejected.');
  return formatZodIssues(result.error, input, schema, tool);
};

describe('TOOL_CATALOG', () => {
  it('lists exactly the 12 frozen tool names in R7.1 order', () => {
    expect(TOOL_CATALOG.map((entry) => entry.name)).toEqual([...VG_TOOL_NAMES]);
  });

  it.each([
    ['inspect_venue_state', 'APP', 'observe_only', 'none', true, false, null],
    ['check_layout_rules', 'APP', 'observe_only', 'none', true, false, null],
    ['switch_studio_view', 'APP', 'observe_only', 'none', false, false, null],
    ['reposition_table', 'ROUTE', 'floor_and_attendees', 'none', false, false, 'studio'],
    ['add_floor_table', 'ROUTE', 'floor_and_attendees', 'none', false, false, 'studio'],
    ['seat_attendee', 'ROUTE', 'attendees_unlocked', 'none', false, false, 'studio'],
    ['propose_auto_seating', 'ROUTE', 'attendees_unlocked', 'always', false, true, 'studio'],
    ['reset_venue_layout', 'ROUTE', 'full_supervised', 'always', false, true, 'studio'],
    [
      'edit_focused_table',
      'EPHEMERAL',
      'floor_and_attendees',
      'conditional',
      false,
      true,
      'studio',
    ],
    ['query_attendees', 'ROUTE', 'observe_only', 'none', true, false, 'attendees'],
    ['define_pairing_rule', 'ROUTE', 'attendees_unlocked', 'none', false, false, 'attendees'],
    ['enroll_attendee', 'SIGNAL_FORM', 'attendees_unlocked', 'none', false, false, 'attendees'],
  ] as const)(
    '%s: %s, %s, approval %s, readOnly %s, consequential %s, view %s',
    (name, scope, minTier, approval, readOnly, consequential, view) => {
      expect(catalogEntry(name)).toMatchObject({
        name,
        scope,
        minTier,
        approval,
        readOnly,
        consequential,
        view,
      });
    },
  );

  it('has the 12 human labels', () => {
    expect(TOOL_CATALOG.map((entry) => entry.label)).toEqual([
      'Read the floor plan',
      'Check layout rules',
      'Switch views',
      'Move tables',
      'Add tables',
      'Seat attendees',
      'Auto-seat attendees',
      'Reset the layout',
      'Edit the focused table',
      'Search attendees',
      'Create pairing rules',
      'Enroll attendees',
    ]);
  });

  it('lists the tools each view registers, so the live counts add up', () => {
    expect(routeToolsFor('studio')).toEqual([
      'reposition_table',
      'add_floor_table',
      'seat_attendee',
      'propose_auto_seating',
      'reset_venue_layout',
    ]);
    expect(routeToolsFor('attendees')).toEqual([
      'query_attendees',
      'define_pairing_rule',
      'enroll_attendee',
    ]);
    expect(routeToolsFor('controls')).toEqual([]);
    // /studio 8 = 3 app + 5 route; /attendees 6 = 3 app + 2 route + form; /controls 3 = 3 app.
    const app = TOOL_CATALOG.filter((entry) => entry.scope === 'APP').length;
    expect(app + routeToolsFor('studio').length).toBe(8);
    expect(app + routeToolsFor('attendees').length).toBe(6);
    expect(app + routeToolsFor('controls').length).toBe(3);
  });

  it('uses a symbol the page cannot recreate as the invocation source marker', () => {
    expect(typeof VG_INVOCATION_SOURCE).toBe('symbol');
    expect(VG_INVOCATION_SOURCE).not.toBe(Symbol('venuegrid.v1.invocationSource'));
  });
});

describe.each([...VG_TOOL_NAMES])('input schema of %s', (name: VgToolName) => {
  const schema = toolInputSchema(name, knownIds);
  const json = toToolJsonSchema(schema, 'input');
  const entry = catalogEntry(name);

  it('is a JSON Schema object that forbids extra properties and lists `required`', () => {
    expect(json['type']).toBe('object');
    expect(json['additionalProperties']).toBe(false);
    expect(Array.isArray(json['required'])).toBe(true);
    expect(json).not.toHaveProperty('$schema');
  });

  it('keeps property names within 30 characters and descriptions within 150', () => {
    const properties = (json['properties'] ?? {}) as Record<string, { description?: string }>;
    for (const [property, definition] of Object.entries(properties)) {
      expect(property.length).toBeLessThanOrEqual(30);
      expect(definition.description, `${name}.${property} needs a description`).toEqual(
        expect.any(String),
      );
      expect(definition.description!.length).toBeLessThanOrEqual(150);
    }
  });

  it('reports unrecognized_keys for an unknown property (strictness probe)', () => {
    expect(isStrictInputSchema(schema)).toBe(true);
    const result = schema.safeParse({ ...entry.example, injected: true });
    expect(result.success).toBe(false);
    expect(
      !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys'),
    ).toBe(true);
  });

  it('accepts the catalog example and rejects the malformed example', () => {
    expect(schema.safeParse(entry.example).success).toBe(true);
    expect(schema.safeParse(entry.malformedExample).success).toBe(false);
  });
});

describe('isStrictInputSchema', () => {
  it('flags loose schemas', () => {
    expect(isStrictInputSchema(z.object({ a: z.string() }).passthrough())).toBe(false);
    expect(isStrictInputSchema(z.looseObject({ a: z.string() }))).toBe(false);
    expect(isStrictInputSchema(z.object({ a: z.string() }))).toBe(false);
    expect(isStrictInputSchema(z.strictObject({ a: z.string() }))).toBe(true);
  });
});

describe('buildMalformedPayload', () => {
  it('turns numbers and booleans into strings, drops the first required field and adds `injected`', () => {
    expect(buildMalformedPayload('reposition_table')).toEqual({
      x: 'twelve',
      y: 'twelve',
      injected: true,
    });
    expect(buildMalformedPayload('propose_auto_seating')).toEqual({ injected: true });
    expect(buildMalformedPayload('query_attendees')).toEqual({
      onlyUnassigned: 'yes',
      injected: true,
    });
    expect(buildMalformedPayload('add_floor_table')).not.toHaveProperty('label');
  });

  it('uses { injected: true } for a tool with no arguments', () => {
    expect(buildMalformedPayload('inspect_venue_state')).toEqual({ injected: true });
    expect(catalogEntry('inspect_venue_state').malformedExample).toEqual({ injected: true });
  });
});

describe('zero-trust rejections (PRD 8.2)', () => {
  it('names the stray property and the allowed ones', () => {
    const rejected = reject(
      RepositionTableInput,
      { tableId: 'table_1', x: 4, y: 4, injected: true },
      'reposition_table',
    );
    expect(rejected.fieldErrors).toEqual([
      'injected: unknown property; allowed properties are tableId, x, y.',
    ]);
    expect(rejected.message).toBe('Input rejected by VenueGrid validation (1 problem).');
    expect(rejected.retryHint).toBe(
      'Fix the listed fields and call reposition_table again with only the documented properties.',
    );
  });

  it('reports a string where a number is expected', () => {
    const rejected = reject(RepositionTableInput, { tableId: 'table_1', x: 'twelve', y: 4 });
    expect(rejected.fieldErrors).toEqual(['x: expected number, received string.']);
  });

  it('reports a missing field as received undefined', () => {
    const rejected = reject(RepositionTableInput, { tableId: 'table_1', x: 4 });
    expect(rejected.fieldErrors).toEqual(['y: expected number, received undefined.']);
  });

  it('rejects Infinity and NaN without the deprecated finite() helper', () => {
    expect(RepositionTableInput.safeParse({ tableId: 'table_1', x: Infinity, y: 4 }).success).toBe(
      false,
    );
    expect(
      RepositionTableInput.safeParse({ tableId: 'table_1', x: Number.NaN, y: 4 }).success,
    ).toBe(false);
  });

  it('reports an out-of-range width as a range message', () => {
    const rectangular = { ...catalogEntry('add_floor_table').example, shape: 'rectangular' };
    const rejected = reject(AddFloorTableInput, { ...rectangular, widthMeters: 25 });
    expect(rejected.fieldErrors).toEqual(['widthMeters: must be between 1.2 and 4.']);
  });

  it('reports every problem when a round table is also out of range', () => {
    const rejected = reject(AddFloorTableInput, {
      ...catalogEntry('add_floor_table').example,
      widthMeters: 25,
    });
    expect(rejected.fieldErrors).toEqual([
      'widthMeters: must be between 1.2 and 4.',
      'heightMeters: Round tables need heightMeters equal to widthMeters (the diameter).',
    ]);
  });

  it('reports a bad capacity as a range message', () => {
    const rejected = reject(AddFloorTableInput, {
      ...catalogEntry('add_floor_table').example,
      capacity: 40,
    });
    expect(rejected.fieldErrors).toEqual(['capacity: must be between 2 and 16.']);
  });

  it('refuses a round table whose width and height differ', () => {
    const rejected = reject(AddFloorTableInput, {
      ...catalogEntry('add_floor_table').example,
      shape: 'round',
      widthMeters: 2,
      heightMeters: 3,
    });
    expect(rejected.fieldErrors).toEqual([
      'heightMeters: Round tables need heightMeters equal to widthMeters (the diameter).',
    ]);
  });

  it('accepts a rectangular table whose width and height differ', () => {
    const result = AddFloorTableInput.safeParse({
      ...catalogEntry('add_floor_table').example,
      shape: 'rectangular',
      widthMeters: 3,
      heightMeters: 1.5,
    });
    expect(result.success).toBe(true);
  });

  it('refuses edit_focused_table({}) with the guidance message', () => {
    const rejected = reject(EditFocusedTableInput, {});
    expect(rejected.fieldErrors).toEqual([
      '(root): Provide label, capacity, isVipZone, or remove: true.',
    ]);
  });

  it('refuses remove combined with other edits', () => {
    const rejected = reject(EditFocusedTableInput, { remove: true, label: 'T1' });
    expect(rejected.fieldErrors).toEqual(['remove: remove cannot be combined with other edits.']);
    expect(EditFocusedTableInput.safeParse({ remove: true }).success).toBe(true);
    expect(EditFocusedTableInput.safeParse({ label: ' New name ' }).success).toBe(true);
  });

  it('refuses a pairing rule between an attendee and themselves', () => {
    const schema = DefinePairingRuleInput(knownIds);
    const rejected = reject(schema, {
      type: 'keep_apart',
      attendeeIdA: 'att_01',
      attendeeIdB: 'att_01',
      reason: 'Rivals',
    });
    expect(rejected.fieldErrors).toEqual([
      'attendeeIdB: attendeeIdB must differ from attendeeIdA.',
    ]);
  });

  it('refuses a pairing rule with an unknown attendee id', () => {
    const schema = DefinePairingRuleInput(knownIds);
    const rejected = reject(schema, {
      type: 'seat_together',
      attendeeIdA: 'att_01',
      attendeeIdB: 'att_99',
      reason: 'Co-authors',
    });
    expect(rejected.fieldErrors).toEqual([
      'attendeeIdB: Unknown attendee id "att_99". Use query_attendees to list valid ids.',
    ]);
  });

  it('reads the roster at validation time', () => {
    const ids = new Set<string>();
    const schema = DefinePairingRuleInput(() => ids);
    const input = {
      type: 'seat_together',
      attendeeIdA: 'att_01',
      attendeeIdB: 'att_02',
      reason: 'Co-authors',
    };
    expect(schema.safeParse(input).success).toBe(false);
    ids.add('att_01').add('att_02');
    expect(schema.safeParse(input).success).toBe(true);
  });

  it('describes string and array bounds with the same range wording', () => {
    const rejected = reject(EnrollAttendeePayload, {
      ...catalogEntry('enroll_attendee').example,
      firstName: 'A',
      tags: [],
    });
    expect(rejected.fieldErrors).toEqual([
      'firstName: must be between 2 and 40.',
      'tags: must be between 1 and 8.',
    ]);
  });

  it('writes nested paths with brackets for array items', () => {
    const rejected = reject(EnrollAttendeePayload, {
      ...catalogEntry('enroll_attendee').example,
      tags: ['ok', 7],
    });
    expect(rejected.fieldErrors).toEqual(['tags[1]: expected string, received number.']);
  });

  it('keeps at most 8 field errors but counts every problem', () => {
    const rejected = reject(AddFloorTableInput, {
      label: 1,
      shape: 1,
      x: 'a',
      y: 'a',
      widthMeters: 'a',
      heightMeters: 'a',
      capacity: 'a',
      isVipZone: 'a',
      injected: 1,
    });
    expect(rejected.fieldErrors).toHaveLength(8);
    expect(rejected.message).toBe('Input rejected by VenueGrid validation (9 problems).');
  });

  it('formats null and array values by what they are', () => {
    expect(reject(RepositionTableInput, { tableId: null, x: 1, y: 1 }).fieldErrors).toEqual([
      'tableId: expected string, received null.',
    ]);
    expect(reject(RepositionTableInput, { tableId: ['t'], x: 1, y: 1 }).fieldErrors).toEqual([
      'tableId: expected string, received array.',
    ]);
  });
});

describe('output schemas', () => {
  const samples: Record<GuardedToolName, unknown> = {
    inspect_venue_state: {
      currentView: 'studio',
      policy: { tier: 'floor_and_attendees', isActive: true, remainingSeconds: 899 },
      venue: { widthMeters: 20, heightMeters: 14, minWalkwayMeters: 1.2 },
      tables: [
        {
          id: 'table_1',
          label: 'T1',
          x: 4,
          y: 4,
          widthMeters: 2.4,
          heightMeters: 2.4,
          capacity: 8,
          occupied: 3,
          isVipZone: true,
          pinned: false,
        },
      ],
      unassignedCount: 3,
      issueCount: 4,
    },
    check_layout_rules: {
      isClear: false,
      issueCount: 1,
      summary: '1 issue.',
      issues: [
        {
          code: 'TABLE_OVERLAP',
          severity: 'error',
          entityIds: ['table_1'],
          message: 'm',
          suggestedFix: 'f',
        },
      ],
    },
    switch_studio_view: { activeView: 'attendees', availableRouteTools: ['query_attendees'] },
    reposition_table: {
      success: true,
      message: 'Moved.',
      table: { id: 'table_5', x: 15.2, y: 7.8 },
      remainingIssues: 0,
    },
    add_floor_table: {
      success: true,
      createdTableId: 'table_9',
      message: 'Added.',
      spatialWarnings: [],
    },
    seat_attendee: { success: true, message: 'Seated.', triggeredIssues: [] },
    propose_auto_seating: { status: 'approved', appliedCount: 3, summary: 'Seated 3 attendees.' },
    reset_venue_layout: { status: 'declined', message: 'Declined.' },
    edit_focused_table: {
      success: true,
      tableId: 'table_1',
      status: 'updated',
      message: 'Updated.',
    },
    query_attendees: {
      totalCount: 1,
      returnedCount: 1,
      attendees: [
        {
          id: 'att_01',
          fullName: 'Maya Lin',
          company: 'Acme',
          isVip: true,
          dietaryOption: 'none',
          tableId: null,
          pinned: false,
        },
      ],
    },
    define_pairing_rule: {
      success: true,
      ruleId: 'rule_04',
      immediateConflict: null,
      message: 'Created.',
    },
  };
  const names = Object.keys(TOOL_OUTPUT_SCHEMAS) as GuardedToolName[];

  it('covers the 11 guarded tools and not the Signal Form tool', () => {
    expect(names).toHaveLength(11);
    expect(names).not.toContain('enroll_attendee');
  });

  it.each(names)(
    '%s accepts its sample, rejects extra and missing fields, and publishes a strict object',
    (name) => {
      const schema = TOOL_OUTPUT_SCHEMAS[name];
      expect(schema.safeParse(samples[name]).success).toBe(true);
      expect(schema.safeParse({ ...(samples[name] as object), extra: 1 }).success).toBe(false);
      expect(schema.safeParse({}).success).toBe(false);

      const json = toToolJsonSchema(schema, 'output');
      expect(json['type']).toBe('object');
      expect(json['additionalProperties']).toBe(false);
      expect(Array.isArray(json['required'])).toBe(true);
    },
  );

  it('lets inspect_venue_state carry omittedTableCount and the cancelled statuses', () => {
    const inspect = TOOL_OUTPUT_SCHEMAS.inspect_venue_state;
    expect(
      inspect.safeParse({ ...(samples.inspect_venue_state as object), omittedTableCount: 2 })
        .success,
    ).toBe(true);
    expect(
      TOOL_OUTPUT_SCHEMAS.propose_auto_seating.safeParse({
        status: 'cancelled',
        appliedCount: 0,
        summary: 's',
      }).success,
    ).toBe(true);
    expect(
      TOOL_OUTPUT_SCHEMAS.edit_focused_table.safeParse({
        success: false,
        tableId: 't',
        status: 'cancelled',
        message: 'm',
      }).success,
    ).toBe(true);
  });
});

describe('GuardRejectionSchema', () => {
  const rejection = {
    ok: false,
    outcome: 'POLICY_BLOCKED',
    message:
      '"reposition_table" requires the Floor & Attendees session policy, but the active policy is Observe Only.',
    fieldErrors: [],
    requiredTier: 'floor_and_attendees',
    retryHint:
      'Ask the organizer to grant Floor & Attendees access in Access Controls, then retry.',
  };

  it('accepts the D7 envelope', () => {
    expect(GuardRejectionSchema.safeParse(rejection).success).toBe(true);
    expect(
      GuardRejectionSchema.safeParse({
        ...rejection,
        outcome: 'VALIDATION_ERROR',
        requiredTier: null,
      }).success,
    ).toBe(true);
  });

  it('enforces the length caps and the strict shape', () => {
    expect(GuardRejectionSchema.safeParse({ ...rejection, message: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(
      GuardRejectionSchema.safeParse({ ...rejection, retryHint: 'x'.repeat(161) }).success,
    ).toBe(false);
    expect(
      GuardRejectionSchema.safeParse({ ...rejection, fieldErrors: Array(9).fill('a: b') }).success,
    ).toBe(false);
    expect(GuardRejectionSchema.safeParse({ ...rejection, ok: true }).success).toBe(false);
    expect(GuardRejectionSchema.safeParse({ ...rejection, stack: 'at x' }).success).toBe(false);
  });
});
