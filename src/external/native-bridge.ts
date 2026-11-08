import type { ExternalApplicationService } from './application-service';
import { z } from 'zod';
import { EXTERNAL_PROTOCOL_VERSION, externalError } from './contracts';

const callSchema = z.object({
  kind: z.literal('call'),
  version: z.literal(EXTERNAL_PROTOCOL_VERSION),
  id: z.string().uuid(),
  credentials: z.unknown(),
  request: z.unknown()
}).strict();

export interface NativeBridgePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export interface NativeBridgeStatus {
  state: 'disabled' | 'connecting' | 'connected' | 'unavailable' | 'version_mismatch';
  message: string;
}

export class ExternalNativeBridge {
  private port?: NativeBridgePort;
  private state: NativeBridgeStatus = { state: 'disabled', message: '外部 AI 连接尚未开启' };
  private instanceId = '';
  private connectingSince = 0;

  constructor(private readonly dependencies: {
    application: ExternalApplicationService;
    connect: () => NativeBridgePort;
    retry: () => Promise<void>;
    clearRetry: () => Promise<unknown>;
  }) {}

  async refresh(): Promise<void> {
    try {
      await this.connect();
    } catch {
      const previous = this.port;
      this.port = undefined;
      try { previous?.disconnect(); } catch { /* 连接已失效时不影响其他后台功能。 */ }
      this.state = { state: 'unavailable', message: '本机组件未连接，请检查安装后重试' };
      await this.dependencies.retry().catch(() => undefined);
    }
  }

  private async connect(): Promise<void> {
    const access = await this.dependencies.application.status();
    if (!access.enabled) {
      const previous = this.port;
      this.port = undefined;
      previous?.disconnect();
      this.state = { state: 'disabled', message: '外部 AI 连接尚未开启' };
      await this.dependencies.clearRetry();
      return;
    }
    if (this.port && this.instanceId === access.instanceId) {
      if (this.state.state === 'connecting' && Date.now() - this.connectingSince >= 15_000) {
        const previous = this.port;
        this.port = undefined;
        previous.disconnect();
        this.state = { state: 'unavailable', message: '本机组件握手超时，将自动重试' };
        await this.dependencies.retry();
      }
      return;
    }
    const previous = this.port;
    this.port = undefined;
    previous?.disconnect();
    this.port = this.dependencies.connect();
    this.instanceId = access.instanceId;
    const port = this.port;
    this.state = { state: 'connecting', message: '正在连接本机组件' };
    this.connectingSince = Date.now();
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = undefined;
      this.state = { state: 'unavailable', message: '本机组件未连接，请检查安装后重试' };
      void this.dependencies.retry().catch(() => undefined);
    });
    port.onMessage.addListener(message => {
      if (this.port !== port) return;
      const handshake = z.object({ kind: z.string() }).passthrough().safeParse(message);
      if (handshake.success && (handshake.data.kind === 'ready' || handshake.data.kind === 'error')) {
        const ready = z.object({
          kind: z.literal('ready'),
          version: z.literal(EXTERNAL_PROTOCOL_VERSION),
          instanceId: z.literal(access.instanceId)
        }).strict().safeParse(message);
        if (ready.success) {
          this.state = { state: 'connected', message: '本机组件已连接' };
          void this.dependencies.clearRetry().catch(() => undefined);
          return;
        }
        this.port = undefined;
        const incompatible = handshake.data.kind === 'ready' || handshake.data.code === 'version_mismatch';
        this.state = incompatible
          ? { state: 'version_mismatch', message: '本机组件协议不兼容，请重新安装匹配版本' }
          : { state: 'unavailable', message: '本机组件暂时不可用，请检查后重试' };
        port.disconnect();
        void this.dependencies.retry().catch(() => undefined);
        return;
      }
      const call = callSchema.safeParse(message);
      if (!call.success || this.state.state !== 'connected') return;
      void this.dependencies.application.execute(call.data.credentials, call.data.request).then(result => {
        if (this.port === port) port.postMessage({ kind: 'result', id: call.data.id, result });
      }).catch(() => {
        if (this.port === port) port.postMessage({
          kind: 'result', id: call.data.id, result: externalError('unavailable', '收藏服务暂时不可用')
        });
      });
    });
    port.postMessage({ kind: 'hello', version: EXTERNAL_PROTOCOL_VERSION, instanceId: access.instanceId });
    if (this.state.state === 'connecting') await this.dependencies.retry();
  }

  status(): NativeBridgeStatus {
    return { ...this.state };
  }
}
