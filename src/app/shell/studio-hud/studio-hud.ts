import { CdkTrapFocus } from '@angular/cdk/a11y';
import {
  CdkConnectedOverlay,
  CdkOverlayOrigin,
  type ConnectedPosition,
} from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, computed, inject, model, signal } from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { TIER_LABEL, TIER_RANK } from '../../core/domain/access-policy';
import { AccessControlStore } from '../../core/state/access-control-store';
import { AppStorage } from '../../core/state/app-storage';
import { DEFAULT_POLICY_DURATION_MS } from '../../core/state/seed-scenario';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { StudioCommands } from '../../core/state/studio-commands';
import { ThemePreference } from '../../core/state/theme-preference';
import { TOOL_CATALOG } from '../../core/webmcp/tool-catalog';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
import type { WebMcpMode } from '../../core/webmcp/webmcp-runtime';
import { BrandMark } from '../brand-mark/brand-mark';
import { openGettingStarted } from '../getting-started/open-getting-started';
import { openShortcutSheet } from '../shortcut-sheet/open-shortcut-sheet';
import { openResetConfirm } from './reset-confirm/open-reset-confirm';

/** One row in a Policy Popover list. */
interface PolicyLine {
  label: string;
  /** A short qualifier, for example when only part of a tool needs approval. */
  note?: string;
}

const NAV_LINKS = [
  { path: '/studio', label: 'Floor Studio' },
  { path: '/attendees', label: 'Attendees' },
  { path: '/controls', label: 'Access Controls' },
] as const;

/** What the HUD says when saving is not working, or another tab changed the data. */
interface StorageNotice {
  text: string;
  detail: string;
}

const NOT_SAVING: StorageNotice = {
  text: 'Not saving',
  detail:
    'This browser is not saving VenueGrid data, so recent changes last only until you reload.',
};

const CHANGED_ELSEWHERE: StorageNotice = {
  text: 'Changed in another tab',
  detail: 'VenueGrid data changed in another tab. Reload to see it; changes made here replace it.',
};

const WEBMCP_TOOLTIP: Readonly<Record<WebMcpMode, string>> = {
  native: 'Native Chrome WebMCP',
  polyfill: 'Polyfill Runtime',
  unavailable: 'WebMCP unavailable (insecure context)',
};

