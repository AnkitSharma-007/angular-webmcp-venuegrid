import {
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  InjectionToken,
  createEnvironmentInjector,
  declareExperimentalWebMcpTool,
  inject,
  provideExperimentalWebMcpTools,
  signal,
  type WebMcpToolDescriptor,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, provideExperimentalWebMcpForms, required } from '@angular/forms/signals';
import { provideRouter, withAutoCleanupInjectors } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { FakeModelContext } from './fake-model-context';

/**
 * Framework contract spikes S1-S8 (Phase 0). They use only dummy `spike_*` tool names and exercise
 * Angular's experimental WebMCP API against `FakeModelContext`. No application code is involved.
 */

function context(): FakeModelContext {
  return globalThis.__vgFakeModelContext as FakeModelContext;
}

function spikeTool(
  name: string,
  overrides: Partial<WebMcpToolDescriptor> = {},
): WebMcpToolDescriptor {
  return { name, description: `Spike tool ${name}`, execute: () => ({ ok: true }), ...overrides };
}

function createInjector(
  ...providers: Parameters<typeof createEnvironmentInjector>[0]
): EnvironmentInjector {
  return createEnvironmentInjector(providers, TestBed.inject(EnvironmentInjector));
}

@Component({
  selector: 'vg-spike-tool-host',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SpikeToolHost {
  readonly registration: Promise<void> = declareExperimentalWebMcpTool(
    spikeTool('spike_component'),
  );
}

@Component({
  selector: 'vg-spike-page',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SpikePage {}

@Component({
  selector: 'vg-spike-form-host',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SpikeFormHost {
  readonly submitted = signal(0);
  private readonly model = signal({ firstName: 'Ada', lastName: 'Lovelace', tags: ['guest'] });

  readonly attendeeForm = form(
    this.model,
    (path) => {
      required(path.firstName);
      required(path.lastName);
    },
    {
      experimentalWebMcpTool: { name: 'spike_form', description: 'Spike form tool' },
      submission: {
        action: async () => {
          this.submitted.update((count) => count + 1);
          return undefined;
        },
      },
    },
  );
}

describe('Angular WebMCP API spikes', () => {
  it('S1: provideExperimentalWebMcpTools registers in an environment injector and unregisters on destroy', () => {
    const injector = createInjector(provideExperimentalWebMcpTools([spikeTool('spike_env')]));

    expect(context().names()).toEqual(['spike_env']);

    injector.destroy();

    expect(context().names()).toEqual([]);
  });

  it('S2: declareExperimentalWebMcpTool in a component unregisters on destroy and can register again', async () => {
    const first = TestBed.createComponent(SpikeToolHost);
    await expect(first.componentInstance.registration).resolves.toBeUndefined();
    expect(context().names()).toEqual(['spike_component']);

    first.destroy();
    expect(context().names()).toEqual([]);

    const second = TestBed.createComponent(SpikeToolHost);
    await expect(second.componentInstance.registration).resolves.toBeUndefined();
    expect(context().names()).toEqual(['spike_component']);
    second.destroy();
  });

  it('S3: execute can inject() a token synchronously', async () => {
    const GREETING = new InjectionToken<string>('spike-greeting');
    const injector = createInjector(
      { provide: GREETING, useValue: 'hello' },
      provideExperimentalWebMcpTools([
        spikeTool('spike_inject', { execute: () => ({ greeting: inject(GREETING) }) }),
      ]),
    );

    await expect(context().invoke('spike_inject', {})).resolves.toEqual({ greeting: 'hello' });

    injector.destroy();
  });

  it('S4: client.signal is an AbortSignal that aborts when the injector is destroyed mid-execution', async () => {
    let captured: AbortSignal | undefined;
    const injector = createInjector(
      provideExperimentalWebMcpTools([
        spikeTool('spike_signal', {
          execute: (_input, client) => {
            captured = client.signal;
            return new Promise((resolve) => {
              client.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
            });
          },
        }),
      ]),
    );

    const pending = context().invoke('spike_signal', {});
    expect(captured).toBeInstanceOf(AbortSignal);
    expect(captured?.aborted).toBe(false);

    injector.destroy();

    expect(captured?.aborted).toBe(true);
    await expect(pending).resolves.toBe('aborted');
  });

  it('S5: a Symbol key on the client survives into execute', async () => {
    const SOURCE = Symbol('spike.source');
    let seen: unknown;
    const injector = createInjector(
      provideExperimentalWebMcpTools([
        spikeTool('spike_symbol', {
          execute: (_input, client) => {
            seen = (client as unknown as Record<symbol, unknown>)[SOURCE];
            return { ok: true };
          },
        }),
      ]),
    );

    await context().invoke('spike_symbol', {}, { [SOURCE]: 'dev_simulator' });

    expect(seen).toBe('dev_simulator');
    injector.destroy();
  });

  it('S6: outputSchema attached with Object.assign reaches the model context', () => {
    const outputSchema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const descriptor = Object.assign(spikeTool('spike_output'), { outputSchema });
    const injector = createInjector(provideExperimentalWebMcpTools([descriptor]));

    expect(context().tool('spike_output')?.outputSchema).toEqual(outputSchema);
    injector.destroy();
  });

  it('S7: withAutoCleanupInjectors unregisters route tools when the route is left', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            {
              path: 'a',
              component: SpikePage,
              providers: [provideExperimentalWebMcpTools([spikeTool('spike_route_a')])],
            },
            { path: 'b', component: SpikePage },
          ],
          withAutoCleanupInjectors(),
        ),
      ],
    });
    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl('/a');
    expect(context().names()).toEqual(['spike_route_a']);

    await harness.navigateByUrl('/b');
    expect(context().names()).toEqual([]);
  });

  describe('S8: Signal Form tool', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({ providers: [provideExperimentalWebMcpForms()] });
    });

    it('registers after the form mounts with a schema inferred from the model', async () => {
      const fixture = TestBed.createComponent(SpikeFormHost);
      await fixture.whenStable();

      const tool = context().tool('spike_form');
      expect(tool).toBeDefined();
      const schema = tool?.inputSchema as {
        properties: Record<string, unknown>;
        required?: string[];
      };
      expect(schema.properties['tags']).toEqual({ type: 'array', items: { type: 'string' } });
      expect(schema.required).toEqual(expect.arrayContaining(['firstName', 'lastName']));

      fixture.destroy();
      expect(context().names()).toEqual([]);
    });

    it.each([
      ['an empty string', ''],
      ['null', null],
    ])(
      'reports %s in a required field as text starting with "Form submission failed"',
      async (_label, blank) => {
        const fixture = TestBed.createComponent(SpikeFormHost);
        await fixture.whenStable();

        const failure = (await context().invoke('spike_form', {
          firstName: blank,
          lastName: 'Lovelace',
          tags: ['guest'],
        })) as {
          content: { type: string; text: string }[];
        };

        expect(failure.content[0].text).toBe('Form submission failed:\nfirstName: required');
        expect(fixture.componentInstance.submitted()).toBe(0);
        fixture.destroy();
      },
    );

    it('submits a valid payload and returns the built-in success text', async () => {
      const fixture = TestBed.createComponent(SpikeFormHost);
      await fixture.whenStable();

      const success = (await context().invoke('spike_form', {
        firstName: 'Grace',
        lastName: 'Hopper',
        tags: ['vip'],
      })) as {
        content: { text: string }[];
      };

      expect(success.content[0].text).toBe('Form submitted successfully.');
      expect(fixture.componentInstance.submitted()).toBe(1);
      fixture.destroy();
    });

    it('does NOT flag an absent key: required() only sees blank values, so the app must validate with Zod', async () => {
      const fixture = TestBed.createComponent(SpikeFormHost);
      await fixture.whenStable();

      const result = (await context().invoke('spike_form', {
        lastName: 'Lovelace',
        tags: ['guest'],
      })) as {
        content: { text: string }[];
      };

      // Observed on Angular 22.3.0. If a later Angular version rejects this, the spike will fail and
      // the attendee form can drop its own strict check of the agent payload.
      expect(result.content[0].text).toBe('Form submitted successfully.');
      expect(fixture.componentInstance.submitted()).toBe(1);
      fixture.destroy();
    });
  });
});
