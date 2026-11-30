import type { SessionPolicy } from '../domain/access-policy';
import type { Attendee, DietaryOption, PairingRule } from '../domain/attendee';
import type { FixtureNode, TableNode, VenueDimensions } from '../domain/venue';

export const SEED_SCENARIO_NAME = 'Summit Gala 2026';

/** The default first-launch session lasts 15 minutes. */
export const DEFAULT_POLICY_DURATION_MS = 15 * 60_000;

export interface SeedScenario {
  venue: VenueDimensions;
  fixtures: FixtureNode[];
  tables: TableNode[];
  attendees: Attendee[];
  rules: PairingRule[];
  policy: SessionPolicy;
}

type AttendeeRow = readonly [
  id: string,
  firstName: string,
  lastName: string,
  company: string,
  role: string,
  isVip: boolean,
  dietaryOption: DietaryOption,
  tags: readonly string[],
  tableId: string | null,
  pinned: boolean,
];

const ATTENDEE_ROWS: readonly AttendeeRow[] = [
  ['att_01', 'Amara', 'Okafor', 'Lumen Labs', 'Keynote Speaker', true, 'none', ['Speaker', 'Keynote'], 'table_1', true],
  ['att_02', 'Kenji', 'Watanabe', 'Kairo Robotics', 'Keynote Speaker', true, 'vegetarian', ['Speaker', 'Robotics'], 'table_1', true],
  ['att_03', 'Sofia', 'Marquez', 'Meridian Health', 'Panel Host', true, 'none', ['Speaker', 'Panel Host'], 'table_1', true],
  ['att_04', 'Priya', 'Nair', 'Quillstone AI', 'Founder & CEO', true, 'none', ['Founder'], 'table_2', false],
  ['att_05', 'Daniel', 'Brooks', 'Halcyon Events', 'Speaker Liaison', false, 'halal', ['Production'], 'table_1', false],
  ['att_06', 'Lena', 'Fischer', 'Halcyon Events', 'Stage Producer', false, 'none', ['Production'], 'table_1', false],
  ['att_07', 'Omar', 'Haddad', 'Lumen Labs', 'Keynote Guest', false, 'none', ['Guest'], 'table_1', false],
  ['att_08', 'Grace', 'Liu', 'Halcyon Events', 'AV Director', false, 'kosher', ['Production', 'AV'], 'table_1', false],
  ['att_09', 'Rohan', 'Mehta', 'Vantafold', 'Founder', false, 'none', ['Founder'], 'table_2', false],
  ['att_10', 'Isabelle', 'Laurent', 'Cedar Ridge Ventures', 'Partner', true, 'vegetarian', ['Investor'], 'table_2', false],
  ['att_11', 'Tomás', 'Rivera', 'Cedar Ridge Ventures', 'Investor Relations', false, 'none', ['Investor'], 'table_2', false],
  ['att_12', 'Hannah', 'Kim', 'Kairo Robotics', 'Staff Engineer', false, 'none', ['Engineering'], 'table_3', false],
  ['att_13', 'Arjun', 'Patel', 'Quillstone AI', 'Platform Lead', false, 'gluten-free', ['Engineering'], 'table_3', false],
  ['att_14', 'Elena', 'Vance', 'Meridian Health', 'Principal Engineer', false, 'none', ['Engineering', 'Author'], 'table_3', false],
  ['att_15', 'Marcus', 'Chen', 'Meridian Health', 'Research Engineer', false, 'vegetarian', ['Engineering', 'Author'], 'table_4', false],
  ['att_16', 'Chloe', 'Martin', 'Lumen Labs', 'Product Designer', false, 'none', ['Design'], 'table_4', false],
  ['att_17', 'Samuel', 'Osei', 'Vantafold', 'Design Director', false, 'none', ['Design'], 'table_4', false],
  ['att_18', 'Yuki', 'Tanaka', 'Kairo Robotics', 'Partnerships Lead', false, 'none', ['Partner'], 'table_5', false],
  ['att_19', 'Fatima', 'Zahra', 'Cedar Ridge Ventures', 'Alliances Manager', false, 'gluten-free', ['Partner'], 'table_5', false],
  ['att_20', 'Noah', 'Williams', 'The Signal Ledger', 'Tech Journalist', false, 'vegan', ['Press'], 'table_6', false],
  ['att_21', 'Ava', 'Thompson', 'The Signal Ledger', 'Podcast Host', false, 'none', ['Press', 'Podcast'], 'table_6', false],
  ['att_22', 'Maya', 'Lin', 'Halden Architecture', 'Closing Speaker', true, 'vegan', ['Speaker', 'Architecture'], null, false],
  ['att_23', 'Lucas', 'Silva', 'Quillstone AI', 'Developer Advocate', false, 'gluten-free', ['Developer Relations'], null, false],
  ['att_24', 'Zara', 'Ahmed', 'The Signal Ledger', 'Community Manager', false, 'halal', ['Community'], null, false],
];

