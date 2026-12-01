import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject } from 'rxjs';
import type { FakeModelContext } from '../../../../testing/fake-model-context';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { AccessControlStore } from '../../../core/state/access-control-store';
import { ActivityPulseStore } from '../../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { VG_INVOCATION_SOURCE } from '../../../core/webmcp/tool-catalog';
import { WebMcpBridge } from '../../../core/webmcp/webmcp-bridge';
import { TableInspector, liveInspectorCount } from './table-inspector';

/** The same single `@if` the studio page uses (D11). */
@Component({
  selector: 'vg-inspector-host',
  imports: [TableInspector],
  template: `
    @if (floorPlan.focusedTable(); as table) {
      <vg-table-inspector [table]="table" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class InspectorHost {
  protected readonly floorPlan = inject(FloorPlanStore);
}

describe('TableInspector', () => {
  const snackAction = new Subject<void>();
  const snackOpen = vi.fn((_message: string, _action: string, _config: { duration: number }) => ({
    onAction: () => snackAction.asObservable(),
  }));

  let fixture: ComponentFixture<InspectorHost>;
  let host: HTMLElement;
  let context: FakeModelContext;
  let floorPlan: FloorPlanStore;
  let roster: AttendeeStore;
  let commands: StudioCommands;
  let acl: AccessControlStore;

  beforeEach(() => {
    snackOpen.mockClear();
    TestBed.configureTestingModule({
      providers: [
        ...provideVgTestingCore(),
        { provide: MatSnackBar, useValue: { open: snackOpen } },
      ],
    });
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    floorPlan = TestBed.inject(FloorPlanStore);
    roster = TestBed.inject(AttendeeStore);
    commands = TestBed.inject(StudioCommands);
    acl = TestBed.inject(AccessControlStore);
    fixture = TestBed.createComponent(InspectorHost);
    host = fixture.nativeElement as HTMLElement;
    TestBed.tick();
  });

  const settle = async (): Promise<void> => {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  };
  const focus = async (id: string | null): Promise<void> => {
    floorPlan.focus(id);
    await settle();
  };
  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const query = <T extends HTMLElement>(selector: string): T => host.querySelector<T>(selector)!;
  const table = (id: string) => floorPlan.tableById().get(id)!;
  const call = (args: unknown) => context.invoke('edit_focused_table', args);
  const tool = 'edit_focused_table';

  /** Starts a call that waits for approval and returns it with the request that is now waiting. */
  async function startApprovalCall(args: unknown) {
    const pending = call(args);
    await vi.waitFor(() => expect(acl.approvals()).toHaveLength(1));
    return { pending, request: acl.approvals()[0] };
  }

  describe('tool lifetime (D11)', () => {
    it('registers edit_focused_table exactly once when a table is focused', async () => {
      expect(context.names()).toEqual([]);
      await focus('table_2');

      expect(context.names()).toEqual([tool]);
      expect(host.querySelectorAll('vg-table-inspector')).toHaveLength(1);
      expect(liveInspectorCount()).toBe(1);
    });

    it('keeps one inspector and one registration when focus moves to another table', async () => {
      await focus('table_2');
      const first = host.querySelector('vg-table-inspector');
      const registered = context.tool(tool);

      await focus('table_3');

      expect(host.querySelectorAll('vg-table-inspector')).toHaveLength(1);
      expect(host.querySelector('vg-table-inspector')).toBe(first);
      expect(context.tool(tool)).toBe(registered);
      expect(context.names()).toEqual([tool]);
      expect(text(query('.name'))).toBe('T3 · Platform Eng');
    });

    it('unregisters when the focus clears, and registers again without an error', async () => {
      const bridge = TestBed.inject(WebMcpBridge);
      const report = vi.spyOn(bridge, 'reportRegistrationError');

      await focus('table_2');
      await focus(null);
      expect(context.names()).toEqual([]);
      expect(host.querySelector('vg-table-inspector')).toBeNull();
      expect(liveInspectorCount()).toBe(0);

      await focus('table_2');
      expect(context.names()).toEqual([tool]);
      await Promise.resolve();
      expect(report).not.toHaveBeenCalled();
    });

    it('unregisters when the component is destroyed', async () => {
      await focus('table_2');
      fixture.destroy();

      expect(context.names()).toEqual([]);
      expect(liveInspectorCount()).toBe(0);
    });

    it('reports a refused registration to the bridge instead of leaving it unhandled', async () => {
      const bridge = TestBed.inject(WebMcpBridge);
      const report = vi.spyOn(bridge, 'reportRegistrationError');
      await context.registerTool({
        name: tool,
        description: 'Already here',
        execute: () => ({}),
      });

      await focus('table_2');

      await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      expect(report.mock.calls[0][0]).toBe(tool);
      expect((report.mock.calls[0][1] as DOMException).name).toBe('InvalidStateError');
      await settle();
      expect(text(query('.tool-badge'))).toBe('WebMCP Tool Not Registered: edit_focused_table');
      expect(query('.tool-badge').classList).toContain('is-failed');
    });

    it('refuses a second inspector in development builds and keeps the count right', async () => {
      await focus('table_2');
      expect(() => TestBed.createComponent(TableInspector)).toThrow(/VG_INSPECTOR_DUPLICATE/);
      expect(liveInspectorCount()).toBe(1);
      expect(context.names()).toEqual([tool]);

      await focus(null);
      expect(liveInspectorCount()).toBe(0);
    });

    it('publishes the strict schema, the description and the annotations of the catalog', async () => {
      await focus('table_2');
      const registered = context.tool(tool)!;

      expect(registered.description).toContain('Edits the table currently focused');
      expect(registered.annotations).toEqual({ readOnlyHint: false, consequentialHint: true });
      expect(registered.inputSchema).toMatchObject({ additionalProperties: false });
    });
  });

  describe('agent edits', () => {
    it('updates the label of an unpinned table', async () => {
      await focus('table_2');

      const result = await call({ label: 'T2 · Founders' });

      expect(result).toMatchObject({ success: true, tableId: 'table_2', status: 'updated' });
      expect(table('table_2').label).toBe('T2 · Founders');
    });

    it('halos the table after an edit that changed it', async () => {
      await focus('table_2');
      await call({ capacity: 9 });

      const pulses = TestBed.inject(ActivityPulseStore);
      expect(pulses.pulses()).toHaveLength(1);
      expect(pulses.pulses()[0]).toMatchObject({ tableIds: ['table_2'] });
      expect(pulses.latestToast()?.summary).toBe('Agent · edit_focused_table → T2 updated');
    });

    it('shows no halo or toast for an edit that changes nothing', async () => {
      await focus('table_2');
      const result = await call({ capacity: table('table_2').capacity });

      expect(result).toMatchObject({ success: true, status: 'updated' });
      const pulses = TestBed.inject(ActivityPulseStore);
      expect(pulses.pulses()).toEqual([]);
      expect(pulses.latestToast()).toBeNull();
    });

    it('attributes the change to the simulator when the Inspector makes the call', async () => {
      await focus('table_2');
      await context.invoke(
        'edit_focused_table',
        { capacity: 8 },
        {
          [VG_INVOCATION_SOURCE]: 'dev_simulator',
        },
      );

      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'simulator' });
    });

    it('attributes the change to the agent when an outside caller makes it', async () => {
      await focus('table_2');
      await call({ isVipZone: false });

      expect(table('table_2').isVipZone).toBe(false);
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'agent' });
    });

    it('refuses to edit a pinned table', async () => {
      await focus('table_1');

      const result = await call({ label: 'Renamed' });

      expect(result).toMatchObject({ success: false, tableId: 'table_1', status: 'blocked' });
      expect(table('table_1').label).toBe('T1 · Keynote VIP');
    });

    it('refuses a capacity below the seated count', async () => {
      await focus('table_2');

      const result = await call({ capacity: 3 });

      expect(result).toMatchObject({
        success: false,
        status: 'blocked',
        message: '4 attendees are seated; capacity must be at least 4.',
      });
      expect(table('table_2').capacity).toBe(6);
    });

    it('reads the focus when it is called, not when it was registered', async () => {
      await focus('table_2');
      await focus('table_3');

      const result = await call({ capacity: 8 });

      expect(result).toMatchObject({ success: true, tableId: 'table_3' });
      expect(table('table_3').capacity).toBe(8);
      expect(table('table_2').capacity).toBe(6);
    });

    it('rejects an empty call with guidance', async () => {
      await focus('table_2');

      expect(await call({})).toMatchObject({ ok: false, outcome: 'VALIDATION_ERROR' });
    });

    it('records the call in the audit log', async () => {
      await focus('table_2');
      await call({ capacity: 8 });

      expect(TestBed.inject(AccessControlStore).audit()[0]).toMatchObject({
        toolName: tool,
        outcome: 'SUCCESS',
      });
    });
  });

  describe('agent removal', () => {
    it('refuses to remove a pinned table', async () => {
      await focus('table_1');

      expect(await call({ remove: true })).toMatchObject({ success: false, status: 'blocked' });
      expect(acl.approvals()).toHaveLength(0);
      expect(floorPlan.tableById().has('table_1')).toBe(true);
    });

    it('refuses to remove a table that hosts pinned attendees', async () => {
      commands.setTablePinned('table_1', false);
      await focus('table_1');

      const result = (await call({ remove: true })) as { status: string; message: string };

      expect(result.status).toBe('blocked');
      expect(result.message).toContain(
        'pinned attendees sit here (Amara Okafor, Kenji Watanabe, Sofia Marquez)',
      );
      expect(acl.approvals()).toHaveLength(0);
      expect(floorPlan.tableById().has('table_1')).toBe(true);
    });

    it('asks the organizer, then removes the table and unassigns its guests when approved', async () => {
      await focus('table_6');
      const { pending, request } = await startApprovalCall({ remove: true });

      expect(request.headline).toBe('Remove T6 · Press & Community');
      expect(request.items.map((item) => item.label)).toEqual(['Noah Williams', 'Ava Thompson']);
      expect(floorPlan.tableById().has('table_6')).toBe(true);

      acl.approve(request.id);
      const result = await pending;

      expect(result).toMatchObject({ success: true, tableId: 'table_6', status: 'removed' });
      expect(floorPlan.tableById().has('table_6')).toBe(false);
      const pulses = TestBed.inject(ActivityPulseStore);
      expect(pulses.pulses()).toEqual([]);
      expect(pulses.latestToast()?.summary).toBe('Agent · edit_focused_table → removed T6');
      expect(roster.byId().get('att_20')?.tableId).toBeNull();
      expect(roster.byId().get('att_21')?.tableId).toBeNull();
      await settle();
      expect(floorPlan.focusedTableId()).toBeNull();
      expect(host.querySelector('vg-table-inspector')).toBeNull();
      expect(context.names()).toEqual([]);
    });

    it('leaves the table alone when the organizer declines', async () => {
      await focus('table_6');
      const { pending, request } = await startApprovalCall({ remove: true });

      acl.decline(request.id, 'Keep the press table');
      const result = (await pending) as { status: string; message: string };

      expect(result.status).toBe('declined');
      expect(result.message).toBe(
        'Organizer declined removing the table. Note: "Keep the press table"',
      );
      expect(floorPlan.tableById().has('table_6')).toBe(true);
      expect(roster.byId().get('att_20')?.tableId).toBe('table_6');
    });

    it('does not remove another table when the focus moves while the organizer decides', async () => {
      await focus('table_6');
      const { pending, request } = await startApprovalCall({ remove: true });

      await focus('table_3');
      acl.approve(request.id);
      const result = await pending;

      expect(result).toMatchObject({ success: false, status: 'blocked', tableId: 'table_6' });
      expect(floorPlan.tableById().has('table_3')).toBe(true);
      expect(floorPlan.tableById().has('table_6')).toBe(true);
    });
  });

  describe('human controls', () => {
    it('shows the badge, the seat count and the guests of the table', async () => {
      await focus('table_2');

      expect(text(query('.tool-badge'))).toBe('Ephemeral WebMCP Tool Active: edit_focused_table');
      expect(text(query('.occupancy'))).toBe('4/6 seated');
      expect(
        [...host.querySelectorAll('.guest')].map(
          (guest) => (guest as HTMLElement).dataset['attendeeId'],
        ),
      ).toEqual(['att_04', 'att_09', 'att_10', 'att_11']);
    });

    it('commits the label on Enter and on blur, and restores an empty one', async () => {
      await focus('table_2');
      const field = query<HTMLInputElement>('#vg-inspector-label');

      field.value = 'T2 · Founders Circle';
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle();
      expect(table('table_2').label).toBe('T2 · Founders Circle');
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'human' });

      field.value = 'T2 · Renamed on blur';
      field.dispatchEvent(new Event('blur'));
      await settle();
      expect(table('table_2').label).toBe('T2 · Renamed on blur');

      field.value = '   ';
      field.dispatchEvent(new Event('blur'));
      await settle();
      expect(table('table_2').label).toBe('T2 · Renamed on blur');
      expect(field.value).toBe('T2 · Renamed on blur');
    });

    it('moves the table to the typed x and clamps it into the room', async () => {
      await focus('table_2');
      const x = query<HTMLInputElement>('#vg-inspector-x');
      expect(x.value).toBe('13.00');

      x.value = '12.55';
      x.dispatchEvent(new Event('change'));
      await settle();
      expect(table('table_2')).toMatchObject({ x: 12.55, y: 4.4 });

      x.value = '99';
      x.dispatchEvent(new Event('change'));
      await settle();
      // The room is 20 m wide and the table 2.2 m, so the centre stops at 18.90 m.
      expect(table('table_2').x).toBe(18.9);
      expect(x.value).toBe('18.90');
    });

    it('moves the table to the typed y and ignores text that is not a number', async () => {
      await focus('table_2');
      const y = query<HTMLInputElement>('#vg-inspector-y');

      y.value = '5.25';
      y.dispatchEvent(new Event('change'));
      await settle();
      expect(table('table_2').y).toBe(5.25);

      y.value = '';
      y.dispatchEvent(new Event('change'));
      await settle();
      expect(table('table_2').y).toBe(5.25);
      expect(y.value).toBe('5.25');
    });

    it('steps the capacity between 2 and 16', async () => {
      await focus('table_2');
      query('[aria-label="More seats"]').click();
      await settle();
      expect(table('table_2').capacity).toBe(7);
      expect(text(query('.capacity'))).toBe('7');

      query('[aria-label="Fewer seats"]').click();
      await settle();
      query('[aria-label="Fewer seats"]').click();
      await settle();
      expect(table('table_2').capacity).toBe(5);

      commands.updateTable('table_2', { capacity: 16 });
      await settle();
      expect((query('[aria-label="More seats"]') as HTMLButtonElement).disabled).toBe(true);
    });

    it('lets a person lower the capacity below the seated count and says how far over it is', async () => {
      await focus('table_2');
      commands.updateTable('table_2', { capacity: 4 });
      await settle();
      query('[aria-label="Fewer seats"]').click();
      await settle();

      expect(table('table_2').capacity).toBe(3);
      expect(text(query('.occupancy'))).toBe('4/3 seated · 1 over capacity');
      expect(query('.occupancy').classList.contains('is-over')).toBe(true);
    });

    it('toggles the VIP zone', async () => {
      await focus('table_3');
      query('.switch-vip button').click();
      await settle();

      expect(table('table_3').isVipZone).toBe(true);
    });

    it('toggles the table pin lock in the store', async () => {
      await focus('table_2');
      query('.switch-pin button').click();
      await settle();

      expect(table('table_2').pinned).toBe(true);
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'human', label: 'Pinned T2' });
    });

    it('disables the edit controls with a hint while the table is pinned, and re-enables them', async () => {
      await focus('table_1');

      expect(text(query('.lock-hint'))).toBe('lock Unlock to edit');
      for (const selector of [
        '#vg-inspector-label',
        '#vg-inspector-x',
        '#vg-inspector-y',
        '[aria-label="Fewer seats"]',
        '[aria-label="More seats"]',
        '.remove',
      ]) {
        expect((query(selector) as HTMLInputElement | HTMLButtonElement).disabled).toBe(true);
      }

      query('.switch-pin button').click();
      await settle();

      expect(host.querySelector('.lock-hint')).toBeNull();
      expect((query('#vg-inspector-label') as HTMLInputElement).disabled).toBe(false);
      expect((query('.remove') as HTMLButtonElement).disabled).toBe(false);
    });

    it('pins and unpins a seated guest', async () => {
      await focus('table_2');
      query('[data-attendee-id="att_04"] .guest-pin').click();
      await settle();

      expect(roster.byId().get('att_04')?.pinned).toBe(true);
      expect(query('[data-attendee-id="att_04"] .guest-pin').getAttribute('aria-pressed')).toBe(
        'true',
      );
    });

    it('unassigns a guest and offers to undo it', async () => {
      await focus('table_2');
      query('[data-attendee-id="att_11"] .guest-unassign').click();
      await settle();

      expect(roster.byId().get('att_11')?.tableId).toBeNull();
      expect(host.querySelector('[data-attendee-id="att_11"]')).toBeNull();
      expect(snackOpen).toHaveBeenCalledExactlyOnceWith('Tomás Rivera unassigned', 'Undo', {
        duration: 6_000,
        panelClass: 'vg-undo-notice',
      });

      snackAction.next();
      await settle();
      expect(roster.byId().get('att_11')?.tableId).toBe('table_2');
    });

    it('removes T6 and shows an undo notice whose action brings the table and its seats back', async () => {
      await focus('table_6');
      query('.remove').click();
      await settle();

      expect(floorPlan.tableById().has('table_6')).toBe(false);
      expect(roster.byId().get('att_20')?.tableId).toBeNull();
      expect(snackOpen).toHaveBeenCalledExactlyOnceWith('T6 removed', 'Undo', {
        duration: 6_000,
        panelClass: 'vg-undo-notice',
      });
      expect(host.querySelector('vg-table-inspector')).toBeNull();
      expect(context.names()).toEqual([]);
      expect(acl.approvals()).toHaveLength(0);

      snackAction.next();
      await settle();

      expect(floorPlan.tableById().get('table_6')).toMatchObject({
        label: 'T6 · Press & Community',
      });
      expect(roster.byId().get('att_20')?.tableId).toBe('table_6');
      expect(roster.byId().get('att_21')?.tableId).toBe('table_6');
    });

    it('closes the inspector', async () => {
      await focus('table_2');
      query('.close').click();
      await settle();

      expect(floorPlan.focusedTableId()).toBeNull();
      expect(host.querySelector('vg-table-inspector')).toBeNull();
    });
  });
});
