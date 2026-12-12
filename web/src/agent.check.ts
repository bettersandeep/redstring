// Run: npx esbuild src/agent.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-agent.mjs && node /tmp/rs-agent.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { RedStringEngine, isAgentActor } from './relateEngine';
import { runTool, type AgentEngine } from './agentTools';
import skill from './generated/skill';
import { SYSTEM } from './agent';

assert.equal(skill, readFileSync('../skills/redstring-investigator/SKILL.md', 'utf8'), 'src/generated/skill.ts is stale: run npm run gen:skill');

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();
await engine.initFresh();
engine.loadIcijBundle(JSON.parse(readFileSync('public/data/bridge_atlas.json', 'utf8')));
const agent: AgentEngine = {
  run: async (l, c, p) => engine.run(l, c, p),
  runRead: async (l, c, p) => engine.runRead(l, c, p),
};
const count = () => Number(engine.run('count', 'MATCH (n) RETURN count(n) AS c').rows[0].c);

const schema = await runTool(agent, 'get_schema', {});
assert.equal(schema.isError, false);
const s = JSON.parse(schema.content);
assert.ok(s.nodes.some((n: { label: string }) => n.label === 'Entity'), 'schema lists Entity');
assert.ok(!schema.content.includes('"emb"'), 'schema hides embeddings');

const before = count();
const write = await runTool(agent, 'read_cypher', { statement: "CREATE (x:Entity {id: 'X-INJECTED'}) RETURN x.id" });
assert.equal(write.isError, true, 'read_cypher refuses a write');
assert.equal(count(), before, 'the refused write changed nothing');

const read = await runTool(agent, 'read_cypher', {
  statement: "MATCH (e:Entity) WHERE e.name CONTAINS 'QUANTOCK' RETURN e.id AS id, e.name AS name, {id: e.id, emb: [1, 2]} AS m",
});
assert.equal(read.isError, false, read.content);
assert.ok(read.ids.includes('10076801'), `QUANTOCK id on the board: ${read.ids}`);
assert.ok(!read.content.includes('"emb"'), 'row values hide embeddings');

const many = await runTool(agent, 'read_cypher', { statement: 'UNWIND range(1, 150) AS i RETURN i' });
assert.equal(JSON.parse(many.content).truncated_to, 100);
assert.equal(many.rows, 150);

assert.equal((await runTool(agent, 'read_cypher', {})).isError, true, 'missing statement');
assert.equal((await runTool(agent, 'read_cypher', { statement: 'RETURN 1', parameters: [1] })).isError, true, 'array parameters');
assert.match((await runTool(agent, 'read_cypher', { statement: 'RETURN $x AS x', parameters: { $x: 7 } })).content, /7/, '$-prefixed parameter keys');
assert.equal((await runTool(agent, 'read_cypher', { statement: 'RETURN 1 AS x', parameters: null })).isError, false, 'null parameters');
assert.equal((await runTool(agent, 'drop_everything', {})).isError, true, 'unknown tool');

// The stamp template from SKILL.md, through write_cypher.
const stamp = await runTool(agent, 'write_cypher', {
  statement: `MATCH (t {id: $target}) WHERE NOT t:Judgment
OPTIONAL MATCH (old:Judgment {id: $id}) DETACH DELETE old
WITH DISTINCT t
CREATE (j:Judgment {id: $id, actor: 'agent:claude', status: $status, note: $note, cites: $cites, created_at: $created_at})-[:DECIDED]->(t)
RETURN j.id, j.cites`,
  parameters: { target: '10076801', id: 'J-agent-claude-CHECK-10076801', status: 'NEEDS_REVIEW', note: 'check', cites: ['10076801'], created_at: '2026-12-10T00:00:00Z' },
});
assert.equal(stamp.isError, false, stamp.content);
const js = engine.judgments('10076801').filter((j) => isAgentActor(j.actor));
assert.equal(js.length, 1, 'the agent judgment is visible to the app');
// Ollama's default context is 4,096 tokens; a longer prompt pushes the analyst's question out (about 4 characters a token).
assert.ok(!SYSTEM.includes('## Convicted exposure') && SYSTEM.includes('## Stamp a judgment'), 'browser prompt drops only the exposure section');
assert.ok(SYSTEM.length < 9000, `browser prompt is ${SYSTEM.length} characters; keep it under 9,000 so the question fits a 4,096-token context`);
console.log(`agent tools OK: schema ${s.nodes.length} labels, read ${read.rows} rows, ${read.ids.length} on board, stamp ${js[0].id}`);
