#!/usr/bin/env node
/**
 * Reads the shadow log (state/shadow.jsonl) and prints a comparison report.
 *
 *   node scripts/shadow-report.mjs [path-to-shadow.jsonl]
 */
import { readFileSync, existsSync } from 'node:fs';

const path = process.argv[2] ?? 'state/shadow.jsonl';
if (!existsSync(path)) {
  console.error(`No shadow log at ${path}. Is SHADOW_COMPARE enabled?`);
  process.exit(1);
}

const rows = readFileSync(path, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .filter(Boolean);

const cycles = rows.filter((r) => r.type === 'cycle');
const firsts = rows.filter((r) => r.type === 'first');

const median = (values) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function fmt(ms) {
  return `${Math.round(ms)} ms`;
}

console.log('=== SHADOW REPORT ===');
console.log(`log: ${path}`);
console.log(`cycles: ${cycles.length} | first-sight events: ${firsts.length}`);
if (cycles.length) {
  const first = cycles[0].ts;
  const last = cycles[cycles.length - 1].ts;
  console.log(`period: ${first} .. ${last}`);
}

const ssrMs = cycles.map((c) => c.ssr?.ms).filter((v) => typeof v === 'number');
const gqlMs = cycles.map((c) => c.gql?.ms).filter((v) => typeof v === 'number');
const ssrCount = cycles.map((c) => c.ssr?.count).filter((v) => typeof v === 'number');
const gqlCount = cycles.map((c) => c.gql?.count).filter((v) => typeof v === 'number');
const gqlBytes = cycles.map((c) => c.gql?.bytes).filter((v) => typeof v === 'number');
const failed = cycles.filter((c) => !c.gql).length;

console.log('\n--- latency / volume ---');
console.log(`SSR: median ${fmt(median(ssrMs))} | avg ads ${Math.round(ssrCount.reduce((a, b) => a + b, 0) / Math.max(1, ssrCount.length))}`);
console.log(`GQL: median ${fmt(median(gqlMs))} | avg ads ${Math.round(gqlCount.reduce((a, b) => a + b, 0) / Math.max(1, gqlCount.length))} | avg payload ${Math.round(gqlBytes.reduce((a, b) => a + b, 0) / Math.max(1, gqlBytes.length))} B`);
if (failed) console.log(`GQL failures: ${failed}/${cycles.length} cycles`);

const ssrFirst = firsts.filter((e) => e.channel === 'ssr');
const gqlFirst = firsts.filter((e) => e.channel === 'gql');
console.log(`\nfirst sightings: SSR ${ssrFirst.length} | GQL ${gqlFirst.length}`);

const byId = new Map();
for (const e of firsts) {
  const entry = byId.get(e.id) ?? { id: e.id, createdAt: e.createdAt, title: e.title, url: e.url };
  entry[e.channel] = e;
  byId.set(e.id, entry);
}

const both = [...byId.values()].filter((e) => e.ssr && e.gql);
const gqlOnly = [...byId.values()].filter((e) => e.gql && !e.ssr);
const ssrOnly = [...byId.values()].filter((e) => e.ssr && !e.gql);

console.log('\n--- coverage ---');
console.log(`seen by both: ${both.length} | GQL only: ${gqlOnly.length} | SSR only: ${ssrOnly.length}`);

if (both.length) {
  let gqlWins = 0;
  let ssrWins = 0;
  let ties = 0;
  let gqlAdvantage = 0;
  for (const e of both) {
    const ssrTs = new Date(e.ssr.ts).getTime();
    const gqlTs = new Date(e.gql.ts).getTime();
    const diffMin = (ssrTs - gqlTs) / 60_000; // >0 => GQL was first
    if (Math.abs(diffMin) < 0.5) ties += 1;
    else if (diffMin > 0) {
      gqlWins += 1;
      gqlAdvantage += diffMin;
    } else {
      ssrWins += 1;
      gqlAdvantage += diffMin;
    }
  }
  console.log(`who first: GQL ${gqlWins} | SSR ${ssrWins} | tie ${ties}`);
  console.log(`median GQL advantage: ${median(both.map((e) => (new Date(e.ssr.ts) - new Date(e.gql.ts)) / 60_000)).toFixed(1)} min`);
}

const lagOf = (events) => events.map((e) => e.lagMin).filter((v) => typeof v === 'number');
if (ssrFirst.length) console.log(`median publish->SSR lag: ${median(lagOf(ssrFirst))} min`);
if (gqlFirst.length) console.log(`median publish->GQL lag: ${median(lagOf(gqlFirst))} min`);

if (gqlOnly.length) {
  console.log('\n--- only GQL saw ---');
  for (const e of gqlOnly.slice(0, 20)) {
    console.log(`  #${e.id} lag ${e.gql.lagMin} min | ${e.title?.slice(0, 60)} | ${e.url}`);
  }
}
if (ssrOnly.length) {
  console.log('\n--- only SSR saw ---');
  for (const e of ssrOnly.slice(0, 20)) {
    console.log(`  #${e.id} lag ${e.ssr.lagMin} min | ${e.title?.slice(0, 60)} | ${e.url}`);
  }
}

const recent = [...firsts].sort((a, b) => new Date(b.ts) - new Date(a.ts)).slice(0, 15);
if (recent.length) {
  console.log('\n--- last first-sight events ---');
  for (const e of recent) {
    console.log(`  ${e.ts.slice(0, 19)} | ${e.channel.toUpperCase()} | #${e.id} | lag ${e.lagMin} min | ${e.title?.slice(0, 50)}`);
  }
}
