import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { CLOCK } from '../../core/state/clock';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
import type { WebMcpMode } from '../../core/webmcp/webmcp-runtime';
import { OnboardingProgress } from './onboarding-progress';

/** How long a copy button says "Copied". */
export const PROMPT_COPY_FEEDBACK_MS = 1_600;

export const GETTING_STARTED_DIALOG_ID = 'vg-getting-started';

/** Starter prompts a person can paste into any connected agent. */
export const STARTER_PROMPTS: readonly string[] = [
  'Inspect the Summit Gala floor and list every rule issue with its fix.',
  'Fix the walkway problem next to T5 without moving pinned tables.',
  'Suggest seats for everyone still unassigned and wait for my approval.',
];

interface AgentStep {
  status: string;
  guidance: string;
}

/** What step 2 says for each way the browser can expose WebMCP. */
export const AGENT_STEP: Readonly<Record<WebMcpMode, AgentStep>> = {
  native: {
    status: 'Native Chrome WebMCP',
    guidance: "Your browser exposes VenueGrid's tools to connected agents.",
  },
  polyfill: {
    status: 'Polyfill runtime',
    guidance:
      'Tools run in-page; use the WebMCP Inspector to try them, or enable chrome://flags/#enable-webmcp-testing for native agents.',
  },
  unavailable: {
    status: 'Unavailable',
    guidance:
      'WebMCP needs a secure context. Open the app on localhost or HTTPS to expose its tools.',
  },
};

/** Opens the guide, or returns the one that is already open. */
export function openGettingStarted(dialog: MatDialog): MatDialogRef<GettingStarted> {
  const open = dialog.getDialogById(GETTING_STARTED_DIALOG_ID);
  if (open) return open as MatDialogRef<GettingStarted>;
  return dialog.open(GettingStarted, {
    id: GETTING_STARTED_DIALOG_ID,
    width: '640px',
    maxWidth: '92vw',
    autoFocus: 'first-tabbable',
  });
}

/**
 * The first-run guide. It says how to use the floor, how to bring an agent and who stays in charge,
 * and offers three starter prompts. Closing it records the choice made in the checkbox.
 */
@Component({
  selector: 'vg-getting-started',
  imports: [MatDialogActions, MatDialogContent, MatDialogTitle],
  templateUrl: './getting-started.html',
  styleUrl: './getting-started.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GettingStarted {
  private readonly bridge = inject(WebMcpBridge);
  private readonly clock = inject(CLOCK);
  private readonly dialogRef = inject<MatDialogRef<GettingStarted>>(MatDialogRef);
  private readonly onboarding = inject(OnboardingProgress);
  private stopFeedback: (() => void) | null = null;

  protected readonly prompts = STARTER_PROMPTS;
  protected readonly mode = computed(() => this.bridge.runtimeMode());
  protected readonly agentStep = computed(() => AGENT_STEP[this.mode()]);

  /** "Don't show this again" is on unless the person turns it off. */
  protected readonly dontShowAgain = signal(true);
  /** The prompt whose copy button just ran, and whether the copy worked. */
  protected readonly copied = signal<{ index: number; ok: boolean } | null>(null);

  constructor() {
    // Every way of closing (button, Escape, backdrop) records the checkbox choice.
    this.dialogRef.beforeClosed().subscribe(() => this.recordChoice());
    inject(DestroyRef).onDestroy(() => this.stopFeedback?.());
  }

  protected setDontShowAgain(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.dontShowAgain.set(event.target.checked);
  }

  protected start(): void {
    this.dialogRef.close();
  }

  protected async copyPrompt(index: number): Promise<void> {
    const clipboard = navigator.clipboard;
    let ok = false;
    if (typeof clipboard?.writeText === 'function') {
      try {
        await clipboard.writeText(this.prompts[index]);
        ok = true;
      } catch {
        ok = false;
      }
    }
    this.stopFeedback?.();
    this.copied.set({ index, ok });
    const stop = this.clock.every(PROMPT_COPY_FEEDBACK_MS, () => {
      stop();
      if (this.stopFeedback === stop) this.stopFeedback = null;
      this.copied.set(null);
    });
    this.stopFeedback = stop;
  }

  protected copyLabel(index: number): string {
    const result = this.copied();
    if (result?.index !== index) return 'Copy';
    return result.ok ? 'Copied' : 'Not available';
  }

  private recordChoice(): void {
    if (this.dontShowAgain()) this.onboarding.dismiss();
    else this.onboarding.reopen();
  }
}