/** The 56 px top bar: brand, navigation, layout health, session policy and the WebMCP switch. */
@Component({
  selector: 'vg-studio-hud',
  imports: [
    BrandMark,
    CdkConnectedOverlay,
    CdkOverlayOrigin,
    CdkTrapFocus,
    MatIcon,
    MatIconButton,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatTooltip,
    RouterLink,
    RouterLinkActive,
  ],
  templateUrl: './studio-hud.html',
  styleUrl: './studio-hud.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudioHud {
  private readonly router = inject(Router);
  private readonly analysis = inject(LayoutAnalysis);
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly acl = inject(AccessControlStore);
  private readonly bridge = inject(WebMcpBridge);
  private readonly themePreference = inject(ThemePreference);
  private readonly commands = inject(StudioCommands);
  private readonly dialog = inject(MatDialog);
  private readonly storage = inject(AppStorage);

  /** Whether the WebMCP Inspector side panel is open. Bound two-way by the app shell. */
  readonly inspectorOpen = model(false);

  protected readonly navLinks = NAV_LINKS;
  protected readonly popoverPositions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  ];
  protected readonly popoverOpen = signal(false);

  // Layout health ------------------------------------------------------------------------------

  protected readonly issueCount = computed(() => this.analysis.issueCount());
  protected readonly isClear = this.analysis.isClear;

  protected readonly storageNotice = computed<StorageNotice | null>(() => {
    if (this.storage.degraded()) return NOT_SAVING;
    return this.storage.changedElsewhere() ? CHANGED_ELSEWHERE : null;
  });

  protected readonly healthText = computed(() => {
    const count = this.issueCount();
    if (count === 0) return 'Layout Clear · 0 Issues';
    return count === 1 ? '1 Rule Issue' : `${count} Rule Issues`;
  });

  protected readonly healthAriaLabel = computed(() => {
    const count = this.issueCount();
    if (count === 0) return 'Layout clear, 0 rule issues. Open Floor Studio';
    return `${count} rule ${count === 1 ? 'issue' : 'issues'}. Open Floor Studio issues`;
  });

  // Session policy -----------------------------------------------------------------------------

  protected readonly tierLabel = computed(() => TIER_LABEL[this.acl.policy().tier]);
  protected readonly policyStatus = computed(() => this.acl.statusLabel());
  protected readonly policyActive = computed(() => this.acl.isActive());

  /** Changes once a minute, so a screen reader hears the time left without a per-second chatter. */
  protected readonly policyAnnouncement = computed(() => {
    if (this.acl.policy().revoked) return 'Agent access revoked';
    if (!this.acl.isActive()) return 'Agent access expired';
    const seconds = this.acl.remainingSeconds();
    if (seconds === null) return 'Agent access has no expiry';
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} of agent access remaining`;
  });

  /** The three Policy Popover lists, derived from the tool catalog and the tier in force. */
  protected readonly policyLists = computed(() => {
    const rank = TIER_RANK[this.acl.effectiveTier()];
    const can: PolicyLine[] = [];
    const needsApproval: PolicyLine[] = [];
    const blocked: PolicyLine[] = [];
    for (const tool of TOOL_CATALOG) {
      if (rank < TIER_RANK[tool.minTier]) {
        blocked.push({ label: tool.label });
      } else if (tool.approval === 'none') {
        can.push({ label: tool.label });
      } else {
        needsApproval.push({
          label: tool.label,
          ...(tool.approval === 'conditional' ? { note: 'removal only' } : {}),
        });
      }
    }
    return { can, needsApproval, blocked };
  });

  // WebMCP runtime -----------------------------------------------------------------------------

  protected readonly toolCount = computed(() => this.bridge.toolCount());
  protected readonly runtimeMode = computed(() => this.bridge.runtimeMode());
  protected readonly runtimeTooltip = computed(() => WEBMCP_TOOLTIP[this.runtimeMode()]);

  // Theme --------------------------------------------------------------------------------------

  protected readonly isDark = computed(() => this.themePreference.theme() === 'dark');

  // Actions ------------------------------------------------------------------------------------

  protected openIssues(): void {
    this.floorPlan.requestIssuesPanel();
    void this.router.navigateByUrl('/studio');
  }

  protected togglePolicyPopover(): void {
    this.popoverOpen.update((open) => !open);
  }

  protected closePopover(): void {
    this.popoverOpen.set(false);
  }

  protected closePopoverOnOutsideClick(event: MouseEvent, origin: HTMLElement): void {
    if (event.target instanceof Node && origin.contains(event.target)) return;
    this.closePopover();
  }

  protected closePopoverOnEscape(event: KeyboardEvent, origin: HTMLElement): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    this.closePopover();
    origin.focus();
  }

  protected extendPolicy(): void {
    this.acl.grant(this.acl.policy().tier, DEFAULT_POLICY_DURATION_MS);
  }

  protected revokePolicy(): void {
    this.acl.revoke();
  }

  protected openAccessControls(): void {
    this.closePopover();
    void this.router.navigateByUrl('/controls');
  }

  protected toggleTheme(): void {
    this.themePreference.toggle();
  }

  // Help ---------------------------------------------------------------------------------------

  protected showGettingStarted(): void {
    void openGettingStarted(this.dialog);
  }

  protected showShortcuts(): void {
    void openShortcutSheet(this.dialog);
  }

  /** Asks first; only a confirmed reset replaces the floor plan (the policy and audit log stay). */
  protected async resetScenario(): Promise<void> {
    const ref = await openResetConfirm(this.dialog);
    const confirmed = await firstValueFrom(ref.afterClosed());
    if (confirmed === true) this.commands.restoreSeed('human');
  }

  protected toggleInspector(): void {
    this.inspectorOpen.update((open) => !open);
  }
}
