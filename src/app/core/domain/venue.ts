/** Room dimensions and clearance rules, all in meters. */
export interface VenueDimensions {
  widthMeters: number;
  heightMeters: number;
  minWalkwayMeters: number;
  entranceClearanceMeters: number;
}

export type TableShape = 'round' | 'rectangular';

/** Origin (0,0) is the north-west interior corner; x grows east, y grows south. */
export interface Point2D {
  x: number;
  y: number;
}

export interface TableNode {
  id: string;
  label: string;
  shape: TableShape;
  /** Center X in meters. */
  x: number;
  /** Center Y in meters. */
  y: number;
  /** Diameter if round; width if rectangular. */
  widthMeters: number;
  /** Diameter if round; depth if rectangular. */
  heightMeters: number;
  capacity: number;
  isVipZone: boolean;
  /** Hard lock: agents must not move, resize, edit or delete a pinned table. */
  pinned: boolean;
}

export type FixtureKind = 'stage' | 'entrance' | 'bar' | 'pillar';

export interface FixtureNode {
  id: string;
  kind: FixtureKind;
  label: string;
  x: number;
  y: number;
  widthMeters: number;
  heightMeters: number;
}

export type RuleViolationCode =
  | 'OUT_OF_BOUNDS'
  | 'TABLE_OVERLAP'
  | 'INSUFFICIENT_WALKWAY'
  | 'FIXTURE_COLLISION'
  | 'OVER_CAPACITY'
  | 'VIP_OUTSIDE_VIP_ZONE'
  | 'SEAT_TOGETHER_BROKEN'
  | 'KEEP_APART_BROKEN';

/** Machine-applicable version of `suggestedFix`; used by the UI only, never sent to agents. */
export type QuickFix =
  | { kind: 'move_table'; tableId: string; x: number; y: number }
  | { kind: 'seat_attendee'; attendeeId: string; tableId: string };

export interface RuleViolation {
  id: string;
  code: RuleViolationCode;
  severity: 'error' | 'warning';
  entityIds: string[];
  message: string;
  suggestedFix: string;
  quickFix?: QuickFix;
}

export const MAX_TABLES = 12;
export const TABLE_SIZE = { min: 1.2, max: 4.0 } as const;
export const CAPACITY = { min: 2, max: 16 } as const;
