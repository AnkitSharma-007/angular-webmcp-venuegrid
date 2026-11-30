import { ChangeDetectionStrategy, Component } from '@angular/core';
import {
  MatDialog,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';

export const RESET_CONFIRM_TEXT =
  'Restore Summit Gala 2026? This replaces the floor plan and seating. Your access policy and audit log are kept.';

/** Asks before the Summit Gala 2026 scenario replaces the floor plan. Closes with `true` to restore. */
@Component({
  selector: 'vg-reset-confirm',
  imports: [MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle],
  templateUrl: './reset-confirm.html',
  styleUrl: './reset-confirm.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResetConfirm {
  protected readonly text = RESET_CONFIRM_TEXT;
}

/** Opens the confirmation. The returned reference closes with `true` only when the person confirms. */
export function openResetConfirm(dialog: MatDialog): MatDialogRef<ResetConfirm, boolean> {
  return dialog.open<ResetConfirm, undefined, boolean>(ResetConfirm, {
    width: '440px',
    maxWidth: '92vw',
    autoFocus: 'first-tabbable',
  });
}
