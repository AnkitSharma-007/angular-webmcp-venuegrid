import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import { ACTIVITY_LOG_CAP, ActivityLog } from './activity-log';
import { CLOCK } from './clock';

function setup() {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  return { log: TestBed.inject(ActivityLog), clock: TestBed.inject(CLOCK) as FakeClock };
}

describe('ActivityLog', () => {
  it('starts empty', () => {
    expect(setup().log.entries()).toEqual([]);
  });

  it('stamps each entry with a unique id and the current time, newest first', () => {
    const { log, clock } = setup();
    const first = log.append({ actor: 'human', label: 'First', undoable: true });
    clock.advance(500);
    const second = log.append({ actor: 'agent', label: 'Second', detail: 'More', undoable: false });

    expect(first.at).toBe(TEST_NOW);
    expect(second.at).toBe(TEST_NOW + 500);
    expect(first.id).not.toBe(second.id);
    expect(log.entries().map((e) => e.label)).toEqual(['Second', 'First']);
    expect(log.entries()[0]).toMatchObject({ actor: 'agent', detail: 'More', undoable: false });
  });

  it('keeps only the latest 100 entries', () => {
    const { log } = setup();
    for (let i = 1; i <= ACTIVITY_LOG_CAP + 3; i++)
      log.append({ actor: 'human', label: `E${i}`, undoable: true });
    expect(log.entries()).toHaveLength(ACTIVITY_LOG_CAP);
    expect(log.entries()[0].label).toBe(`E${ACTIVITY_LOG_CAP + 3}`);
    expect(log.entries().at(-1)?.label).toBe('E4');
  });

  it('never lets the entry replace the generated id or time', () => {
    const { log } = setup();
    const forged = { actor: 'human', label: 'x', undoable: true, id: 'forged', at: 1 } as const;
    const created = log.append(forged);
    expect(created.id).not.toBe('forged');
    expect(created.at).not.toBe(1);
  });
});
