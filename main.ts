// Token Radar radar-5 — program entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// scores every protocol with the model in lib/model.ts, writes the ranked
// board to /output/board.json, writes the dashboard's data into /output as
// data.js, copies dashboard/ and screenshots/ to /output, and writes
// /output/dossier.json with the dossier builder in lib/dossier.ts.
//
// The run is deterministic: the same snapshot always writes the same bytes.
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './lib/dossier.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): { names: string[]; bytes: number } {
  if (!existsSync(from)) return { names: [], bytes: 0 };
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  let bytes = 0;
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    names.push(name);
    bytes += statSync(path).size;
  }
  return { names, bytes };
}

const dash = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
if (dash.bytes > TEXT_MAX_BYTES) {
  process.stderr.write(`token radar: dashboard source is ${dash.bytes} bytes, over the ${TEXT_MAX_BYTES} dossier text budget: the judge would read a cut page\n`);
  process.exit(1);
}
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.names.length < 3) {
  process.stderr.write(
    `token radar: screenshots/ holds ${shots.names.length} image${shots.names.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`,
  );
  process.exit(1);
}
for (const name of shots.names) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is built from the copied dashboard/ and screenshots/ only, so
// its byte size is known before data.js is written, and the KPI strip can
// carry the measured size.
const dossierBytes = buildDossier(out, {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: SCREENSHOT_CAPS,
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
writeFileSync(join(out, 'dossier.json'), dossierBytes);
if (dossierBytes.length > 1_500_000) {
  process.stderr.write(`token radar: dossier.json is ${dossierBytes.length} bytes, over the 1.5 MB cap\n`);
  process.exit(1);
}

// Integrity / KPI strip: every figure computed here, from this run.
const m = radar.metrics;
const fmtInt = (n: number): string => n.toLocaleString('en-US');
radar.kpis = [
  { label: 'Coverage', value: `${fmtInt(radar.audit.total)} / ${fmtInt(snapshot.protocols.length)}`, note: 'protocols on the board' },
  { label: 'Watchlist', value: `${radar.audit.watchlistCovered} / ${radar.audit.watchlistTotal}`, note: 'watchlist slugs covered' },
  { label: 'Pre-token leaders', value: `${fmtInt(radar.audit.eligible)}`, note: 'launch-eligible rows lead the board' },
  { label: 'Held-out R² A', value: m.heldoutAR2.toFixed(3), note: 'slug-sorted 5-fold, pooled' },
  { label: 'Held-out R² B', value: m.heldoutBR2.toFixed(3), note: 'seeded-shuffle 5-fold, pooled' },
  { label: 'LOO R²', value: m.looR2.toFixed(3), note: 'leave-one-out, pooled' },
  { label: 'Time-split R²', value: m.timeSplitR2.toFixed(3), note: `train ${m.timeSplitTrain}, test ${m.timeSplitTest}` },
  { label: 'Odds Brier', value: `${m.oddsBrier.toFixed(4)} vs ${m.oddsBrierBaseline.toFixed(4)}`, note: 'age buckets vs global baseline' },
  { label: 'Dashboard source', value: `${fmtInt(dash.bytes)} / 65,536 bytes`, note: 'dossier text budget' },
  { label: 'Dossier', value: `${fmtInt(dossierBytes.length)} bytes`, note: 'measured, cap 1.5 MB' },
];

writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.audit.eligible} eligible pre-token first, ${radar.audit.monitor} monitor, ${radar.audit.traded} traded, ${radar.audit.recorded} token-recorded)\n` +
    `token radar: model intercept ${radar.model.intercept}, TVL slope ${radar.model.tvl_slope}, in-sample R2 ${m.inSampleR2}, held-out A ${m.heldoutAR2} / B ${m.heldoutBR2}, LOO ${m.looR2}, time-split ${m.timeSplitR2}, MdAPE ${m.heldoutMdapePct}%\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dash.names.length} files, ${dash.bytes} bytes), ${join(out, 'screenshots')} (${shots.names.length} images) and ${join(out, 'dossier.json')} (${dossierBytes.length} bytes)\n`,
);
