// The few Cloudflare Workers runtime types the relay uses (instead of a dependency on @cloudflare/workers-types).
// Checked with `npx tsc -p worker` (tsconfig.json in this folder).

interface DurableObjectId { toString(): string }
interface DurableObjectStub { fetch(req: Request): Promise<Response> }
/** calling a method of the object's class from the worker (RPC) */
type Rpc<T> = { [K in Exclude<keyof T, keyof DurableObjectStub> as T[K] extends (...a: never[]) => unknown ? K : never]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never };
interface DurableObjectNamespace<T = unknown> { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): DurableObjectStub & Rpc<T> }
interface Fetcher { fetch(req: Request): Promise<Response> }
interface R2Bucket {
  get(key: string): Promise<{ body: ReadableStream; size: number } | null>;
  put(key: string, value: ArrayBuffer | Blob): Promise<unknown>;
  delete(keys: string[]): Promise<void>;
}
interface RateLimit { limit(o: { key: string }): Promise<{ success: boolean }> }

interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  sql: { exec(query: string, ...values: (string | number | null)[]): { toArray(): Record<string, unknown>[] } };
}
interface DurableObjectState {
  waitUntil(p: Promise<unknown>): void;
  storage: DurableObjectStorage;
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
  getTags(ws: WebSocket): string[];
}

declare class WebSocketPair { 0: WebSocket; 1: WebSocket }
interface WebSocket { accept(): void }
interface ResponseInit { webSocket?: WebSocket | null }

declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}
