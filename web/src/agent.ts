// Live investigator agent: any local or self-hosted OpenAI-compatible LLM (Ollama, LM Studio, internal vLLM)
// with the same three tools as the Relate MCP server, run against the in-browser Relate store.
// Zero cloud APIs, zero API keys required: case PII never leaves the analyst's machine or internal network.
import skill from './generated/skill';
import { runTool, type AgentEngine } from './agentTools';

export const DEFAULT_LOCAL_ENDPOINT = 'http://localhost:11434/v1';
export const DEFAULT_LOCAL_MODEL = 'qwen3:14b';
const MAX_TURNS = 12;

export type AgentEvent =
  | { kind: 'note'; text: string }
  | { kind: 'tool'; tool: string; statement: string; rows: number; error: string | null; ids: string[]; elapsedMs: number }
  | { kind: 'answer'; text: string }
  | { kind: 'error'; text: string };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

const BROWSER_NOTE = `## Where you run now

You run inside the RedString web app against a local or self-hosted model, not over a cloud API.
The case the analyst has open is loaded in Relate (WASM) in their browser tab, and your three tools run Cypher on it directly.
\`read_cypher\` runs in Relate's read access mode: the engine refuses any write.
\`write_cypher\` is available because the workspace is the analyst's own local copy: the case is writable for your judgment.
When the analyst asks for a judgment, stamp it with \`write_cypher\` before you answer, even when the evidence is weak (use NEEDS_REVIEW then).
Your actor name here is 'agent:local', not 'agent:claude': in the "Stamp a judgment" template use actor 'agent:local' and ids like J-agent-local-<STATUS>-<target>.
Write only to stamp your own (:Judgment).
Never delete or change case data, and never change another actor's judgment.
Return node ids in your queries: every id a query returns lights up on the analyst's board.
Keep the final answer under 180 words of plain text, no Markdown and no tags: findings first, each with its cited path, then say whether you stamped a judgment and its id.`;

export type { AgentEngine };

// Ollama loads a model with a 4,096-token context by default, and drops the analyst's question when the prompt is longer.
// The browser agent leaves out the Convicted exposure procedure (the Exposure tab runs it), which keeps the prompt inside that budget.
export const SYSTEM = `${skill.replace(/^---[\s\S]*?---\s*/, '').replace(/## Convicted exposure\n[\s\S]*?(?=\n## )/, '')}\n\n${BROWSER_NOTE}`;

const TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'get_schema',
      description: 'Labels with counts and property keys, and relationship types with their endpoint labels. Call it first.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'read_cypher',
      description: 'Run one read-only Cypher statement on the case. Returns at most 100 rows as JSON.',
      parameters: {
        type: 'object',
        properties: {
          statement: { type: 'string', description: 'One Cypher statement.' },
          parameters: { type: 'object', description: 'Optional $parameters.' },
        },
        required: ['statement'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'write_cypher',
      description: 'Run one writing Cypher statement on the analyst’s local case copy. Use it only to stamp your own (:Judgment).',
      parameters: {
        type: 'object',
        properties: {
          statement: { type: 'string', description: 'One Cypher statement.' },
          parameters: { type: 'object', description: 'Optional $parameters.' },
        },
        required: ['statement'],
      },
    },
  },
];

export function normalizeEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** True for loopback or RFC-1918 / .local / .internal hosts where PII never touches a public cloud. */
export function isLocalOrPrivateEndpoint(raw: string): boolean {
  try {
    const { hostname } = new URL(normalizeEndpoint(raw));
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]') return true;
    if (hostname.endsWith('.local') || hostname.endsWith('.internal')) return true;
    if (/^10\./.test(hostname) || /^192\.168\./.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export interface ProbeResult {
  ok: boolean;
  models: string[];
  error?: string;
}

/** Probe an OpenAI-compatible local/self-hosted server (`GET /models`). */
export async function probeLocalModels(endpoint: string, signal?: AbortSignal): Promise<ProbeResult> {
  const base = normalizeEndpoint(endpoint);
  if (!base) return { ok: false, models: [], error: 'Enter a local or self-hosted endpoint URL.' };
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 3000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(`${base}/models`, { signal: ctrl.signal });
    if (!res.ok) return { ok: false, models: [], error: `Server returned HTTP ${res.status}.` };
    const body = (await res.json()) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string; id?: string }> };
    const list = (body.data ?? body.models ?? [])
      .map((m) => String((m as { id?: string; name?: string }).id ?? (m as { name?: string }).name ?? '').trim())
      .filter(Boolean);
    return { ok: true, models: Array.from(new Set(list)) };
  } catch {
    return {
      ok: false,
      models: [],
      error: `Cannot reach ${base}. Start Ollama with CORS allowed or point to your internal vLLM URL.`,
    };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface AgentRun {
  endpoint: string;
  model: string;
  engine: AgentEngine;
  /** The conversation so far; this call appends to it, so a follow-up question keeps context. */
  messages: ChatMessage[];
  question: string;
  onEvent: (e: AgentEvent) => void;
  signal?: AbortSignal;
}

interface CompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: 'function';
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  error?: { message?: string };
}

