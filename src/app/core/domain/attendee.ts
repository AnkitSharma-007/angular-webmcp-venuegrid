export const DIETARY_OPTIONS = [
  'none',
  'vegetarian',
  'vegan',
  'gluten-free',
  'halal',
  'kosher',
] as const;

export type DietaryOption = (typeof DIETARY_OPTIONS)[number];

export interface Attendee {
  id: string;
  firstName: string;
  lastName: string;
  company: string;
  role: string;
  isVip: boolean;
  dietaryOption: DietaryOption;
  tags: string[];
  tableId: string | null;
  /** Hard lock: agents must not reassign or unassign a pinned attendee. */
  pinned: boolean;
}

export type PairingRuleType = 'seat_together' | 'keep_apart';

export interface PairingRule {
  id: string;
  type: PairingRuleType;
  attendeeIds: [string, string];
  reason: string;
}

export function fullName(a: Pick<Attendee, 'firstName' | 'lastName'>): string {
  return `${a.firstName} ${a.lastName}`.trim();
}
