import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  MatDialog,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { SHORTCUT_SCOPES, ShortcutRegistry, type ShortcutEntry } from './shortcut-registry';

export const SHORTCUT_SHEET_DIALOG_ID = 'vg-shortcut-sheet';

interface ShortcutRow {
  id: number;
  label: string;
  caps: string[];
}

interface ShortcutSection {
  label: string;
  rows: ShortcutRow[];
}

/** Opens the sheet, or returns the one that is already open. */
export function openShortcutSheet(dialog: MatDialog): MatDialogRef<ShortcutSheet> {
  const open = dialog.getDialogById(SHORTCUT_SHEET_DIALOG_ID);
  if (open) return open as MatDialogRef<ShortcutSheet>;
  return dialog.open(ShortcutSheet, {
    id: SHORTCUT_SHEET_DIALOG_ID,
    width: '520px',
    maxWidth: '92vw',
  });
}

/** Lists every registered shortcut, grouped by where it works. */
@Component({
  selector: 'vg-shortcut-sheet',
  imports: [MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle],
  templateUrl: './shortcut-sheet.html',
  styleUrl: './shortcut-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShortcutSheet {
  private readonly registry = inject(ShortcutRegistry);

  protected readonly sections = computed<ShortcutSection[]>(() => {
    const entries = this.registry.entries();
    return SHORTCUT_SCOPES.map(({ scope, label }) => ({
      label,
      rows: entries
        .filter((entry: ShortcutEntry) => entry.scope === scope)
        .map((entry) => ({
          id: entry.id,
          label: entry.label,
          caps: this.registry.keyCaps(entry.keys),
        })),
    })).filter((section) => section.rows.length > 0);
  });
}
