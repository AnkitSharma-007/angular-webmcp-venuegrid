import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { ActivityLog } from '../../../core/state/activity-log';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ActivityTimeline, TIMELINE_REFRESH_MS, relativeTime } from './activity-timeline';

describe('relativeTime', () => {
  const now = 1_000_000_000;

  it('reads just now below one minute, and for a clock that ran backwards', () => {
    expect(relativeTime(now, now)).toBe('just now');
    expect(relativeTime(now - 59_999, now)).toBe('just now');
    expect(relativeTime(now + 5_000, now)).toBe('just now');
  });

  it('counts minutes, hours and days', () => {
    expect(relativeTime(now - 60_000, now)).toBe('1 min ago');
    expect(relativeTime(now - 2 * 60_000, now)).toBe('2 min ago');
    expect(relativeTime(now - 59 * 60_000, now)).toBe('59 min ago');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(relativeTime(now - 50 * 3_600_000, now)).toBe('2 d ago');
  });
});

describe('ActivityTimeline', () => {
  let fixture: ComponentFixture<ActivityTimeline>;
  let host: HTMLElement;
  let commands: StudioCommands;
  let floorPlan: FloorPlanStore;
  let log: ActivityLog;
  let clock: FakeClock;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    commands = TestBed.inject(StudioCommands);
    floorPlan = TestBed.inject(FloorPlanStore);
    log = TestBed.inject(ActivityLog);
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(ActivityTimeline);
    host = fixture.nativeElement as HTMLElement;
    TestBed.tick();
  });

  const refresh = (): void => TestBed.tick();
  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const rows = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.row')];
  const undoButtons = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.undo')];
  const labels = (): string[] => rows().map((row) => text(row.querySelector('.label')));

  it('shows the empty state before anything has changed', () => {
    expect(rows()).toHaveLength(0);
    expect(text(host.querySelector('.empty'))).toBe(
      'Changes you or an agent make will appear here, newest first.',
    );
  });

  it('shows an agent move with an Agent chip', () => {
    commands.moveTable('table_5', 15.2, 7.8, 'agent');
    refresh();

    const [row] = rows();
    expect(text(row.querySelector('.actor'))).toBe('Agent');
    expect(row.querySelector('.actor')?.getAttribute('data-actor')).toBe('agent');
    expect(text(row.querySelector('.label'))).toBe('Moved T5 to 15.20m, 7.80m');
    expect(text(row.querySelector('.detail'))).toBe('Was at 14.65m, 7.80m');
    expect(text(row.querySelector('.when'))).toBe('just now');
  });

  it('labels people as You and the simulator as Simulator', () => {
    commands.moveTable('table_5', 15.2, 7.8, 'human');
    commands.moveTable('table_6', 4.5, 10.5, 'simulator');
    refresh();

    expect(rows().map((row) => text(row.querySelector('.actor')))).toEqual(['Simulator', 'You']);
  });

  it('lists people and agents together, newest first', () => {
    commands.moveTable('table_5', 15.2, 7.8, 'human');
    commands.seatAttendee('att_22', 'table_2', 'agent');
    commands.setTablePinned('table_6', true, 'human');
    refresh();

    expect(labels()).toEqual([
      'Pinned T6',
      'Seated Maya Lin at T2 · Founders VIP',
      'Moved T5 to 15.20m, 7.80m',
    ]);
    expect(rows().map((row) => text(row.querySelector('.actor')))).toEqual(['You', 'Agent', 'You']);
  });

  it('refreshes the relative time every 30 seconds', () => {
    commands.moveTable('table_5', 15.2, 7.8);
    refresh();
    expect(text(host.querySelector('.when'))).toBe('just now');

    clock.advance(TIMELINE_REFRESH_MS);
    refresh();
    expect(text(host.querySelector('.when'))).toBe('just now');

    clock.advance(TIMELINE_REFRESH_MS);
    refresh();
    expect(text(host.querySelector('.when'))).toBe('1 min ago');

    clock.advance(2 * 60_000);
    refresh();
    expect(text(host.querySelector('.when'))).toBe('3 min ago');
  });

  it('stops refreshing when the timeline is destroyed', () => {
    const before = clock.activeTimerCount;
    fixture.destroy();
    expect(clock.activeTimerCount).toBe(before - 1);
  });

  describe('Undo', () => {
    it('is offered on the newest undoable entry only', () => {
      commands.moveTable('table_5', 15.2, 7.8);
      commands.moveTable('table_6', 4.5, 10.5);
      refresh();

      expect(undoButtons()).toHaveLength(1);
      expect(rows()[0].querySelector('.undo')).not.toBeNull();
      expect(rows()[1].querySelector('.undo')).toBeNull();
    });

    it('restores the previous position when pressed', () => {
      commands.moveTable('table_5', 15.2, 7.8, 'agent');
      refresh();

      undoButtons()[0].click();
      refresh();

      expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 14.65, y: 7.8 });
      expect(undoButtons()).toHaveLength(0);
    });

    it('is not offered for entries that cannot be undone', () => {
      commands.setAttendeePinned('att_22', true);
      refresh();

      expect(rows()).toHaveLength(1);
      expect(undoButtons()).toHaveLength(0);
    });

    it('moves to the next older change after an undo and tags the undone one', () => {
      commands.moveTable('table_5', 15.2, 7.8, 'agent');
      commands.moveTable('table_6', 4.5, 10.5, 'human');
      refresh();
      undoButtons()[0].click();
      refresh();

      // Newest first: the undo line, the undone move of T6, then the move of T5.
      expect(labels()).toEqual([
        'Undid: Moved T6 to 4.50m, 10.50m',
        'Moved T6 to 4.50m, 10.50m',
        'Moved T5 to 15.20m, 7.80m',
      ]);
      const [, undone, kept] = rows();
      expect(text(undone.querySelector('.undone'))).toBe('Undone');
      expect(undone.querySelector('.undo')).toBeNull();
      expect(kept.querySelector('.undone')).toBeNull();
      expect(kept.querySelector('.undo')).not.toBeNull();
      expect(text(rows()[0].querySelector('.detail'))).toBe('Original change by human');
    });

    it('walks back through several undos and forward again after a redo', () => {
      commands.moveTable('table_5', 15.2, 7.8);
      commands.moveTable('table_6', 4.5, 10.5);
      refresh();
      undoButtons()[0].click();
      refresh();
      undoButtons()[0].click();
      refresh();

      expect(undoButtons()).toHaveLength(0);
      expect(host.querySelectorAll('.undone')).toHaveLength(2);

      commands.redo();
      refresh();

      expect(host.querySelectorAll('.undone')).toHaveLength(1);
      const redone = rows().find(
        (row) => text(row.querySelector('.label')) === 'Moved T5 to 15.20m, 7.80m',
      );
      expect(redone?.querySelector('.undo')).not.toBeNull();
    });

    it('keeps an undone entry marked after a newer change replaces it', () => {
      commands.moveTable('table_5', 15.2, 7.8);
      commands.undo();
      commands.moveTable('table_6', 4.5, 10.5);
      refresh();

      expect(host.querySelectorAll('.undone')).toHaveLength(1);
      expect(undoButtons()).toHaveLength(1);
      expect(text(rows()[0].querySelector('.label'))).toBe('Moved T6 to 4.50m, 10.50m');
      expect(rows()[0].querySelector('.undo')).not.toBeNull();
    });

    it('offers no Undo after the scenario is restored', () => {
      commands.moveTable('table_5', 15.2, 7.8);
      commands.restoreSeed();
      refresh();

      expect(rows()).toHaveLength(2);
      expect(undoButtons()).toHaveLength(0);
    });

    it('offers Undo only for the changes made after a restore', () => {
      commands.moveTable('table_5', 15.2, 7.8);
      commands.restoreSeed();
      commands.moveTable('table_6', 4.5, 10.5);
      refresh();

      expect(undoButtons()).toHaveLength(1);
      expect(text(rows()[0].querySelector('.label'))).toBe('Moved T6 to 4.50m, 10.50m');
      expect(rows()[0].querySelector('.undo')).not.toBeNull();
    });

    it('follows entries written straight to the log', () => {
      log.append({ actor: 'agent', label: 'Something else', undoable: false });
      refresh();

      expect(rows()).toHaveLength(1);
      expect(undoButtons()).toHaveLength(0);
    });
  });
});