/**
 * The Summit Gala 2026 demo data (exact values from the seed contract). Every call builds fresh
 * objects, so callers can mutate the result without affecting the next call.
 */
export function createSeedScenario(now: number): SeedScenario {
  return {
    venue: { widthMeters: 20, heightMeters: 14, minWalkwayMeters: 1.2, entranceClearanceMeters: 1.5 },
    fixtures: [
      { id: 'stage_main', kind: 'stage', label: 'Keynote Stage', x: 10, y: 1.1, widthMeters: 9, heightMeters: 1.8 },
      { id: 'bar_west', kind: 'bar', label: 'Lounge Bar', x: 1, y: 7, widthMeters: 1.6, heightMeters: 5 },
      { id: 'entrance_south', kind: 'entrance', label: 'Grand Entrance', x: 10, y: 13.5, widthMeters: 3.6, heightMeters: 0.8 },
      { id: 'pillar_east', kind: 'pillar', label: 'Structural Column', x: 18.6, y: 7, widthMeters: 0.8, heightMeters: 0.8 },
    ],
    tables: [
      { id: 'table_1', label: 'T1 · Keynote VIP', shape: 'round', x: 7, y: 4.4, widthMeters: 2.2, heightMeters: 2.2, capacity: 6, isVipZone: true, pinned: true },
      { id: 'table_2', label: 'T2 · Founders VIP', shape: 'round', x: 13, y: 4.4, widthMeters: 2.2, heightMeters: 2.2, capacity: 6, isVipZone: true, pinned: false },
      { id: 'table_3', label: 'T3 · Platform Eng', shape: 'rectangular', x: 6.5, y: 7.8, widthMeters: 3, heightMeters: 1.6, capacity: 6, isVipZone: false, pinned: false },
      { id: 'table_4', label: 'T4 · Product Craft', shape: 'rectangular', x: 11.5, y: 7.8, widthMeters: 3, heightMeters: 1.6, capacity: 6, isVipZone: false, pinned: false },
      { id: 'table_5', label: 'T5 · Partner Showcase', shape: 'round', x: 14.65, y: 7.8, widthMeters: 2, heightMeters: 2, capacity: 6, isVipZone: false, pinned: false },
      { id: 'table_6', label: 'T6 · Press & Community', shape: 'round', x: 4.5, y: 11, widthMeters: 2, heightMeters: 2, capacity: 6, isVipZone: false, pinned: false },
    ],
    attendees: ATTENDEE_ROWS.map(
      ([id, firstName, lastName, company, role, isVip, dietaryOption, tags, tableId, pinned]) => ({
        id,
        firstName,
        lastName,
        company,
        role,
        isVip,
        dietaryOption,
        tags: [...tags],
        tableId,
        pinned,
      }),
    ),
    rules: [
      { id: 'rule_01', type: 'keep_apart', attendeeIds: ['att_04', 'att_09'], reason: 'Competing founders' },
      { id: 'rule_02', type: 'seat_together', attendeeIds: ['att_14', 'att_15'], reason: 'Co-authors' },
      { id: 'rule_03', type: 'seat_together', attendeeIds: ['att_20', 'att_21'], reason: 'Podcast co-hosts' },
    ],
    policy: {
      tier: 'floor_and_attendees',
      grantedAt: now,
      expiresAt: now + DEFAULT_POLICY_DURATION_MS,
      revoked: false,
    },
  };
}
