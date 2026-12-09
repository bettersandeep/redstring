import type { FreezeBlast } from './relateEngine';

export interface EvidenceCardInput {
  caseTitle: string;
  activeLens: string;
  nodeCount: number;
  edgeCount: number;
  cypher: string;
  elapsedMs: number;
  frozenId: string | null;
  freeze: FreezeBlast | null;
  mergesApplied: number;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Self-contained 800x460 printable noir evidence card. No external fonts or images. */
export function buildEvidenceCardSvg(c: EvidenceCardInput): string {
  const cypherLines = c.cypher
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const excerpt = cypherLines.slice(0, 6).map((l) => clip(l, 84));
  if (cypherLines.length > 6) excerpt.push('…');

  const freezeLine = c.freeze
    ? `${c.frozenId ?? 'Selected'}: ${c.freeze.downstreamAccounts} accts · ${c.freeze.directTransfersCut} tx · $${Math.round(c.freeze.volumeHalted).toLocaleString()}`
    : 'Not active';

  const facts: Array<[string, string]> = [
    ['ACTIVE LENS', clip(c.activeLens, 44)],
    ['CORKBOARD', `${c.nodeCount} nodes · ${c.edgeCount} edges`],
    ['QUERY TIME', `${c.elapsedMs} ms`],
    ['FREEZE BLAST', clip(freezeLine, 44)],
    ['ENTITY MERGES', String(c.mergesApplied)],
  ];

  const serif = "Georgia, 'Times New Roman', serif";
  const mono = "'Courier New', Courier, monospace";

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="460" viewBox="0 0 800 460">
  <defs>
    <radialGradient id="paper" cx="50%" cy="45%" r="75%">
      <stop offset="0%" stop-color="#FBF5E6"/>
      <stop offset="100%" stop-color="#E9DCBF"/>
    </radialGradient>
  </defs>
  <rect width="800" height="460" fill="url(#paper)"/>
  <rect x="14" y="14" width="772" height="432" fill="none" stroke="#1F2421" stroke-width="2"/>
  <rect x="20" y="20" width="760" height="420" fill="none" stroke="#1F2421" stroke-width="0.6"/>

  <text x="44" y="62" font-family="${mono}" font-size="12" letter-spacing="3" fill="#5C574D">REDSTRING · DETECTIVE EVIDENCE CARD</text>
  <text x="44" y="98" font-family="${serif}" font-size="28" font-style="italic" fill="#1F2421">${esc(clip(c.caseTitle, 40))}</text>
  <line x1="44" y1="114" x2="756" y2="114" stroke="#C63D2F" stroke-width="1.5"/>

  ${facts
    .map(
      ([k, v], i) =>
        `<text x="44" y="${144 + i * 24}" font-family="${mono}" font-size="11" letter-spacing="1.5" fill="#B87D22">${k}</text>
  <text x="180" y="${144 + i * 24}" font-family="${mono}" font-size="12.5" fill="#1F2421">${esc(v)}</text>`,
    )
    .join('\n  ')}

  <rect x="44" y="270" width="712" height="122" rx="4" fill="#1A1E1C"/>
  <text x="58" y="290" font-family="${mono}" font-size="10" letter-spacing="2" fill="#B87D22">LAST CYPHER QUERY</text>
  ${excerpt
    .map((l, i) => `<text x="58" y="${310 + i * 14}" font-family="${mono}" font-size="11" fill="#F2D28B">${esc(l)}</text>`)
    .join('\n  ')}

  <text x="44" y="420" font-family="${mono}" font-size="11" fill="#5C574D">Powered by RelateDB WASM v1.6.0 - 100% Local-First</text>
  <text x="756" y="420" text-anchor="end" font-family="${mono}" font-size="11" fill="#5C574D">${esc(new Date().toISOString().slice(0, 19).replace('T', ' '))} UTC</text>

  <g transform="translate(640 178) rotate(-14)" opacity="0.88">
    <rect x="-108" y="-38" width="216" height="76" rx="8" fill="none" stroke="#C63D2F" stroke-width="5"/>
    <rect x="-100" y="-30" width="200" height="60" rx="5" fill="none" stroke="#C63D2F" stroke-width="1.5"/>
    <text x="0" y="9" text-anchor="middle" font-family="${serif}" font-size="24" font-weight="bold" letter-spacing="2" fill="#C63D2F">SEALED CASE</text>
  </g>
</svg>
`;
}
