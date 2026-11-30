import { TestBed } from '@angular/core/testing';
import { MemoryStorage } from '../../../testing/memory-storage';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import { STORAGE_KEYS } from '../../core/state/app-storage';
import { OnboardingProgress } from './onboarding-progress';

describe('OnboardingProgress', () => {
  function create(storage = new MemoryStorage()): {
    progress: OnboardingProgress;
    storage: MemoryStorage;
  } {
    TestBed.configureTestingModule({ providers: provideVgTestingCore({ storage }) });
    return { progress: TestBed.inject(OnboardingProgress), storage };
  }

  it('shows the guide while nothing is stored', () => {
    const { progress, storage } = create();
    expect(progress.shouldShow()).toBe(true);
    expect(storage.snapshot()[STORAGE_KEYS.onboarding]).toBeUndefined();
  });

  it('stops showing it after dismiss, and remembers that across a reload', () => {
    const { progress, storage } = create();
    progress.dismiss();
    expect(progress.shouldShow()).toBe(false);
    expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.onboarding])).toEqual({
      dismissedAt: TEST_NOW,
    });

    TestBed.resetTestingModule();
    expect(create(storage).progress.shouldShow()).toBe(false);
  });

  it('shows it again after reopen and forgets the stored record', () => {
    const { progress, storage } = create();
    progress.dismiss();
    progress.reopen();
    expect(progress.shouldShow()).toBe(true);
    expect(storage.snapshot()[STORAGE_KEYS.onboarding]).toBeUndefined();
  });

  it('treats a stored null as not yet dismissed', () => {
    const { progress } = create(
      new MemoryStorage({ [STORAGE_KEYS.onboarding]: JSON.stringify({ dismissedAt: null }) }),
    );
    expect(progress.shouldShow()).toBe(true);
  });
});
