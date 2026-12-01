import type { MatDialog, MatDialogRef } from '@angular/material/dialog';
import type { GettingStarted } from './getting-started';

export const GETTING_STARTED_DIALOG_ID = 'vg-getting-started';

/**
 * Opens the guide, or returns the one that is already open. The dialog code loads on first use,
 * so it stays out of the first paint.
 */
export async function openGettingStarted(dialog: MatDialog): Promise<MatDialogRef<GettingStarted>> {
  const { GettingStarted } = await import('./getting-started');
  const open = dialog.getDialogById(GETTING_STARTED_DIALOG_ID);
  if (open) return open as MatDialogRef<GettingStarted>;
  return dialog.open(GettingStarted, {
    id: GETTING_STARTED_DIALOG_ID,
    width: '640px',
    maxWidth: '92vw',
    autoFocus: 'first-tabbable',
  });
}
