import { Injector, inject, runInInjectionContext, type WebMcpToolDescriptor } from '@angular/core';
import type { z } from 'zod';
import { TIER_LABEL, type AuditOutcome, type PolicyTier } from '../domain/access-policy';
import { AccessControlStore, type ApprovalRequestInput } from '../state/access-control-store';
import { ActivityPulseStore } from '../state/activity-pulse-store';
import { CLOCK, ID_FACTORY } from '../state/clock';
import { VG_INVOCATION_SOURCE } from './tool-catalog';
import {
  formatZodIssues,
  MAX_REJECTION_MESSAGE,
  MAX_RETRY_HINT,
  type GuardRejection,
} from './tool-schemas';

/** Largest tool result, in characters of JSON, that an agent receives. */
export const OUTPUT_BUDGET = 1_500;
export const AUDIT_STRING_MAX = 200;
export const AUDIT_PREVIEW_MAX = 400;

/** Who made the call, as the Activity timeline and `StudioCommands` see it. */
export type ToolActor = 'agent' | 'simulator';
export type ToolSource = 'external_agent' | 'dev_simulator';

export interface ToolContext {
  /** Pass this to every `StudioCommands` call so undo and the timeline name the right actor. */
  actor: ToolActor;
  source: ToolSource;
  /** Aborts when the caller gives up or the tool is unregistered (for example on route exit). */
  signal: AbortSignal | undefined;
  traceId: string;
}

/** What Angular hands `execute` as its second argument, plus the symbol keys the app adds. */
export interface GuardClient {
  signal?: AbortSignal;
  [key: symbol]: unknown;
}

/** The text and items the organizer sees; the guard adds tool name, tier and trace id. */
export type ApprovalSpec = Omit<ApprovalRequestInput, 'toolName' | 'traceId' | 'minTier'>;

/**
 * What a tool's `approval` hook decides: ask the organizer (`ApprovalSpec`), skip the question and
 * answer straight away (`{ early }`, for example a no-op plan), or run without asking (`null`).
 */
export type ApprovalPlan<O> = ApprovalSpec | { early: O } | null;

export interface VgToolSpec<I = unknown, O = unknown> {
  name: string;
  description: string;
  minTier: PolicyTier;
  /** Built per call, so a schema can read live state (for example the current roster). */
  input: () => z.ZodType<I>;
  output: z.ZodType<O>;
  annotations: NonNullable<WebMcpToolDescriptor['annotations']>;
  /** Runs inside the injection context, before the handler. */
  approval?: (args: I, ctx: ToolContext) => ApprovalPlan<O>;
  /** Runs inside the injection context, also after an approval wait (D9). */
  handler: (args: I, ctx: ToolContext) => O | Promise<O>;
  /** Table ids to halo after a successful call. */
  pulse?: (args: I, out: O) => readonly string[];
  /** Toast text for the pulse. */
  toast?: (args: I, out: O) => string;
  /** Shrinks a result that is over the 1,500-character budget. */
  fitToBudget?: (out: O) => O;
  /** The result when the organizer declines (with their note). */
  declinedResult?: (note: string) => O;
  /** The result when the call is cancelled before it finishes. */
  cancelledResult?: () => O;
}

export type GuardedResult<O> = O | GuardRejection;

const round1 = (value: number): number => Math.round(value * 10) / 10;
const pad2 = (value: number): string => String(value).padStart(2, '0');

function clockTime(epochMs: number): string {
  const date = new Date(epochMs);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function rejection(
  outcome: GuardRejection['outcome'],
  message: string,
  retryHint: string,
  extra: { fieldErrors?: string[]; requiredTier?: PolicyTier | null } = {},
): GuardRejection {
  return {
    ok: false,
    outcome,
    message: message.slice(0, MAX_REJECTION_MESSAGE),
    fieldErrors: extra.fieldErrors ?? [],
    requiredTier: extra.requiredTier ?? null,
    retryHint: retryHint.slice(0, MAX_RETRY_HINT),
  };
}

const MAX_AUDIT_DEPTH = 4;
const MAX_AUDIT_ENTRIES = 30;
/** Values visited per call, so copying a huge payload stays cheap. */
const MAX_AUDIT_NODES = 200;
/** Largest audit copy of a call's arguments, in characters of JSON. */
export const AUDIT_ARGS_MAX = 2_000;

/**
 * A JSON-safe copy of what the caller sent: strings cut to 200 characters, nothing that cannot be
 * saved, and at most `MAX_AUDIT_NODES` values in all (`budget` counts them down).
 */
function jsonSafe(value: unknown, depth: number, budget: { nodes: number }): unknown {
  budget.nodes -= 1;
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
      return value.slice(0, AUDIT_STRING_MAX);
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'object': {
      if (depth >= MAX_AUDIT_DEPTH) return '[nested]';
      try {
        if (Array.isArray(value)) {
          const items: unknown[] = [];
          for (const item of value.slice(0, MAX_AUDIT_ENTRIES)) {
            if (budget.nodes <= 0) break;
            items.push(jsonSafe(item, depth + 1, budget) ?? null);
          }
          return items;
        }
        const copy: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value).slice(0, MAX_AUDIT_ENTRIES)) {
          if (budget.nodes <= 0) break;
          const safe = jsonSafe(item, depth + 1, budget);
          if (safe !== undefined) copy[key.slice(0, AUDIT_STRING_MAX)] = safe;
        }
        return copy;
      } catch {
        return '[unreadable]';
      }
    }
    default:
      return undefined;
  }
}

