/**
 * Compare two benchmark JSON reports (baseline vs after) and print a
 * GitHub-flavored Markdown benchmarking table.
 *
 * Usage:
 *   npx tsx scripts/bench/compare.ts baseline.json after.json [--only cli,core]
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { BenchMetric, BenchReport } from "./run.js";

function formatMetric(metric: BenchMetric): string {
  if (metric.kind === "latency_ms") {
    return `${metric.p50.toFixed(2)} ms (p95 ${metric.p95.toFixed(2)})`;
  }
  if (metric.kind === "bytes") {
    if (metric.value >= 1024 * 1024) return `${(metric.value / (1024 * 1024)).toFixed(2)} MB`;
    if (metric.value >= 1024) return `${(metric.value / 1024).toFixed(1)} KB`;
    return `${metric.value} B`;
  }
  return String(metric.value);
}

function numericValue(metric: BenchMetric): number {
  return metric.kind === "latency_ms" ? metric.p50 : metric.value;
}

function formatDelta(base: number, after: number): string {
  if (base === 0) return after === 0 ? "0.0%" : `+${after}`;
  const pct = ((after - base) / base) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function main(): void {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" },
      title: { type: "string" },
    },
  });

  const [basePath, afterPath] = positionals;
  if (!basePath) {
    console.error("Usage: tsx scripts/bench/compare.ts <baseline.json> [after.json] [--only cli,core]");
    process.exit(1);
  }

  const base = JSON.parse(readFileSync(basePath, "utf8")) as BenchReport;
  const after = afterPath ? (JSON.parse(readFileSync(afterPath, "utf8")) as BenchReport) : null;
  const prefixes = values.only ? values.only.split(",").map((s) => `${s.trim()}.`) : null;

  const keys = Object.keys(after ? { ...base.metrics, ...after.metrics } : base.metrics).filter(
    (k) => !prefixes || prefixes.some((p) => k.startsWith(p)),
  );

  if (values.title) console.log(`### ${values.title}\n`);
  console.log(
    `Machine: Node ${base.meta.nodeVersion} · ${base.meta.platform}/${base.meta.arch} · ${base.meta.cpuModel} (${base.meta.cpuCount} cores)\n`,
  );

  if (!after) {
    console.log(`| Metric | Baseline (\`${base.meta.gitSha}\`) |`);
    console.log("|---|---|");
    for (const key of keys) {
      const m = base.metrics[key];
      if (!m) continue;
      console.log(`| \`${key}\` | ${formatMetric(m)} |`);
    }
    return;
  }

  console.log(`| Metric | Baseline (\`${base.meta.gitSha}\`) | After (\`${after.meta.gitSha}\`) | Delta |`);
  console.log("|---|---:|---:|---:|");
  const regressions: string[] = [];
  const missingInAfter: string[] = [];
  const addedInAfter: string[] = [];

  for (const key of keys) {
    const b = base.metrics[key];
    const a = after.metrics[key];
    if (!b && a) {
      addedInAfter.push(key);
      continue;
    }
    if (b && !a) {
      missingInAfter.push(key);
      continue;
    }
    if (!b || !a) continue;
    const bv = numericValue(b);
    const av = numericValue(a);
    const delta = formatDelta(bv, av);
    // Count >5% increase as regression (except jsChunkCount/jsFileCount where code splitting increases chunk count intentionally).
    if (key !== "ui.bundle.jsChunkCount" && key !== "cli.bundle.jsFileCount" && bv > 0 && (av - bv) / bv > 0.05) {
      regressions.push(`${key} (${delta})`);
    }
    console.log(`| \`${key}\` | ${formatMetric(b)} | ${formatMetric(a)} | **${delta}** |`);
  }

  if (regressions.length > 0) {
    console.log(`\n> Regressions >5%: ${regressions.join(", ")}`);
  }
  if (missingInAfter.length > 0) {
    console.log(`\n> Missing in after report: ${missingInAfter.join(", ")}`);
  }
  if (addedInAfter.length > 0) {
    console.log(`\n> Added in after report: ${addedInAfter.join(", ")}`);
  }
}

main();
