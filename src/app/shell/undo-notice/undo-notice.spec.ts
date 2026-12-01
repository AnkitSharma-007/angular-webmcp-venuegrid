import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject } from 'rxjs';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { StudioCommands } from '../../core/state/studio-commands';
import { UNDO_NOTICE_MS, UndoNotice } from './undo-notice';

describe('UndoNotice', () => {
  const action = new Subject<void>();
  const open = vi.fn((_message: string, _action: string, _config: { duration: number }) => ({
    onAction: () => action.asObservable(),
  }));

  beforeEach(() => {
    open.mockClear();
    TestBed.configureTestingModule({
      providers: [...provideVgTestingCore(), { provide: MatSnackBar, useValue: { open } }],
    });
  });

  it('shows the message with an Undo action for six seconds', () => {
    TestBed.inject(UndoNotice).show('Maya Lin unassigned');

    expect(UNDO_NOTICE_MS).toBe(6_000);
    expect(open).toHaveBeenCalledExactlyOnceWith('Maya Lin unassigned', 'Undo', {
      duration: 6_000,
      panelClass: 'vg-undo-notice',
    });
  });

  it('undoes the newest change when the action fires', () => {
    const commands = TestBed.inject(StudioCommands);
    const floorPlan = TestBed.inject(FloorPlanStore);
    commands.moveTable('table_5', 15.2, 7.8);
    const undo = vi.spyOn(commands, 'undo');

    TestBed.inject(UndoNotice).show('T5 moved');
    expect(undo).not.toHaveBeenCalled();

    action.next();

    expect(undo).toHaveBeenCalledExactlyOnceWith('human');
    expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 14.65 });
  });
});
