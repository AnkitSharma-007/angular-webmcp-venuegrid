import { inject, provideExperimentalWebMcpTools, type WebMcpToolDescriptor } from '@angular/core';
import { Router } from '@angular/router';
import type { z } from 'zod';
import type { RuleViolation } from '../domain/venue';
import { AccessControlStore } from '../state/access-control-store';
import { AttendeeStore } from '../state/attendee-store';
import { CLOCK } from '../state/clock';
import { FloorPlanStore } from '../state/floor-plan-store';
import { LayoutAnalysis } from '../state/layout-analysis';
import { defineVgTool } from './define-tool';
import { routeToolsFor, toolAnnotations } from './tool-catalog';
import { OUTPUT_BUDGET, type VgToolSpec } from './tool-guard';
import {
  CheckLayoutRulesInput,
  CheckLayoutRulesOutput,
  InspectVenueStateInput,
  InspectVenueStateOutput,
  STUDIO_VIEWS,
  SwitchStudioViewInput,
  SwitchStudioViewOutput,
  type StudioView,
} from './tool-schemas';
import { WebMcpBridge } from './webmcp-bridge';
import { WEBMCP_RUNTIME } from './webmcp-runtime';

/** How long `switch_studio_view` waits for the new view's tools to register (R7.5). */
export const VIEW_SETTLE_TIMEOUT_MS = 1_500;

type VenueState = z.infer<typeof InspectVenueStateOutput>;
type LayoutReport = z.infer<typeof CheckLayoutRulesOutput>;

