import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalApplicationService } from '../../src/external/application-service';
import { ExternalNativeBridge } from '../../src/external/native-bridge';

function setup() {
  const values: Record<string, unknown> = {};
  const application = new ExternalApplicationService({
    storage: {
      get: async key => ({ [key]: values[key] }),
      set: async items => { Object.assign(values, items); }
    },
    loadLibrary: async () => ({
      nodes: [{ id: 'work', parentId: '', index: 0, title: '工作' }],
      metadata: []
    })
  });
  const messages: unknown[] = [];
  const listeners = new Set<(message: unknown) => void>();
  const disconnected = new Set<() => void>();
  const port = {
    postMessage: (message: unknown) => { messages.push(message); },
    disconnect: vi.fn(),
    onMessage: { addListener: (listener: (message: unknown) => void) => { listeners.add(listener); } },
    onDisconnect: { addListener: (listener: () => void) => { disconnected.add(listener); } }
  };
  const connect = vi.fn(() => port);
  const retry = vi.fn(async () => undefined);
  const clearRetry = vi.fn(async () => undefined);
  const bridge = new ExternalNativeBridge({ application, connect, retry, clearRetry });
  return {
    application, bridge, connect, port, messages, retry, clearRetry,
    emit: (message: unknown) => { for (const listener of listeners) listener(message); },
    disconnect: () => { for (const listener of disconnected) listener(); }
  };
}

describe('external native bridge', () => {
  beforeEach(() => vi.stubGlobal('crypto', webcrypto));
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('does not start an optional native component until the user enables it', async () => {
    const { bridge, connect } = setup();

    await bridge.refresh();

    expect(connect).not.toHaveBeenCalled();
    expect(bridge.status().state).toBe('disabled');
  });

  it('handshakes with the chosen browser and dispatches authenticated read requests', async () => {
    const { application, bridge, connect, messages, emit } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    const credentials = await application.pair({ name: 'AI', folderIds: ['work'], includeNotes: false });

    await bridge.refresh();
    expect(messages).toEqual([{ kind: 'hello', version: 1, instanceId: credentials.instanceId }]);
    expect(bridge.status().state).toBe('connecting');
    emit({ kind: 'ready', version: 1, instanceId: credentials.instanceId });
    expect(bridge.status().state).toBe('connected');
    const id = crypto.randomUUID();
    emit({ kind: 'call', version: 1, id, credentials, request: { tool: 'siftmark_status', input: {} } });

    await vi.waitFor(() => expect(messages).toContainEqual({
      kind: 'result', id,
      result: expect.objectContaining({ ok: true, data: expect.objectContaining({ profileName: '工作浏览器' }) })
    }));
    await bridge.refresh();
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('recovers a dropped connection and disconnects immediately when disabled', async () => {
    const { application, bridge, connect, disconnect, port, retry, clearRetry } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    await bridge.refresh();
    disconnect();

    expect(bridge.status().state).toBe('unavailable');
    await vi.waitFor(() => expect(retry).toHaveBeenCalled());
    await bridge.refresh();
    expect(connect).toHaveBeenCalledTimes(2);
    await application.configure({ enabled: false, profileName: '工作浏览器' });
    await bridge.refresh();

    expect(port.disconnect).toHaveBeenCalled();
    expect(bridge.status().state).toBe('disabled');
    expect(clearRetry).toHaveBeenCalled();
    await bridge.refresh();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('rejects an incompatible native component without accepting requests', async () => {
    const { application, bridge, emit, port } = setup();
    const access = await application.configure({ enabled: true, profileName: '工作浏览器' });
    await bridge.refresh();
    emit({ kind: 'ready', version: 999, instanceId: access.instanceId });

    expect(bridge.status().state).toBe('version_mismatch');
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('isolates a missing native host from the rest of the extension', async () => {
    const { application, bridge, connect, retry } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    connect.mockImplementation(() => { throw new Error('Native host unavailable'); });

    await expect(bridge.refresh()).resolves.toBeUndefined();

    expect(bridge.status().state).toBe('unavailable');
    expect(retry).toHaveBeenCalled();
  });

  it('times out a stalled handshake and schedules another connection attempt', async () => {
    const { application, bridge, port, retry } = setup();
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    await bridge.refresh();
    expect(bridge.status().state).toBe('connecting');
    expect(retry).toHaveBeenCalled();

    now += 31_000;
    await bridge.refresh();

    expect(bridge.status().state).toBe('unavailable');
    expect(port.disconnect).toHaveBeenCalled();
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a busy native pipe from a protocol version mismatch', async () => {
    const { application, bridge, emit } = setup();
    await application.configure({ enabled: true, profileName: '工作浏览器' });
    await bridge.refresh();
    emit({ kind: 'error', code: 'pipe_unavailable' });

    expect(bridge.status().state).toBe('unavailable');
  });
});
