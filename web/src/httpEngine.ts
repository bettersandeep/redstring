// Remote RelateDB HTTP Query API v2 adapter (`relate serve --http PORT`).
// Keeps large .rl stores on an internal server while RedString renders subgraphs in the browser.
import type { AgentEngine } from './agent';
import type { QueryRun } from './relateEngine';

export interface RemoteRelateConfig {
  baseUrl: string;
  dbName?: string;
  authHeader?: string;
}

export class RemoteRelateClient implements AgentEngine {
  private readonly baseUrl: string;
  private readonly dbName: string;
  private readonly authHeader?: string;

  constructor(config: RemoteRelateConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.dbName = config.dbName ?? 'relate';
    this.authHeader = config.authHeader;
  }

  async health(): Promise<{ ok: boolean; error?: string }> {
    try {
      const headers: Record<string, string> = {};
      if (this.authHeader) headers.Authorization = this.authHeader;
      const res = await fetch(`${this.baseUrl}/`, { headers });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async runRead(label: string, cypher: string, params?: Record<string, unknown>): Promise<QueryRun> {
    return this.execute(label, cypher, params, 'Read');
  }

  async run(label: string, cypher: string, params?: Record<string, unknown>): Promise<QueryRun> {
    return this.execute(label, cypher, params, 'Write');
  }

  private async execute(
    label: string,
    cypher: string,
    params: Record<string, unknown> | undefined,
    accessMode: 'Read' | 'Write',
  ): Promise<QueryRun> {
    const t0 = performance.now();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.authHeader) headers.Authorization = this.authHeader;
    try {
      const res = await fetch(`${this.baseUrl}/db/${encodeURIComponent(this.dbName)}/query/v2`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          statement: cypher,
          parameters: params ?? {},
          accessMode,
        }),
      });
      const elapsedMs = Number((performance.now() - t0).toFixed(1));
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { label, cypher, elapsedMs, rows: [], error: `Server HTTP ${res.status}: ${text.slice(0, 200)}` };
      }
      const payload = (await res.json()) as {
        data?: { fields?: string[]; values?: unknown[][] };
        errors?: Array<{ message?: string }>;
      };
      if (payload.errors && payload.errors.length > 0) {
        return { label, cypher, elapsedMs, rows: [], error: payload.errors.map((e) => e.message).join('; ') };
      }
      const fields = payload.data?.fields ?? [];
      const values = payload.data?.values ?? [];
      const rows: Array<Record<string, unknown>> = [];
      for (const vals of values) {
        const row: Record<string, unknown> = {};
        for (let i = 0; i < fields.length; i++) {
          row[fields[i]] = vals[i];
        }
        rows.push(row);
      }
      return { label, cypher, elapsedMs, rows, error: null };
    } catch (err) {
      return {
        label,
        cypher,
        elapsedMs: Number((performance.now() - t0).toFixed(1)),
        rows: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/** Read optional remote server URL from `?server=http://...` or `VITE_RELATE_HTTP_URL`. */
export function resolveRemoteServerUrl(): string | null {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('server');
    if (param && param.trim()) return param.trim();
  }
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_RELATE_HTTP_URL;
  return envUrl && envUrl.trim() ? envUrl.trim() : null;
}