function parseToolArgs(raw: string | undefined): unknown {
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** One question: loop local model turns and tool calls until the model answers or hits the turn cap. */
export async function runAgent({ endpoint, model, engine, messages, question, onEvent, signal }: AgentRun): Promise<void> {
  const base = normalizeEndpoint(endpoint);
  if (!base || !model.trim()) {
    onEvent({ kind: 'error', text: 'Set both a local/self-hosted endpoint URL and a model name.' });
    return;
  }
  const start = messages.length;
  let wrote = false;
  let nudged = false;
  if (messages.length === 0) {
    messages.push({ role: 'system', content: SYSTEM });
  }
  messages.push({ role: 'user', content: `${question}\n\n(Current time: ${new Date().toISOString()})` });

  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(),
          messages,
          tools: TOOLS,
          tool_choice: 'auto',
          temperature: 0.1,
        }),
        signal,
      });

      const body = (await res.json().catch(() => ({}))) as CompletionResponse;
      if (!res.ok) {
        const msg = body.error?.message ?? `HTTP ${res.status}`;
        onEvent({ kind: 'error', text: `Local model error: ${msg}` });
        messages.length = start;
        return;
      }

      const choice = body.choices?.[0];
      const msg = choice?.message;
      if (!msg) {
        onEvent({ kind: 'error', text: 'The local model returned an empty response.' });
        messages.length = start;
        return;
      }

      const thought = (msg.reasoning_content ?? msg.reasoning ?? '').trim();
      // Local reasoning can run to pages; the log shows its last lines only.
      if (thought) onEvent({ kind: 'note', text: thought.length > 280 ? `…${thought.slice(-280)}` : thought });

      const rawCalls = msg.tool_calls ?? [];
      const calls = rawCalls
        .filter((c): c is { id?: string; type?: 'function'; function: { name: string; arguments?: string } } => Boolean(c.function?.name))
        .map((c, idx) => ({
          id: c.id || `call_${turn}_${idx}`,
          type: 'function' as const,
          function: { name: c.function.name, arguments: c.function.arguments ?? '{}' },
        }));

      messages.push({
        role: 'assistant',
        content: msg.content ?? null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });

      if (calls.length === 0) {
        const text = (msg.content ?? '').replace(/<\/?final_answer>|\*\*/g, '').trim();
        // Small local models sometimes claim a stamp they never wrote: correct once, then say so.
        const claimsStamp = /\bstamped\b|J-agent-/i.test(text);
        if (claimsStamp && !wrote && !nudged) {
          nudged = true;
          messages.push({ role: 'user', content: 'You did not call write_cypher, so no judgment exists. Stamp it now with write_cypher, then answer again.' });
          continue;
        }
        if (choice?.finish_reason === 'length') onEvent({ kind: 'error', text: 'The answer hit the model length limit.' });
        onEvent({ kind: 'answer', text: text || '(no text answer)' });
        if (claimsStamp && !wrote) onEvent({ kind: 'error', text: 'The model says it stamped a judgment, but it never ran write_cypher. Nothing was written.' });
        return;
      }

      for (const call of calls) {
        const out = await runTool(engine, call.function.name, parseToolArgs(call.function.arguments));
        onEvent({
          kind: 'tool',
          tool: call.function.name,
          statement: out.statement,
          rows: out.rows,
          error: out.isError ? out.content : null,
          ids: out.ids,
          elapsedMs: out.elapsedMs,
        });
        if (call.function.name === 'write_cypher' && !out.isError) wrote = true;
        messages.push({ role: 'tool', tool_call_id: call.id, content: out.content });
      }
    }
    messages.length = start;
    onEvent({ kind: 'error', text: `Stopped after ${MAX_TURNS} model turns. Ask a narrower question.` });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      onEvent({ kind: 'error', text: 'Stopped.' });
    } else if (err instanceof TypeError) {
      onEvent({
        kind: 'error',
        text: `Cannot reach ${base}. Make sure your local server is running with CORS enabled (e.g. OLLAMA_ORIGINS="${window.location.origin}" ollama serve).`,
      });
    } else {
      onEvent({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
    messages.length = start;
  }
}
