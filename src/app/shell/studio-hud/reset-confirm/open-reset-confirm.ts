import type { MatDialog, MatDialogRef } from '@angular/material/dialog';
import type { ResetConfirm } from './reset-confirm';

/**
 * Opens the confirmation. The returned reference closes with `true` only when the person confirms.
 * The dialog code loads on first use, so it stays out of the first paint.
 */
export async function openResetConfirm(
  dialog: MatDialog,
): Promise<MatDialogRef<ResetConfirm, boolean>> {
  const { ResetConfirm } = await import('./reset-confirm');
  return dialog.open<ResetConfirm, undefined, boolean>(ResetConfirm, {
    width: '440px',
    maxWidth: '92vw',
    autoFocus: 'first-tabbable',
  });
}
