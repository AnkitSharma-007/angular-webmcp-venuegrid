export const VG_TOOL_NAMES = [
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

export type VgToolName = (typeof VG_TOOL_NAMES)[number];

export type ToolScopeKind = 'APP' | 'ROUTE' | 'EPHEMERAL' | 'SIGNAL_FORM' | 'UNKNOWN';

export interface RegisteredToolMeta {
  name: string;
  description: string;
  scope: ToolScopeKind;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown> | null;
  annotations: Record<string, unknown>;
  tags: string[];
  registeredAt: number;
}

/** A short-lived marker that tells the canvas which tables an agent tool just touched. */
export interface CanvasActivityPulse {
  id: string;
  toolName: string;
  tableIds: string[];
  summary: string;
  startedAt: number;
  expiresAt: number;
}