/**
 * A JSON-safe, size-limited copy of the call's arguments, as stored on an audit line. Its JSON is
 * never longer than `AUDIT_ARGS_MAX`; a larger copy is kept as `{ truncated: true, preview }`.
 */
export function auditArgs(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs === undefined || rawArgs === null) return {};
  const safe = jsonSafe(rawArgs, 0, { nodes: MAX_AUDIT_NODES });
  const args =
    typeof safe === 'object' && safe !== null && !Array.isArray(safe)
      ? (safe as Record<string, unknown>)
      : { value: safe };
  const text = JSON.stringify(args);
  if (text.length <= AUDIT_ARGS_MAX) return args;
  // Escaping can make the preview longer once it is saved, so cut until the saved form fits.
  let preview = text.slice(0, AUDIT_ARGS_MAX);
  for (;;) {
    const over = JSON.stringify({ truncated: true, preview }).length - AUDIT_ARGS_MAX;
    if (over <= 0) return { truncated: true, preview };
    preview = preview.slice(0, preview.length - over);
  }
}

function describeOutcome(toolName: string, out: unknown): string {
  const record = typeof out === 'object' && out !== null ? (out as Record<string, unknown>) : {};
  const text =
    typeof record['summary'] === 'string'
      ? record['summary']
      : typeof record['message'] === 'string'
        ? record['message']
        : `${toolName} completed.`;
  return (record['success'] === false ? `Refused: ${text}` : text).slice(0, MAX_REJECTION_MESSAGE);
}

/**
 * Builds the one function every tool runs through (R7.6): policy, then strict validation, then the
 * optional approval, then the handler, then output validation and budget, with an audit line and an
 * optional activity pulse. It returns the structured result, or a `GuardRejection` when the guard
 * itself stops the call. Domain refusals (`success: false`) are ordinary successes.
 *
 * Call the returned function in an injection context (Angular does this for `execute`). Every
 * dependency is resolved before the first `await`, and handlers re-enter that context (D9).
 */
