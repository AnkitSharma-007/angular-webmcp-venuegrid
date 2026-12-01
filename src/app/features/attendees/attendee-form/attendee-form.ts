import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  FormField,
  form,
  required,
  submit,
  type FieldTree,
  type TreeValidationResult,
  type ValidationError,
} from '@angular/forms/signals';
import { MatButton } from '@angular/material/button';
import {
  MatChipGrid,
  MatChipInput,
  MatChipRemove,
  MatChipRow,
  type MatChipInputEvent,
} from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import * as z from 'zod';
import { DIETARY_OPTIONS, fullName, type DietaryOption } from '../../../core/domain/attendee';
import { round1 } from '../../../core/domain/format';
import { AccessControlStore } from '../../../core/state/access-control-store';
import { ActivityPulseStore } from '../../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { ID_FACTORY } from '../../../core/state/clock';
import { StudioCommands } from '../../../core/state/studio-commands';
import { toolAnnotations } from '../../../core/webmcp/tool-catalog';
import { auditArgs } from '../../../core/webmcp/tool-guard';
import { EnrollAttendeePayload, formatZodIssues } from '../../../core/webmcp/tool-schemas';
import { WebMcpBridge } from '../../../core/webmcp/webmcp-bridge';

export const ENROLL_TOOL_NAME = 'enroll_attendee';
export const ENROLL_ATTENDEE_DESCRIPTION =
  'Enrolls a new event attendee into the VenueGrid roster with dietary option, VIP flag, and tags.';

export const POLICY_BLOCKED_MESSAGE =
  'Enrolling attendees requires the Attendees Unlocked session policy; ask the organizer to grant it in Access Controls.';

/** The form-level line when every problem is already shown on its field. */
export const NOT_ENROLLED = 'Nobody was enrolled.';

export const TAG_LIMIT = 8;
export const TAG_MAX_LENGTH = 24;
export const KEEP_ONE_TAG_HINT = 'Keep at least one tag';

/** The form's model. It starts with concrete values so Angular can infer the tool's schema from it. */
interface EnrollModel {
  firstName: string;
  lastName: string;
  company: string;
  role: string;
  dietaryOption: DietaryOption;
  isVip: boolean;
  tags: string[];
}

const defaultModel = (): EnrollModel => ({
  firstName: '',
  lastName: '',
  company: '',
  role: 'Attendee',
  dietaryOption: 'none' as DietaryOption,
  isVip: false,
  tags: ['General'],
});

const FIELD_LABEL: Readonly<Record<keyof EnrollModel, string>> = {
  firstName: 'First name',
  lastName: 'Last name',
  company: 'Company',
  role: 'Role',
  dietaryOption: 'Dietary option',
  isVip: 'VIP flag',
  tags: 'Tags',
};

const DIETARY_LABEL: Readonly<Record<DietaryOption, string>> = {
  none: 'None',
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  'gluten-free': 'Gluten-free',
  halal: 'Halal',
  kosher: 'Kosher',
};

const isModelKey = (value: unknown): value is keyof EnrollModel =>
  typeof value === 'string' && Object.hasOwn(FIELD_LABEL, value);

/** Who is submitting. `signal_form` is the default: an agent reaches `submit()` through the tool. */
type SubmissionSource = 'human' | 'signal_form';

type Issue = z.ZodError['issues'][number];

const TYPE_WORDS: Readonly<Record<string, string>> = {
  string: 'text',
  boolean: 'true or false',
  array: 'a list',
};

/** One plain sentence for a problem with a single field (the same words people and agents read). */
function describeFieldIssue(key: keyof EnrollModel, issue: Issue, value: unknown): string {
  const label = FIELD_LABEL[key];
  const isItem = issue.path.length > 1 && typeof issue.path[1] === 'number';
  const tagNo = isItem ? `Tag ${(issue.path[1] as number) + 1}` : label;
  switch (issue.code) {
    case 'invalid_type':
      return value === undefined || value === null
        ? `${label} is required.`
        : `${label} must be ${TYPE_WORDS[issue.expected] ?? `a ${issue.expected}`}.`;
    case 'too_small': {
      const min = Number(issue.minimum);
      if (issue.origin === 'array') return 'Add at least one tag.';
      return min <= 1 || value === ''
        ? `${tagNo} ${isItem ? 'cannot be empty.' : 'is required.'}`
        : `${label} must be at least ${min} characters.`;
    }
    case 'too_big': {
      const max = Number(issue.maximum);
      if (issue.origin === 'array') return `Use at most ${max} tags.`;
      return `${tagNo} must be at most ${max} characters.`;
    }
    case 'invalid_value':
      return `${label} must be one of: ${issue.values.join(', ')}.`;
    default:
      return `${label}: ${issue.message}`;
  }
}

