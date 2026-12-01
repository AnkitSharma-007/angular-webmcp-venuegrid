import { isDevMode, type WebMcpClient, type WebMcpToolDescriptor } from '@angular/core';
import { createGuardedToolExecutor, type VgToolSpec } from './tool-guard';
import type { ToolClientLike } from './webmcp-runtime';
import { GuardRejectionSchema, isStrictInputSchema, toToolJsonSchema } from './tool-schemas';

/** Budgets from Chrome's WebMCP guidance (R1.5). Descriptions and names are checked at definition time. */
export const TOOL_BUDGETS = {
  nameMax: 30,
  descriptionMax: 500,
  parameterNameMax: 30,
  parameterDescriptionMax: 150,
} as const;

/**
 * What goes back to the agent (D6). Guarded tools return their structured object as it is, because
 * the polyfill serializes plain objects itself (verified in Phase 0). If a runtime ever needs
 * `{ content, structuredContent }`, change it here and nowhere else.
 */
export function toWireResult<T>(result: T): T {
  return result;
}

function budgetError(message: string): Error {
  return new Error(`VG_TOOL_BUDGET: ${message}`);
}

/** Throws `VG_TOOL_BUDGET` (development builds only) when a tool is over a documented budget. */
function assertBudgets(
  spec: Pick<VgToolSpec, 'name' | 'description'>,
  inputSchema: Record<string, unknown>,
): void {
  if (!isDevMode()) return;
  if (spec.name.length > TOOL_BUDGETS.nameMax) {
    throw budgetError(
      `tool name "${spec.name}" is ${spec.name.length} characters; the limit is ${TOOL_BUDGETS.nameMax}.`,
    );
  }
  if (spec.description.length > TOOL_BUDGETS.descriptionMax) {
    throw budgetError(
      `"${spec.name}" description is ${spec.description.length} characters; the limit is ${TOOL_BUDGETS.descriptionMax}.`,
    );
  }
  const properties = (inputSchema['properties'] ?? {}) as Record<string, { description?: unknown }>;
  for (const [property, definition] of Object.entries(properties)) {
    if (property.length > TOOL_BUDGETS.parameterNameMax) {
      throw budgetError(
        `"${spec.name}" parameter "${property}" is longer than ${TOOL_BUDGETS.parameterNameMax} characters.`,
      );
    }
    const text = typeof definition?.description === 'string' ? definition.description : '';
    if (text.length > TOOL_BUDGETS.parameterDescriptionMax) {
      throw budgetError(
        `"${spec.name}" parameter "${property}" description is ${text.length} characters; the limit is ${TOOL_BUDGETS.parameterDescriptionMax}.`,
      );
    }
  }
}

/**
 * The only way to create a VenueGrid tool. It checks the budgets and the strictness probe, builds the
 * JSON Schemas from Zod, wraps the handler in ToolGuard and returns the descriptor Angular registers.
 *
 * `outputSchema` is not part of Angular's `WebMcpToolDescriptor` type, so it is attached with
 * `Object.assign` (D3); Angular's `...tool` spread forwards it at runtime.
 */
export function defineVgTool<I, O>(spec: VgToolSpec<I, O>): WebMcpToolDescriptor {
  const inputSchema = toToolJsonSchema(spec.input(), 'input');
  if (!isStrictInputSchema(spec.input())) {
    throw new Error(
      `VG_TOOL_NOT_STRICT: the input schema of "${spec.name}" accepts unknown properties. Build it with z.strictObject.`,
    );
  }
  assertBudgets(spec, inputSchema);

  const outputSchema = {
    anyOf: [
      toToolJsonSchema(spec.output, 'output'),
      toToolJsonSchema(GuardRejectionSchema, 'output'),
    ],
  };
  const guarded = createGuardedToolExecutor(spec);

  const descriptor: WebMcpToolDescriptor = {
    name: spec.name,
    description: spec.description,
    inputSchema,
    annotations: spec.annotations,
    execute: async (args: unknown, client: WebMcpClient) =>
      toWireResult(await guarded(args, client as ToolClientLike)),
  };
  return Object.assign(descriptor, { outputSchema });
}
