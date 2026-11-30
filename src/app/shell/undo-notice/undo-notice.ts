import { Service, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { StudioCommands } from '../../core/state/studio-commands';

/** How long the notice stays up. */
export const UNDO_NOTICE_MS = 6_000;

/**
 * The forgiving half of every destructive human action: instead of asking "are you sure?", the app
 * does it and offers `{what} · Undo` for six seconds (R6.10 row 9). The action undoes the newest step
 * of the shared history.
 */
@Service()
export class UndoNotice {
  private readonly snackBar = inject(MatSnackBar);
  private readonly commands = inject(StudioCommands);

  show(message: string): void {
    this.snackBar
      .open(message, 'Undo', { duration: UNDO_NOTICE_MS })
      .onAction()
      .subscribe(() => {
        this.commands.undo('human');
      });
  }
}
