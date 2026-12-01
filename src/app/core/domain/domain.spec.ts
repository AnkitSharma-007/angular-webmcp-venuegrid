import { DIETARY_OPTIONS } from './attendee';
import { isRecord, plural, round1, shortLabel } from './format';
import { POLICY_TIERS, policyStatus, TIER_LABEL, TIER_RANK } from './access-policy';
import {
  AttendeeSchema,
  AuditRecordSchema,
  FixtureNodeSchema,
  PairingRuleSchema,
  SessionPolicySchema,
  TableNodeSchema,
  VenueSchema,
} from './persisted-state';
import { VG_TOOL_NAMES } from './tool-registry';
import { CAPACITY, MAX_TABLES, TABLE_SIZE } from './venue';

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
];

describe('tool registry names', () => {
  it('equals the frozen set of 12 names', () => {
    expect([...VG_TOOL_NAMES].sort()).toEqual([...FROZEN_TOOL_NAMES].sort());
  });

  it('has 12 unique entries', () => {
    expect(VG_TOOL_NAMES).toHaveLength(12);
    expect(new Set(VG_TOOL_NAMES).size).toBe(12);
  });

  it('keeps every name within the 30-character budget and snake_case', () => {
    for (const name of VG_TOOL_NAMES) {
      expect(name).toMatch(/^[a-z][a-z0-9_]{0,29}$/);
    }
  });
});

describe('access policy tiers', () => {
  it('ranks tiers 0 < 1 < 2 < 3 in tuple order', () => {
    const ranks = POLICY_TIERS.map((tier) => TIER_RANK[tier]);
    expect(ranks).toEqual([0, 1, 2, 3]);
  });

  it('labels every tier', () => {
    expect(POLICY_TIERS.map((tier) => TIER_LABEL[tier])).toEqual([
      'Observe Only',
      'Attendees Unlocked',
      'Floor & Attendees',
      'Full Supervised',
    ]);
  });
});

describe('venue constants', () => {
  it('exposes the documented limits', () => {
    expect(MAX_TABLES).toBe(12);
    expect(TABLE_SIZE).toEqual({ min: 1.2, max: 4.0 });
    expect(CAPACITY).toEqual({ min: 2, max: 16 });
  });
});

describe('persisted-state schemas', () => {
  const table = {
    id: 'table_1',
    label: 'T1',
    shape: 'round',
    x: 7,
    y: 4.4,
    widthMeters: 2.2,
    heightMeters: 2.2,
    capacity: 6,
    isVipZone: true,
    pinned: true,
  };
  const fixture = {
    id: 'stage_main',
    kind: 'stage',
    label: 'Keynote Stage',
    x: 10,
    y: 1.1,
    widthMeters: 9,
    heightMeters: 1.8,
  };
  const venue = {
    widthMeters: 20,
    heightMeters: 14,
    minWalkwayMeters: 1.2,
    entranceClearanceMeters: 1.5,
  };
  const attendee = {
    id: 'att_01',
    firstName: 'Amara',
    lastName: 'Okafor',
    company: 'Lumen Labs',
    role: 'Keynote Speaker',
    isVip: true,
    dietaryOption: 'none',
    tags: ['Speaker'],
    tableId: 'table_1',
    pinned: true,
  };
  const rule = {
    id: 'rule_01',
    type: 'keep_apart',
    attendeeIds: ['att_04', 'att_09'],
    reason: 'Competing founders',
  };
  const policy = {
    tier: 'floor_and_attendees',
    grantedAt: 1000,
    expiresAt: null,
    revoked: false,
  };
  const audit = {
    id: 'audit_1',
    timestamp: 1000,
    toolName: 'check_layout_rules',
    source: 'external_agent',
    args: {},
    outcome: 'SUCCESS',
    durationMs: 1.2,
    summary: 'ok',
  };

  const cases = [
    ['TableNodeSchema', TableNodeSchema, table],
    ['FixtureNodeSchema', FixtureNodeSchema, fixture],
    ['VenueSchema', VenueSchema, venue],
    ['AttendeeSchema', AttendeeSchema, attendee],
    ['PairingRuleSchema', PairingRuleSchema, rule],
    ['SessionPolicySchema', SessionPolicySchema, policy],
    ['AuditRecordSchema', AuditRecordSchema, audit],
  ] as const;

  it.each(cases)('%s accepts a valid value', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
  });

  it.each(cases)('%s rejects unknown keys', (_name, schema, value) => {
    expect(schema.safeParse({ ...value, injected: true }).success).toBe(false);
  });

  it('rejects out-of-range table sizes and capacities', () => {
    expect(TableNodeSchema.safeParse({ ...table, widthMeters: 25 }).success).toBe(false);
    expect(TableNodeSchema.safeParse({ ...table, capacity: 1 }).success).toBe(false);
    expect(TableNodeSchema.safeParse({ ...table, capacity: 5.5 }).success).toBe(false);
  });

  it('rejects an unknown dietary option', () => {
    expect(DIETARY_OPTIONS).toContain('halal');
    expect(AttendeeSchema.safeParse({ ...attendee, dietaryOption: 'paleo' }).success).toBe(false);
  });
});

describe('format helpers', () => {
  it('shortLabel keeps the table code before the separator', () => {
    expect(shortLabel({ label: 'T5 · Sponsors' })).toBe('T5');
    expect(shortLabel({ label: 'T12' })).toBe('T12');
  });

  it('plural includes the count and adds an s unless the count is 1', () => {
    expect(plural(1, 'guest')).toBe('1 guest');
    expect(plural(0, 'guest')).toBe('0 guests');
    expect(plural(3, 'unpinned table')).toBe('3 unpinned tables');
  });

  it('round1 rounds to one decimal place', () => {
    expect(round1(12.34)).toBe(12.3);
    expect(round1(12.35)).toBe(12.4);
  });

  it('isRecord accepts plain objects only', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('x')).toBe(false);
  });
});

describe('policyStatus', () => {
  const policy = {
    tier: 'full_supervised' as const,
    grantedAt: 0,
    expiresAt: 10_000,
    revoked: false,
  };

  it('is active with the granted tier before expiresAt', () => {
    expect(policyStatus(policy, 8_500)).toEqual({
      tier: 'full_supervised',
      isActive: true,
      expired: false,
      remainingSeconds: 2,
    });
  });

  it('drops to observe_only at expiresAt', () => {
    expect(policyStatus(policy, 10_000)).toEqual({
      tier: 'observe_only',
      isActive: false,
      expired: true,
      remainingSeconds: 0,
    });
  });

  it('drops to observe_only when revoked, and reports no countdown without an expiry', () => {
    expect(policyStatus({ ...policy, expiresAt: null, revoked: true }, 0)).toEqual({
      tier: 'observe_only',
      isActive: false,
      expired: false,
      remainingSeconds: null,
    });
  });
});
