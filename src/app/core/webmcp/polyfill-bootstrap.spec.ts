import { installWebMCP } from '@mcp-b/webmcp-polyfill';
import { FakeModelContext } from '../../../testing/fake-model-context';
import { prepareWebMcpRuntime } from './polyfill-bootstrap';
import type { ModelContextLike } from './webmcp-runtime';

vi.mock('@mcp-b/webmcp-polyfill', () => ({ installWebMCP: vi.fn() }));

const installMock = vi.mocked(installWebMCP);

/** A document or navigator that only carries `modelContext`, so the global fake context is never seen. */
function host(modelContext?: unknown): Document & Navigator {
  return (modelContext === undefined ? {} : { modelContext }) as unknown as Document & Navigator;
}

describe('prepareWebMcpRuntime', () => {
  beforeEach(() => {
    installMock.mockReset();
  });

  it('uses a native context without loading the polyfill', async () => {
    const native = new FakeModelContext();

    const runtime = await prepareWebMcpRuntime(host(native), host());

    expect(runtime.mode).toBe('native');
    expect(runtime.context).toBe(native);
    expect(runtime.tap?.mode).toBe('intercept');
    expect(installMock).not.toHaveBeenCalled();
  });

  it('also finds a native context on navigator', async () => {
    const native = new FakeModelContext();

    const runtime = await prepareWebMcpRuntime(host(), host(native));

    expect(runtime.mode).toBe('native');
    expect(runtime.context).toBe(native);
    expect(installMock).not.toHaveBeenCalled();
  });

  it('installs the polyfill when there is no context and reports polyfill mode', async () => {
    const doc = host();
    const installed = new FakeModelContext();
    installMock.mockImplementation(() => {
      Object.defineProperty(doc, 'modelContext', { value: installed, configurable: true });
    });

    const runtime = await prepareWebMcpRuntime(doc, host());

    expect(installMock).toHaveBeenCalledTimes(1);
    expect(runtime.mode).toBe('polyfill');
    expect(runtime.context).toBe(installed);
    expect(runtime.tap).not.toBeNull();
  });

  it('records tools registered after the runtime is prepared', async () => {
    const doc = host();
    const installed = new FakeModelContext();
    installMock.mockImplementation(() => {
      Object.defineProperty(doc, 'modelContext', { value: installed, configurable: true });
    });

    const runtime = await prepareWebMcpRuntime(doc, host());
    await (runtime.context as ModelContextLike).registerTool({
      name: 'inspect_venue_state',
      description: 'Inspect',
      execute: () => ({}),
    });

    expect(runtime.tap?.snapshot().map((entry) => entry.name)).toEqual(['inspect_venue_state']);
  });

  it('reports unavailable when the polyfill installs nothing (insecure context)', async () => {
    installMock.mockImplementation(() => undefined);

    const runtime = await prepareWebMcpRuntime(host(), host());

    expect(installMock).toHaveBeenCalledTimes(1);
    expect(runtime).toEqual({ mode: 'unavailable', context: null, tap: null });
  });

  it('reports unavailable, and warns, when installing the polyfill throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    installMock.mockImplementation(() => {
      throw new TypeError('Cannot install WebMCP on this realm');
    });

    const runtime = await prepareWebMcpRuntime(host(), host());

    expect(runtime).toEqual({ mode: 'unavailable', context: null, tap: null });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ignores a modelContext that cannot register tools', async () => {
    installMock.mockImplementation(() => undefined);

    const runtime = await prepareWebMcpRuntime(host({}), host());

    expect(runtime.mode).toBe('unavailable');
  });
});