/** The view the router is showing, from the first URL segment. */
function currentViewOf(router: Router): StudioView | 'unknown' {
  const [segment] = router.url.split(/[?#]/)[0].split('/').filter(Boolean);
  return STUDIO_VIEWS.find((view) => view === segment) ?? 'unknown';
}

/** Whole seconds left on an active grant (rounded up), `null` when it never expires, `0` once it has ended. */
function secondsLeft(isActive: boolean, expiresAt: number | null, now: number): number | null {
  if (!isActive) return 0;
  return expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/** Too many tables for the budget: keep the first ones and say how many were left out. */
function fitVenueState(out: VenueState): VenueState {
  for (let kept = out.tables.length - 1; kept >= 0; kept -= 1) {
    const candidate: VenueState = {
      ...out,
      tables: out.tables.slice(0, kept),
      omittedTableCount: out.tables.length - kept,
    };
    if (JSON.stringify(candidate).length <= OUTPUT_BUDGET) return candidate;
  }
  return { ...out, tables: [], omittedTableCount: out.tables.length };
}

/** What an agent sees of an issue: the engine's `id` and `quickFix` stay in the app (D23). */
function toIssueSummary(violation: RuleViolation): LayoutReport['issues'][number] {
  const { code, severity, entityIds, message, suggestedFix } = violation;
  return { code, severity, entityIds: [...entityIds], message, suggestedFix };
}

/** Too many issues for the budget: drop warnings first, then errors, always from the end. */
function fitLayoutReport(out: LayoutReport): LayoutReport {
  const total = out.issues.length;
  const positions = out.issues.map((_, index) => index);
  const dropOrder = [
    ...positions.filter((index) => out.issues[index].severity === 'warning').reverse(),
    ...positions.filter((index) => out.issues[index].severity === 'error').reverse(),
  ];
  const dropped = new Set<number>();
  const withDropped = (): LayoutReport => {
    const issues = out.issues.filter((_, index) => !dropped.has(index));
    return {
      ...out,
      issues,
      summary: `${out.summary} Showing ${issues.length} of ${total}; call again with severity "error".`,
    };
  };
  for (const index of dropOrder) {
    dropped.add(index);
    const candidate = withDropped();
    if (JSON.stringify(candidate).length <= OUTPUT_BUDGET) return candidate;
  }
  return withDropped();
}

const INSPECT_VENUE_STATE: VgToolSpec<z.infer<typeof InspectVenueStateInput>, VenueState> = {
  name: 'inspect_venue_state',
  description:
    'Returns a compact snapshot of the VenueGrid floor plan: current view, session policy and remaining time, venue size, every table with position, size, capacity, occupancy, VIP zone and pinned flag, plus unassigned attendee and rule issue counts. Call this first to ground layout or seating decisions.',
  minTier: 'observe_only',
  input: () => InspectVenueStateInput,
  output: InspectVenueStateOutput,
  annotations: toolAnnotations('inspect_venue_state'),
  fitToBudget: fitVenueState,
  handler: () => {
    const floorPlan = inject(FloorPlanStore);
    const roster = inject(AttendeeStore);
    const analysis = inject(LayoutAnalysis);
    const acl = inject(AccessControlStore);
    const router = inject(Router);
    const clock = inject(CLOCK);

    // The grant is read against the clock, not the ticking display signal, so a call made right
    // after expiry already sees the ended grant (D14). One reading keeps the fields consistent.
    const policy = acl.policy();
    const now = clock.now();
    const isActive = !policy.revoked && !(policy.expiresAt !== null && now >= policy.expiresAt);
    const venue = floorPlan.venue();
    const occupancy = roster.occupancy();

    return {
      currentView: currentViewOf(router),
      policy: {
        // An ended grant leaves only read access, whatever tier it once had.
        tier: isActive ? policy.tier : 'observe_only',
        isActive,
        remainingSeconds: secondsLeft(isActive, policy.expiresAt, now),
      },
      venue: {
        widthMeters: venue.widthMeters,
        heightMeters: venue.heightMeters,
        minWalkwayMeters: venue.minWalkwayMeters,
      },
      tables: floorPlan.tables().map((table) => ({
        id: table.id,
        label: table.label,
        x: table.x,
        y: table.y,
        widthMeters: table.widthMeters,
        heightMeters: table.heightMeters,
        capacity: table.capacity,
        occupied: occupancy.get(table.id)?.length ?? 0,
        isVipZone: table.isVipZone,
        pinned: table.pinned,
      })),
      unassignedCount: roster.unassigned().length,
      issueCount: analysis.issueCount(),
    };
  },
};

const CHECK_LAYOUT_RULES: VgToolSpec<z.infer<typeof CheckLayoutRulesInput>, LayoutReport> = {
  name: 'check_layout_rules',
  description:
    "Evaluates the live floor plan against VenueGrid's deterministic rules: bounds, table overlap, 1.20m walkways, fixture and entrance clearance, capacity, VIP zones and pairing rules. Each issue includes a metric explanation and a concrete suggestedFix. Call it after every change to confirm the layout is clear.",
  minTier: 'observe_only',
  input: () => CheckLayoutRulesInput,
  output: CheckLayoutRulesOutput,
  annotations: toolAnnotations('check_layout_rules'),
  fitToBudget: fitLayoutReport,
  handler: ({ severity }) => {
    const analysis = inject(LayoutAnalysis);
    const wanted = severity ?? 'all';
    const issues = analysis
      .issues()
      .filter((violation) => wanted === 'all' || violation.severity === wanted);
    return {
      // `isClear` and `summary` describe the whole layout, so asking for one severity can never
      // make a layout with other problems look clear. `issueCount` and `issues` follow the filter.
      isClear: analysis.isClear(),
      issueCount: issues.length,
      summary: analysis.summary(),
      issues: issues.map(toIssueSummary),
    };
  },
};

const SWITCH_STUDIO_VIEW: VgToolSpec<
  z.infer<typeof SwitchStudioViewInput>,
  z.infer<typeof SwitchStudioViewOutput>
> = {
  name: 'switch_studio_view',
  description:
    "Opens the studio, attendees or controls view of VenueGrid Studio and resolves once that view's tools are registered. Use it before calling a tool that belongs to another view; the result lists the tools now available.",
  minTier: 'observe_only',
  input: () => SwitchStudioViewInput,
  output: SwitchStudioViewOutput,
  annotations: toolAnnotations('switch_studio_view'),
  handler: async ({ view }) => {
    const router = inject(Router);
    const bridge = inject(WebMcpBridge);
    const context = inject(WEBMCP_RUNTIME).context;

    const wanted = routeToolsFor(view);
    // Navigate, then wait for the view's tools. The same promise goes to the browser when it can
    // hold an agent's tool listing back (Chrome 160+), so the agent never sees a half-ready view.
    const navigated = router.navigate(['/', view]).catch(() => false);
    const settled = navigated.then(async (arrived) => {
      if (arrived) await bridge.waitForTools(wanted, { timeoutMs: VIEW_SETTLE_TIMEOUT_MS });
      return arrived;
    });
    context?.waitForToolsUntil?.(settled);

    const arrived = await settled;
    // A blocked navigation leaves the user where they were; report that rather than the request.
    const activeView = arrived
      ? view
      : (STUDIO_VIEWS.find((candidate) => candidate === currentViewOf(router)) ?? view);
    const registered = new Set(bridge.tools().map((tool) => tool.name));
    return {
      activeView,
      availableRouteTools: routeToolsFor(activeView).filter((name) => registered.has(name)),
    };
  },
};

/** The three tools that exist in every view. They only read, except for opening a view. */
export const APP_TOOLS: WebMcpToolDescriptor[] = [
  defineVgTool(INSPECT_VENUE_STATE),
  defineVgTool(CHECK_LAYOUT_RULES),
  defineVgTool(SWITCH_STUDIO_VIEW),
];

export function provideAppWebMcpTools() {
  return provideExperimentalWebMcpTools(APP_TOOLS);
}
