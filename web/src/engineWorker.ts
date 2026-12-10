/// <reference lib="webworker" />
// RelateDB runs here: an OPFS store needs a dedicated worker (FileSystemSyncAccessHandle), and bulk loads stay off the UI thread.
import { RedStringEngine } from './relateEngine';

const engine = new RedStringEngine();
// Calls run strictly in arrival order, even across the async `open`.
let queue: Promise<void> = Promise.resolve();

self.onmessage = (e: MessageEvent<{ id: number; method: string; args: unknown[] }>) => {
  const { id, method, args } = e.data;
  queue = queue.then(async () => {
    try {
      const fn = (engine as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
      const value = await fn.apply(engine, args);
      self.postMessage({ id, value, lastRun: engine.lastRun });
    } catch (err) {
      self.postMessage({ id, error: err instanceof Error ? err.message : String(err), lastRun: engine.lastRun });
    }
  });
};