/**
 * The human twin and the agent's way in for enrolling guests (D12, D21). The form is a Signal Form
 * that Angular publishes as the `enroll_attendee` WebMCP tool from its own model, so there is no
 * hand-written tool here: the tool's `execute` writes the agent's payload into the model and calls
 * `submit()`. A person submits the same form through `submitAsOrganizer`. Both reach one action,
 * which re-validates everything with strict Zod because Angular does not (R1.3).
 *
 * The tool's submit runs the action even when a validator fails (`ignoreValidators: 'all'`), so every
 * agent call is policy-checked, audited and reset, in ToolGuard's order: policy, then validation.
 * A person's submit keeps Angular's default and stops at the inline errors.
 */
@Component({
  selector: 'vg-attendee-form',
  imports: [
    FormField,
    MatButton,
    MatChipGrid,
    MatChipInput,
    MatChipRemove,
    MatChipRow,
    MatIcon,
    MatSlideToggle,
  ],
  templateUrl: './attendee-form.html',
  styleUrl: './attendee-form.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttendeeForm {
  private readonly roster = inject(AttendeeStore);
  private readonly commands = inject(StudioCommands);
  private readonly acl = inject(AccessControlStore);
  private readonly pulses = inject(ActivityPulseStore);
  private readonly ids = inject(ID_FACTORY);
  private readonly bridge = inject(WebMcpBridge);

  private readonly model = signal<EnrollModel>(defaultModel());
  private submissionSource: SubmissionSource = 'signal_form';
  private resetTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly toolName = ENROLL_TOOL_NAME;
  protected readonly dietaryOptions = DIETARY_OPTIONS.map((value) => ({
    value,
    label: DIETARY_LABEL[value],
  }));
  protected readonly tagLimit = TAG_LIMIT;
  protected readonly tagMax = TAG_MAX_LENGTH;

  protected readonly attendeeForm = form(
    this.model,
    (path) => {
      required(path.firstName, { message: 'First name is required.' });
      required(path.lastName, { message: 'Last name is required.' });
      required(path.company, { message: 'Company is required.' });
      required(path.role, { message: 'Role is required.' });
    },
    {
      experimentalWebMcpTool: {
        name: ENROLL_TOOL_NAME,
        description: ENROLL_ATTENDEE_DESCRIPTION,
        annotations: { consequentialHint: toolAnnotations(ENROLL_TOOL_NAME).consequentialHint },
      },
      // The agent's way in: a blank required field must not skip the policy check and the audit.
      submission: { action: (field) => this.enroll(field), ignoreValidators: 'all' },
    },
  );

  /**
   * False while an agent's payload lacks a key: Angular builds a field only for keys the model has, so
   * the template must not bind the missing ones during the moment before the model is put back.
   */
  protected readonly intact = computed(() => {
    const model: unknown = this.model();
    return (
      typeof model === 'object' &&
      model !== null &&
      (Object.keys(FIELD_LABEL) as (keyof EnrollModel)[]).every((key) => Object.hasOwn(model, key))
    );
  });

  /** What the template shows; a corrupt agent payload (`tags: "x"`) must never break it. */
  protected readonly tags = computed(() => {
    const tags: unknown = this.model().tags;
    return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [];
  });
  protected readonly tagHint = signal('');
  protected readonly notice = signal('');
  protected readonly schemaOpen = signal(false);

  /** The schema Angular inferred from the model, as the registry reports it. */
  protected readonly inferredSchema = computed(() => {
    const tool = this.bridge.tools().find((entry) => entry.name === ENROLL_TOOL_NAME);
    return tool ? JSON.stringify(tool.inputSchema, null, 2) : null;
  });

  /** Messages for problems that belong to no single field (unknown keys, policy, duplicates). */
  protected readonly formErrors = computed(() => this.attendeeForm().errors());

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearResetTimer());
  }

  // Human path ----------------------------------------------------------------------------------

  /** The organizer's submit. A person is never policy-blocked (D12), so it marks the source first. */
  protected async submitAsOrganizer(event: Event): Promise<void> {
    event.preventDefault();
    this.notice.set('');
    this.submissionSource = 'human';
    try {
      // Angular's default: the action runs only when the validators pass.
      await submit(this.attendeeForm, { action: (field) => this.enroll(field) });
    } finally {
      this.submissionSource = 'signal_form';
    }
  }

  protected toggleSchema(): void {
    this.schemaOpen.update((open) => !open);
  }

  protected setDietary(value: string): void {
    const option = DIETARY_OPTIONS.find((candidate) => candidate === value);
    if (option) this.attendeeForm.dietaryOption().value.set(option);
  }

  protected setVip(checked: boolean): void {
    this.attendeeForm.isVip().value.set(checked);
  }

  // Tags ----------------------------------------------------------------------------------------

  protected addTag(event: MatChipInputEvent): void {
    const value = event.value.trim();
    event.chipInput.clear();
    if (value === '') return;
    const tags = this.tags();
    if (value.length > TAG_MAX_LENGTH) {
      this.tagHint.set(`Tags can have up to ${TAG_MAX_LENGTH} characters.`);
      return;
    }
    if (tags.some((tag) => tag.toLowerCase() === value.toLowerCase())) {
      this.tagHint.set(`"${value}" is already added.`);
      return;
    }
    if (tags.length >= TAG_LIMIT) {
      this.tagHint.set(`Use at most ${TAG_LIMIT} tags.`);
      return;
    }
    this.tagHint.set('');
    this.attendeeForm.tags().value.set([...tags, value]);
  }

  /** The last tag stays, so the payload always satisfies the schema's one-to-eight rule. */
  protected removeTag(tag: string): void {
    const tags = this.tags();
    if (tags.length <= 1) {
      this.tagHint.set(KEEP_ONE_TAG_HINT);
      return;
    }
    this.tagHint.set('');
    this.attendeeForm.tags().value.set(tags.filter((candidate) => candidate !== tag));
  }

  // Submission (both sources) -------------------------------------------------------------------

  private async enroll(field: FieldTree<EnrollModel>): Promise<TreeValidationResult> {
    const source = this.takeSource();
    const raw: unknown = this.model();
    const started = performance.now();
    const fromAgent = source === 'signal_form';

    const audit = (
      outcome: 'SUCCESS' | 'VALIDATION_ERROR' | 'POLICY_BLOCKED',
      summary: string,
    ): void => {
      if (!fromAgent) return;
      this.acl.recordAudit({
        toolName: ENROLL_TOOL_NAME,
        source: 'signal_form',
        args: auditArgs(raw),
        outcome,
        summary,
        durationMs: round1(performance.now() - started),
        traceId: this.ids.next('trace'),
      });
    };

    // 1. Only an agent needs the policy; the organizer is never blocked. It comes first, as in
    // ToolGuard, so a blocked agent learns nothing from the validation.
    if (fromAgent && !this.acl.canExecute('attendees_unlocked')) {
      audit('POLICY_BLOCKED', POLICY_BLOCKED_MESSAGE);
      this.resetSoon();
      return { kind: 'policy_blocked', message: POLICY_BLOCKED_MESSAGE };
    }

    // 2. Angular does not check the shape of an agent's payload, so check it here, strictly.
    const parsed = EnrollAttendeePayload.safeParse(raw);
    if (!parsed.success) {
      const { errors, lines } = this.toErrors(field, parsed.error, raw);
      audit('VALIDATION_ERROR', `Rejected: ${lines.join(' ')}`.slice(0, 400));
      if (fromAgent) this.resetSoon();
      return errors;
    }
    const payload = parsed.data;

    // 3. The same guest is not enrolled twice.
    const same = (a: string, b: string): boolean =>
      a.trim().toLowerCase() === b.trim().toLowerCase();
    const duplicate = this.roster
      .attendees()
      .find(
        (a) =>
          same(a.firstName, payload.firstName) &&
          same(a.lastName, payload.lastName) &&
          same(a.company, payload.company),
      );
    if (duplicate) {
      const message = `${payload.firstName} ${payload.lastName} (${payload.company}) is already enrolled as ${duplicate.id}.`;
      audit('SUCCESS', `Refused: ${message}`);
      if (fromAgent) this.resetSoon();
      return { kind: 'duplicate', message };
    }

    // 4. Enroll through the commands, so the activity timeline records who did it.
    const created = this.commands.enrollAttendee(payload, fromAgent ? 'agent' : 'human');
    if (!created.ok) return { kind: 'unavailable', message: created.message };
    const name = fullName(created.attendee);
    audit('SUCCESS', `Enrolled ${name} as ${created.attendee.id}.`);
    if (fromAgent) {
      this.pulses.emit({
        toolName: ENROLL_TOOL_NAME,
        tableIds: [],
        summary: `Agent · ${ENROLL_TOOL_NAME} → ${name}`,
      });
    }

    // 5. Ready for the next guest.
    this.clearResetTimer();
    this.attendeeForm().reset(defaultModel());
    this.tagHint.set('');
    this.notice.set(`Enrolled ${name} as ${created.attendee.id}.`);
    return undefined;
  }

  /** Reads who is submitting and puts the default back at once, so a later agent call is never mistaken for a person. */
  private takeSource(): SubmissionSource {
    const source = this.submissionSource;
    this.submissionSource = 'signal_form';
    return source;
  }

  /**
   * Zod problems become messages on the fields they name, which Angular's tool result prints as
   * `firstName: First name is required.`; anything else (an unknown key) is a form-level message.
   */
  private toErrors(
    field: FieldTree<EnrollModel>,
    error: z.ZodError,
    raw: unknown,
  ): { errors: ValidationError.WithOptionalFieldTree[]; lines: string[] } {
    const value = (key: keyof EnrollModel): unknown =>
      typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[key] : undefined;
    const errors: ValidationError.WithOptionalFieldTree[] = [];
    const lines: string[] = [];
    const rest: Issue[] = [];
    const seen = new Set<string>();

    for (const issue of error.issues) {
      const key = issue.path[0];
      if (!isModelKey(key)) {
        rest.push(issue);
        continue;
      }
      const message = describeFieldIssue(key, issue, value(key));
      if (seen.has(`${key}:${message}`)) continue;
      seen.add(`${key}:${message}`);
      lines.push(`${key}: ${message}`);
      // Angular builds a field only for keys the payload has; a missing key can only be reported
      // on the form, so the message names it.
      const target: FieldTree<unknown> | undefined = field[key];
      if (!target) {
        errors.push({ kind: 'enroll_attendee', message: `${key}: ${message}` });
      } else if (
        !target()
          .errors()
          .some((shown) => shown.message === message)
      ) {
        // A field's own validator (such as `required`) may already say the same thing.
        errors.push({ kind: 'enroll_attendee', fieldTree: target, message });
      }
    }
    if (rest.length > 0) {
      const formatted = formatZodIssues(
        new z.ZodError(rest),
        raw,
        EnrollAttendeePayload,
        ENROLL_TOOL_NAME,
      );
      for (const line of formatted.fieldErrors) {
        errors.push({ kind: 'enroll_attendee', message: line });
        lines.push(line);
      }
    }
    // An empty list reads as success to `submit()`, so a rejection always carries one error.
    if (errors.length === 0) errors.push({ kind: 'enroll_attendee', message: NOT_ENROLLED });
    return { errors, lines };
  }

  /**
   * An agent's payload stays in the model while Angular reads `errorSummary()` for its answer, and is
   * put back to the defaults right after, so a corrupt payload cannot linger in the template.
   */
  private resetSoon(): void {
    this.clearResetTimer();
    this.resetTimer = setTimeout(() => {
      this.resetTimer = null;
      this.attendeeForm().reset(defaultModel());
    }, 0);
  }

  private clearResetTimer(): void {
    if (this.resetTimer !== null) clearTimeout(this.resetTimer);
    this.resetTimer = null;
  }
}
