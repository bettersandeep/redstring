import type { QueryRun, RedStringEngine } from './relateEngine';

/** Every engine method, returning a promise: the engine lives in `engineWorker.ts`. */
export type EngineClient = {
  [K in keyof RedStringEngine as RedStringEngine[K] extends (...a: any[]) => any ? K : never]: RedStringEngine[K] extends (
    ...a: infer A
  ) => infer R
    ? (...a: A) => Promise<Awaited<R>>
    : never;
} & { readonly lastRun: QueryRun | null };

export function createEngineClient(): EngineClient {
  const worker = new Worker(new URL('./engineWorker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let lastRun: QueryRun | null = null;
  let seq = 0;
  worker.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string; lastRun: QueryRun | null }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    lastRun = e.data.lastRun;
    if (e.data.error !== undefined) p.reject(new Error(e.data.error));
    else p.resolve(e.data.value);
  };
  worker.onerror = (e) => {
    const err = new Error(`Engine worker failed: ${e.message}`);
    pending.forEach((p) => p.reject(err));
    pending.clear();
  };
  return new Proxy({} as EngineClient, {
    get(_, prop) {
      if (prop === 'lastRun') return lastRun;
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          const id = ++seq;
          pending.set(id, { resolve, reject });
          worker.postMessage({ id, method: prop, args });
        });
    },
  });
}
