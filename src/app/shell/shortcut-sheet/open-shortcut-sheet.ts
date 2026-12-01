import type { MatDialog, MatDialogRef } from '@angular/material/dialog';
import type { ShortcutSheet } from './shortcut-sheet';

export const SHORTCUT_SHEET_DIALOG_ID = 'vg-shortcut-sheet';

/**
 * Opens the sheet, or returns the one that is already open. The dialog code loads on first use,
 * so it stays out of the first paint.
 */
export async function openShortcutSheet(dialog: MatDialog): Promise<MatDialogRef<ShortcutSheet>> {
  const { ShortcutSheet } = await import('./shortcut-sheet');
  const open = dialog.getDialogById(SHORTCUT_SHEET_DIALOG_ID);
  if (open) return open as MatDialogRef<ShortcutSheet>;
  return dialog.open(ShortcutSheet, {
    id: SHORTCUT_SHEET_DIALOG_ID,
    width: '520px',
    maxWidth: '92vw',
  });
}
