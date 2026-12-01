import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { FakeClock } from '../../../testing/fake-clock';
import { MemoryStorage } from '../../../testing/memory-storage';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import { STORAGE_KEYS } from '../../core/state/app-storage';
import { CLOCK } from '../../core/state/clock';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
import type { WebMcpMode } from '../../core/webmcp/webmcp-runtime';
import { AGENT_STEP, PROMPT_COPY_FEEDBACK_MS, STARTER_PROMPTS } from './getting-started';
import { openGettingStarted } from './open-getting-started';
import { OnboardingProgress } from './onboarding-progress';

describe('GettingStarted', () => {
  const runtimeMode = signal<WebMcpMode>('polyfill');
  let dialog: MatDialog;
  let storage: MemoryStorage;
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  async function open(mode: WebMcpMode = 'polyfill'): Promise<void> {
    runtimeMode.set(mode);
    storage = new MemoryStorage();
    TestBed.configureTestingModule({ providers: provideVgTestingCore({ storage }) });
    TestBed.overrideProvider(WebMcpBridge, { useValue: { runtimeMode } });
    dialog = TestBed.inject(MatDialog);
    const ref = await openGettingStarted(dialog);
    TestBed.tick();
    await ref.afterOpened().toPromise();
    TestBed.tick();
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const query = <T extends HTMLElement>(selector: string): T => {
    const found = document.body.querySelector<T>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };
  const stored = (): unknown => {
    const raw = storage.snapshot()[STORAGE_KEYS.onboarding];
    return raw === undefined ? undefined : JSON.parse(raw);
  };

  async function closeWith(action: () => void): Promise<void> {
    const ref = dialog.openDialogs[0];
    const closed = ref.afterClosed().toPromise();
    action();
    await closed;
    TestBed.tick();
  }

  afterEach(() => {
    dialog.closeAll();
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('shows the welcome copy and the three steps', async () => {
    await open();
    expect(text(query('.title'))).toBe('Welcome to VenueGrid Studio');
    expect(text(query('.subtitle'))).toBe(
      'Plan the Summit Gala floor with your hands, an AI agent, or both.',
    );
    const steps = Array.from(document.body.querySelectorAll('.step'));
    expect(steps.map((step) => text(step.querySelector('.step-title')))).toEqual([
      'Shape the floor',
      'Bring an agent',
      'Stay in charge',
    ]);
    expect(text(steps[0])).toContain(
      'Drag tables to move them. Hold Shift for 5 cm precision. Pinned tables stay put.',
    );
    expect(text(steps[2])).toContain(
      'The session policy limits what agents may do, bulk changes wait for your approval, and Revoke stops everything instantly.',
    );
    expect(steps[1].classList.contains('is-agent')).toBe(true);
  });

  it.each([
    [
      'native',
      'Native Chrome WebMCP',
      "Your browser exposes VenueGrid's tools to connected agents.",
    ],
    [
      'polyfill',
      'Polyfill runtime',
      'Tools run in-page; use the WebMCP Inspector to try them, or enable chrome://flags/#enable-webmcp-testing for native agents.',
    ],
    [
      'unavailable',
      'Unavailable',
      'WebMCP needs a secure context. Open the app on localhost or HTTPS to expose its tools.',
    ],
  ] as const)('step 2 describes the %s runtime', async (mode, status, guidance) => {
    await open(mode);
    expect(text(query('.runtime-label'))).toBe(status);
    expect(text(query('.agent-guidance'))).toBe(guidance);
    expect(AGENT_STEP[mode]).toEqual({ status, guidance });
    expect(query('.runtime .dot').classList.contains(`is-${mode}`)).toBe(true);
  });

  it('follows the runtime when it changes', async () => {
    await open('unavailable');
    runtimeMode.set('native');
    TestBed.tick();
    expect(text(query('.runtime-label'))).toBe('Native Chrome WebMCP');
  });

  describe('starter prompts', () => {
    it('lists the three prompts', async () => {
      await open();
      expect(Array.from(document.body.querySelectorAll('.prompt-text')).map(text)).toEqual([
        'Inspect the Summit Gala floor and list every rule issue with its fix.',
        'Fix the walkway problem next to T5 without moving pinned tables.',
        'Suggest seats for everyone still unassigned and wait for my approval.',
      ]);
    });

    it("copies each prompt's exact text through the clipboard", async () => {
      const writeText = vi.fn(async (_text: string) => undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await open();

      const buttons = document.body.querySelectorAll<HTMLButtonElement>('.copy');
      expect(buttons).toHaveLength(3);
      for (const [index, button] of Array.from(buttons).entries()) {
        button.click();
        await Promise.resolve();
        expect(writeText).toHaveBeenLastCalledWith(STARTER_PROMPTS[index]);
        TestBed.tick();
        expect(text(button)).toBe('Copied');
      }
      expect(writeText).toHaveBeenCalledTimes(3);
    });

    it('goes back to "Copy" after the feedback window', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => undefined },
        configurable: true,
      });
      await open();
      const button = query<HTMLButtonElement>('.copy');
      button.click();
      await Promise.resolve();
      TestBed.tick();
      expect(text(button)).toBe('Copied');

      (TestBed.inject(CLOCK) as FakeClock).advance(PROMPT_COPY_FEEDBACK_MS);
      TestBed.tick();
      expect(text(button)).toBe('Copy');
    });

    it('says so when the clipboard is not available', async () => {
      Reflect.deleteProperty(navigator, 'clipboard');
      await open();
      const button = query<HTMLButtonElement>('.copy');
      button.click();
      await Promise.resolve();
      TestBed.tick();
      expect(text(button)).toBe('Not available');
    });
  });

  describe('closing', () => {
    it('records the dismissal when "Start designing" is pressed with the box checked (the default)', async () => {
      await open();
      expect(query<HTMLInputElement>('.remember input').checked).toBe(true);
      expect(TestBed.inject(OnboardingProgress).shouldShow()).toBe(true);

      await closeWith(() => query<HTMLButtonElement>('.start').click());
      expect(stored()).toEqual({ dismissedAt: TEST_NOW });
      expect(TestBed.inject(OnboardingProgress).shouldShow()).toBe(false);
    });

    it('keeps showing the guide when the box is unchecked', async () => {
      await open();
      const box = query<HTMLInputElement>('.remember input');
      box.click();
      TestBed.tick();
      expect(box.checked).toBe(false);

      await closeWith(() => query<HTMLButtonElement>('.start').click());
      expect(stored()).toBeUndefined();
      expect(TestBed.inject(OnboardingProgress).shouldShow()).toBe(true);
    });

    it('records the choice when the dialog is closed any other way', async () => {
      await open();
      await closeWith(() => dialog.closeAll());
      expect(stored()).toEqual({ dismissedAt: TEST_NOW });
    });

    it('opens only one guide at a time', async () => {
      await open();
      expect(await openGettingStarted(dialog)).toBe(dialog.openDialogs[0]);
      expect(document.body.querySelectorAll('vg-getting-started')).toHaveLength(1);
    });
  });
});
