import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

interface CliArgs {
  serverUrl: string;
  matches: number;
}

interface RawMatchProf {
  winner: string;
  reason: string;
  turns: number;
  setupCpuMs: number;
  endCpuMs: number;
  turnCpuMs: number[];
  turnWallMs: number[];
  heapAllocKb: number;
  peakHeapDeltaKb: number;
}

function parseArgs(argv: string[]): CliArgs {
  let serverUrl = process.env.SERVER_URL ?? 'ws://localhost:8080';
  let matches = 5;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--server' && argv[i + 1]) serverUrl = argv[++i] as string;
    else if (a === '--matches' && argv[i + 1]) {
      matches = Math.max(1, Number.parseInt(argv[++i] as string, 10) || 5);
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: npm run profile -- [--matches 5] [--server ws://localhost:8080]');
      process.exit(0);
    }
  }

  return { serverUrl, matches };
}

function stats(values: number[]): { low: number; median: number; avg: number; p95: number; high: number } {
  if (values.length === 0) return { low: 0, median: 0, avg: 0, p95: 0, high: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    low: sorted[0] ?? 0,
    median,
    avg: sum / sorted.length,
    p95: sorted[p95Idx] ?? 0,
    high: sorted[sorted.length - 1] ?? 0,
  };
}

function fmt(n: number, dec = 3): string {
  return n.toFixed(dec);
}

async function runOne(args: CliArgs, idx: number, tmpDir: string): Promise<RawMatchProf> {
  const outPath = path.join(tmpDir, `m${idx}.json`);
  let stderrText = '';

  const child = spawn('npx', ['tsx', 'play.ts'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      SERVER_URL: args.serverUrl,
      MODE: 'practice',
      VIEWER_PORT: '0',
      AGENTWARS_PROFILE: '1',
      AGENTWARS_PROFILE_OUT: outPath,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (c: Buffer) => {
    stderrText += c.toString('utf8');
  });

  const code = await new Promise<number>((resolve) => {
    child.on('close', (c) => resolve(c ?? 1));
    child.on('error', () => resolve(1));
  });

  if (code !== 0 || !fs.existsSync(outPath)) {
    throw new Error(`Match ${idx} failed (exit=${code}): ${stderrText.slice(-300)}`);
  }

  return JSON.parse(fs.readFileSync(outPath, 'utf8')) as RawMatchProf;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-ts-prof-'));

  console.log('\nAgentWars Agent-Only Computational Cost Report (TypeScript SDK)');
  console.log(`Server  : ${args.serverUrl}`);
  console.log(`Matches : ${args.matches} | Scope: setupMatch + onTurn + onMatchEnd ONLY\n`);

  const results: RawMatchProf[] = [];
  try {
    for (let i = 0; i < args.matches; i++) {
      results.push(await runOne(args, i + 1, tmpDir));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('=== Per-Match Agent-Only Breakdown ===');
  console.table(
    results.map((r, i) => {
      const totalCpu = r.setupCpuMs + r.endCpuMs + r.turnCpuMs.reduce((a, b) => a + b, 0);
      const totalWall = r.turnWallMs.reduce((a, b) => a + b, 0);
      const turnCpu = stats(r.turnCpuMs);
      return {
        Match: i + 1,
        Winner: r.winner,
        Reason: r.reason,
        Turns: r.turns,
        'Total CPU (ms)': fmt(totalCpu, 2),
        'Total Wall (ms)': fmt(totalWall, 2),
        'Avg Turn CPU (ms)': fmt(turnCpu.avg, 3),
        'Peak Turn CPU (ms)': fmt(turnCpu.high, 3),
        'Peak Heap Δ (KB)': fmt(r.peakHeapDeltaKb, 1),
        'Total Heap Alloc (KB)': fmt(r.heapAllocKb, 1),
      };
    }),
  );

  const allTurnCpu = stats(results.flatMap((r) => r.turnCpuMs));
  const allTurnWall = stats(results.flatMap((r) => r.turnWallMs));
  const matchCpu = stats(
    results.map((r) => r.setupCpuMs + r.endCpuMs + r.turnCpuMs.reduce((a, b) => a + b, 0)),
  );
  const peakHeap = stats(results.map((r) => r.peakHeapDeltaKb));
  const totalAlloc = stats(results.map((r) => r.heapAllocKb));
  const turns = stats(results.map((r) => r.turns));

  console.log('=== Agent-Only Aggregate Summary ===');
  console.table([
    { Metric: 'Per-Turn CPU Time (ms)', Low: fmt(allTurnCpu.low, 3), Median: fmt(allTurnCpu.median, 3), Avg: fmt(allTurnCpu.avg, 3), p95: fmt(allTurnCpu.p95, 3), High: fmt(allTurnCpu.high, 3) },
    { Metric: 'Per-Turn Wall Time (ms)', Low: fmt(allTurnWall.low, 3), Median: fmt(allTurnWall.median, 3), Avg: fmt(allTurnWall.avg, 3), p95: fmt(allTurnWall.p95, 3), High: fmt(allTurnWall.high, 3) },
    { Metric: 'Total Agent CPU per match (ms)', Low: fmt(matchCpu.low, 2), Median: fmt(matchCpu.median, 2), Avg: fmt(matchCpu.avg, 2), p95: fmt(matchCpu.p95, 2), High: fmt(matchCpu.high, 2) },
    { Metric: 'Agent Peak Heap Growth (KB)', Low: fmt(peakHeap.low, 1), Median: fmt(peakHeap.median, 1), Avg: fmt(peakHeap.avg, 1), p95: fmt(peakHeap.p95, 1), High: fmt(peakHeap.high, 1) },
    { Metric: 'Agent Heap Allocated / match (KB)', Low: fmt(totalAlloc.low, 1), Median: fmt(totalAlloc.median, 1), Avg: fmt(totalAlloc.avg, 1), p95: fmt(totalAlloc.p95, 1), High: fmt(totalAlloc.high, 1) },
    { Metric: 'Turns per match', Low: fmt(turns.low, 0), Median: fmt(turns.median, 0), Avg: fmt(turns.avg, 0), p95: fmt(turns.p95, 0), High: fmt(turns.high, 0) },
  ]);
}

void main();
