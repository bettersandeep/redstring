// Live investigator agent: Claude with the same three tools as the Relate MCP server, run against the in-browser Relate store.
import type Anthropic from '@anthropic-ai/sdk';
import skill from '../../skills/redstring-investigator/SKILL.md?raw';
import { runTool, type AgentEngine } from './agentTools';

export const AGENT_MODEL = 'claude-opus-5-5';
// ponytail: hard cap on model turns bounds what one question can cost on the judge's key; raise it if real questions run out.
const MAX_TURNS = 16;
export type AgentEvent =
  | { kind: 'note'; text: string }
  | { kind: 'tool'; tool: string; statement: string; rows: number; error: string | null; ids: string[]; elapsedMs: number }
  | { kind: 'answer'; text: string }
  | { kind: 'error'; text: string };

const BROWSER_NOTE = `## Where you run now

You run inside the RedString web app, not over MCP.
The case the analyst has open is loaded in Relate (WASM) in their browser tab, and your three tools run Cypher on it directly.
\`read_cypher\` runs in Relate's read access mode: the engine refuses any write.
\`write_cypher\` is available because the workspace is the analyst's own local copy.
Write only to stamp your own (:Judgment) as in "Stamp a judgment", with actor 'agent:claude'.
Never delete or change case data, and never change another actor's judgment.
Return node ids in your queries: every id a query returns lights up on the analyst's board.
Keep the final answer under 180 words: findings first, each with its cited path, then say whether you stamped a judgment and its id.`;

export type { AgentEngine };

export const SYSTEM = `${skill.replace(/^---[\s\S]*?---\s*/, '')}\n\n${BROWSER_NOTE}`;

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_schema',
    description: 'Labels with counts and property keys, and relationship types with their endpoint labels. Call it first.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_cypher',
    description: 'Run one read-only Cypher statement on the case. Returns at most 100 rows as JSON.',
    input_schema: {
      type: 'object',
      properties: {
        statement: { type: 'string', description: 'One Cypher statement.' },
        parameters: { type: 'object', description: 'Optional $parameters.' },
      },
      required: ['statement'],
    },
  },
  {
    name: 'write_cypher',
    description: 'Run one writing Cypher statement on the analyst’s local case copy. Use it only to stamp your own (:Judgment).',
    input_schema: {
      type: 'object',
      properties: {
        statement: { type: 'string', description: 'One Cypher statement.' },
        parameters: { type: 'object', description: 'Optional $parameters.' },
      },
      required: ['statement'],
    },
  },
];

export interface AgentRun {
  apiKey: string;
  engine: AgentEngine;
  /** The conversation so far; this call appends to it, so a follow-up question keeps context. */
  messages: Anthropic.Beta.BetaMessageParam[];
  question: string;
  onEvent: (e: AgentEvent) => void;
  signal?: AbortSignal;
}

/** One question: loop model turns and tool calls until Claude answers, refuses, or hits the turn cap. */
export async function runAgent({ apiKey, engine, messages, question, onEvent, signal }: AgentRun): Promise<void> {
  const { default: AnthropicSdk } = await import('@anthropic-ai/sdk');
  // The key stays in this tab's memory and goes only to api.anthropic.com.
  const client = new AnthropicSdk({ apiKey, dangerouslyAllowBrowser: true });
  const start = messages.length;
  messages.push({ role: 'user', content: `${question}\n\n(Current time: ${new Date().toISOString()})` });
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const res = await client.beta.messages.create(
        {
          model: AGENT_MODEL,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
          fallbacks: 'default',
          thinking: { type: 'adaptive', display: 'updates' },
          output_config: { effort: 'medium' },
          cache_control: { type: 'ephemeral' },
          system: SYSTEM,
          tools: TOOLS,
          messages,
        },
        { signal },
      );
      // Thinking blocks go back unchanged on the next turn.
      messages.push({ role: 'assistant', content: res.content });
      for (const b of res.content) {
        if (b.type === 'thinking' && b.thinking.trim()) onEvent({ kind: 'note', text: b.thinking.trim() });
      }
      if (res.stop_reason === 'refusal') {
        onEvent({ kind: 'error', text: `Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : '.'}` });
        return;
      }
      if (res.stop_reason === 'pause_turn') continue;
      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || calls.length === 0) {
        const text = res.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        if (res.stop_reason === 'max_tokens') onEvent({ kind: 'error', text: 'The answer hit the length limit.' });
        onEvent({ kind: 'answer', text: text || '(no text answer)' });
        return;
      }
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        const out = await runTool(engine, call.name, call.input);
        onEvent({ kind: 'tool', tool: call.name, statement: out.statement, rows: out.rows, error: out.isError ? out.content : null, ids: out.ids, elapsedMs: out.elapsedMs });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: out.content, is_error: out.isError });
      }
      // All results of one turn go back in one user message.
      messages.push({ role: 'user', content: results });
    }
    messages.length = start;
    onEvent({ kind: 'error', text: `Stopped after ${MAX_TURNS} model turns. Ask a narrower question.` });
  } catch (err) {
    if (signal?.aborted || err instanceof AnthropicSdk.APIUserAbortError) {
      onEvent({ kind: 'error', text: 'Stopped.' });
    } else if (err instanceof AnthropicSdk.AuthenticationError) {
      onEvent({ kind: 'error', text: 'Anthropic rejected this API key.' });
    } else if (err instanceof AnthropicSdk.PermissionDeniedError) {
      onEvent({ kind: 'error', text: `This key cannot use ${AGENT_MODEL}.` });
    } else if (err instanceof AnthropicSdk.RateLimitError) {
      onEvent({ kind: 'error', text: 'Rate limited by Anthropic. Wait a moment and ask again.' });
    } else if (err instanceof AnthropicSdk.APIError) {
      onEvent({ kind: 'error', text: `Anthropic API error ${err.status ?? ''}: ${err.message}` });
    } else {
      onEvent({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
    // A failed question leaves no half turn behind, so the next question starts from valid history.
    messages.length = start;
  }
}