export function createGuardedToolExecutor<I, O>(
  spec: VgToolSpec<I, O>,
): (rawArgs: unknown, client?: GuardClient) => Promise<GuardedResult<O>> {
  return (rawArgs, client) => {
    // Synchronous prelude: the injection context is only alive until the first `await`.
    const injector = inject(Injector);
    const acl = inject(AccessControlStore);
    const pulses = inject(ActivityPulseStore);
    const clock = inject(CLOCK);
    const ids = inject(ID_FACTORY);
    const startedAt = performance.now();
    const traceId = ids.next('trace');
    // Only the app's own symbol can select the simulator; any other value means an external agent.
    const source: ToolSource =
      client?.[VG_INVOCATION_SOURCE] === 'dev_simulator' ? 'dev_simulator' : 'external_agent';
    const ctx: ToolContext = {
      actor: source === 'dev_simulator' ? 'simulator' : 'agent',
      source,
      signal: client?.signal,
      traceId,
    };
    const args = auditArgs(rawArgs);

    let auditId: string | null = null;
    let approval: 'approved' | 'declined' | 'cancelled' | undefined;

    const writeAudit = (outcome: AuditOutcome, summary: string, resultPreview?: string): void => {
      const record = {
        toolName: spec.name,
        source,
        args,
        outcome,
        durationMs: round1(performance.now() - startedAt),
        summary,
        traceId,
        ...(approval ? { approval } : {}),
        ...(resultPreview !== undefined ? { resultPreview } : {}),
      };
      if (auditId === null) auditId = acl.recordAudit(record);
      else acl.updateAudit(auditId, record);
    };

    const policyBlocked = (): GuardRejection => {
      const policy = acl.policy();
      const effective = acl.effectiveTierNow();
      const expired = policy.expiresAt !== null && clock.now() >= policy.expiresAt;
      const note = policy.revoked
        ? ' (revoked)'
        : expired
          ? ` (expired at ${clockTime(policy.expiresAt as number)})`
          : '';
      const result = rejection(
        'POLICY_BLOCKED',
        `"${spec.name}" requires the ${TIER_LABEL[spec.minTier]} session policy, but the active policy is ${TIER_LABEL[effective]}${note}.`,
        `Ask the organizer to grant ${TIER_LABEL[spec.minTier]} access in Access Controls, then retry.`,
        { requiredTier: spec.minTier },
      );
      writeAudit('POLICY_BLOCKED', result.message);
      return result;
    };

    const runtimeFailure = (message: string): GuardRejection => {
      writeAudit('RUNTIME_ERROR', message);
      return rejection(
        'RUNTIME_ERROR',
        message,
        'Call inspect_venue_state to confirm the current state, then retry once.',
      );
    };

    /** Validates a candidate result, applies the budget, writes the audit line and returns it. */
    const deliver = (
      candidate: unknown,
      outcome: AuditOutcome,
      summary: ((out: O) => string) | string,
      onDelivered?: (out: O) => void,
    ): GuardedResult<O> => {
      const checked = spec.output.safeParse(candidate);
      if (!checked.success)
        return runtimeFailure('Tool produced an invalid result; no data was returned.');
      let data = checked.data;
      let text = JSON.stringify(data);
      if (text.length > OUTPUT_BUDGET && spec.fitToBudget) {
        const fitted = spec.output.safeParse(spec.fitToBudget(data));
        if (!fitted.success)
          return runtimeFailure('Tool produced an invalid result; no data was returned.');
        data = fitted.data;
        text = JSON.stringify(data);
      }
      if (text.length > OUTPUT_BUDGET)
        return runtimeFailure('Output exceeded the 1,500-character budget.');
      writeAudit(
        outcome,
        typeof summary === 'string' ? summary : summary(data),
        text.slice(0, AUDIT_PREVIEW_MAX),
      );
      onDelivered?.(data);
      return data;
    };

    /** A decline or cancellation: the tool's own result when it has one, otherwise a guard failure. */
    const deliverStop = (
      candidate: O | undefined,
      outcome: 'DECLINED_BY_USER' | 'CANCELLED',
      summary: string,
    ): GuardedResult<O> => {
      if (candidate !== undefined) return deliver(candidate, outcome, summary);
      writeAudit(outcome, summary);
      return rejection(
        'RUNTIME_ERROR',
        summary,
        'Call inspect_venue_state to confirm the current state, then retry.',
      );
    };

    const run = async (): Promise<GuardedResult<O>> => {
      try {
        // 1. Already cancelled.
        if (ctx.signal?.aborted) {
          return deliverStop(spec.cancelledResult?.(), 'CANCELLED', 'Cancelled before it started.');
        }

        // 2. Policy comes before validation, so a blocked caller learns nothing about the schema.
        if (!acl.canExecute(spec.minTier)) return policyBlocked();

        // 3. Strict validation; nothing is coerced.
        const schema = spec.input();
        const parsed = schema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
          const formatted = formatZodIssues(parsed.error, rawArgs ?? {}, schema, spec.name);
          writeAudit(
            'VALIDATION_ERROR',
            `Rejected: ${formatted.fieldErrors.join(' ')}`.slice(0, MAX_REJECTION_MESSAGE),
          );
          return rejection('VALIDATION_ERROR', formatted.message, formatted.retryHint, {
            fieldErrors: formatted.fieldErrors,
          });
        }
        const input = parsed.data;

        // 4. Approval, when the tool asks for one.
        const plan = runInInjectionContext(injector, () => spec.approval?.(input, ctx) ?? null);
        if (plan !== null && 'early' in plan) {
          return deliver(plan.early, 'SUCCESS', (out) => describeOutcome(spec.name, out));
        }
        if (plan !== null) {
          writeAudit(
            'PENDING_APPROVAL',
            `Waiting for organizer approval: ${plan.headline}`.slice(0, MAX_REJECTION_MESSAGE),
          );
          const decision = await acl.requestApproval(
            { ...plan, toolName: spec.name, minTier: spec.minTier, traceId },
            ctx.signal,
          );
          if (!decision.approved) {
            if (decision.reason === 'aborted') {
              approval = 'cancelled';
              return deliverStop(
                spec.cancelledResult?.(),
                'CANCELLED',
                'Cancelled while waiting for approval.',
              );
            }
            if (decision.reason === 'policy_revoked') return policyBlocked();
            approval = 'declined';
            const note = decision.note;
            return deliverStop(
              spec.declinedResult?.(note),
              'DECLINED_BY_USER',
              note ? `Organizer declined: "${note}"` : 'Organizer declined.',
            );
          }
          approval = 'approved';
          // The grant may have ended while the organizer was deciding (time of check, time of use).
          if (!acl.canExecute(spec.minTier)) return policyBlocked();
        }

        // 5. The handler, back inside the injection context.
        const out = await runInInjectionContext(injector, () => spec.handler(input, ctx));

        // 6-7. Output validation, budget, audit and pulse.
        return deliver(
          out,
          'SUCCESS',
          (data) => describeOutcome(spec.name, data),
          (data) => {
            const tableIds = spec.pulse?.(input, data) ?? [];
            if (tableIds.length > 0) {
              pulses.emit({ toolName: spec.name, tableIds, summary: spec.toast?.(input, data) });
            }
          },
        );
      } catch (error) {
        // Callers get a generic message; the details stay in the developer console.
        console.warn(`[VenueGrid] Tool "${spec.name}" failed:`, error);
        return runtimeFailure(`"${spec.name}" failed unexpectedly, so no change was confirmed.`);
      }
    };

    return run();
  };
}
