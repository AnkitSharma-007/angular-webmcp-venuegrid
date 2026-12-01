import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import {
  PAIRING_RULE_TYPE_LABEL,
  fullName,
  type PairingRule,
  type PairingRuleType,
} from '../../../core/domain/attendee';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { DefinePairingRuleInput } from '../../../core/webmcp/tool-schemas';

export const RULE_REASON_MIN = 3;
export const RULE_REASON_MAX = 80;

interface RuleDraft {
  type: PairingRuleType;
  attendeeIdA: string;
  attendeeIdB: string;
  reason: string;
}

/**
 * The human twin of `define_pairing_rule` (D21). The two selects never offer the same person, so the
 * "must differ" refinement of the tool schema cannot fail here; the same schema still has the last
 * word before anything is written. A person is never policy-blocked, but a duplicate or a
 * contradiction is refused with the same wording an agent gets.
 */
@Component({
  selector: 'vg-pairing-rule-dialog',
  imports: [MatButton, MatDialogActions, MatDialogContent, MatDialogTitle],
  templateUrl: './pairing-rule-dialog.html',
  styleUrl: './pairing-rule-dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PairingRuleDialog {
  private readonly roster = inject(AttendeeStore);
  private readonly commands = inject(StudioCommands);
  private readonly dialogRef = inject<MatDialogRef<PairingRuleDialog, PairingRule>>(MatDialogRef);

  protected readonly types = Object.entries(PAIRING_RULE_TYPE_LABEL).map(([value, label]) => ({
    value: value as PairingRuleType,
    label,
  }));
  protected readonly reasonMax = RULE_REASON_MAX;

  protected readonly type = signal<PairingRuleType>('keep_apart');
  protected readonly first = signal('');
  protected readonly second = signal('');
  protected readonly reason = signal('');
  /** Errors stay quiet until the first submit, then follow every edit. */
  protected readonly attempted = signal(false);

  private readonly everyone = computed(() =>
    this.roster
      .attendees()
      .map((attendee) => ({ id: attendee.id, label: fullName(attendee) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  );
  protected readonly firstOptions = computed(() =>
    this.everyone().filter((option) => option.id !== this.second()),
  );
  protected readonly secondOptions = computed(() =>
    this.everyone().filter((option) => option.id !== this.first()),
  );

  protected readonly errors = computed<{
    first?: string;
    second?: string;
    reason?: string;
    pair?: string;
  }>(() => {
    const errors: { first?: string; second?: string; reason?: string; pair?: string } = {};
    if (this.first() === '') errors.first = 'Choose the first attendee.';
    if (this.second() === '') errors.second = 'Choose the second attendee.';
    const reason = this.reason().trim();
    if (reason.length < RULE_REASON_MIN || reason.length > RULE_REASON_MAX) {
      errors.reason = `Give a reason of ${RULE_REASON_MIN} to ${RULE_REASON_MAX} characters.`;
    }
    if (errors.first || errors.second) return errors;

    const pair = this.existingRuleFor(this.first(), this.second());
    if (pair) {
      const names = `${this.nameOf(this.first())} and ${this.nameOf(this.second())}`;
      errors.pair =
        pair.type === this.type()
          ? `${pair.id} already says ${PAIRING_RULE_TYPE_LABEL[pair.type].toLowerCase()} for ${names}.`
          : `${pair.id} says ${PAIRING_RULE_TYPE_LABEL[pair.type].toLowerCase()} for ${names}. Remove it before adding the opposite rule.`;
    }
    return errors;
  });

  protected readonly visibleErrors = computed(() => (this.attempted() ? this.errors() : {}));

  protected nameOf(id: string): string {
    const attendee = this.roster.byId().get(id);
    return attendee ? fullName(attendee) : id;
  }

  protected setType(value: string): void {
    if (value === 'seat_together' || value === 'keep_apart') this.type.set(value);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.attempted.set(true);
    if (Object.keys(this.errors()).length > 0) return;

    const draft: RuleDraft = {
      type: this.type(),
      attendeeIdA: this.first(),
      attendeeIdB: this.second(),
      reason: this.reason(),
    };
    const known = new Set(this.roster.attendees().map((attendee) => attendee.id));
    if (!DefinePairingRuleInput(() => known).safeParse(draft).success) return;

    const created = this.commands.addPairingRule(draft, 'human');
    if (created.ok) this.dialogRef.close(created.rule);
  }

  private existingRuleFor(a: string, b: string): PairingRule | undefined {
    return this.roster
      .rules()
      .find((rule) => rule.attendeeIds.includes(a) && rule.attendeeIds.includes(b));
  }
}
