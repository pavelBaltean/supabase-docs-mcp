// Deterministic retrieval eval: for every task, does search put a section that contains the answer in the top k?
// Runs each task twice, as the full question and as a short keyword query. No LLM needed, so it runs in CI.
// Usage: npm run eval:retrieval [-- --check] [-- --write-baseline]
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCorpus, SearchIndex } from "../src/index.js";
import { retrievalMetrics, type RetrievalMetrics, type RetrievalTask } from "./retrieval-lib.js";

const { values } = parseArgs({
  options: { corpus: { type: "string", default: "corpus" }, check: { type: "boolean" }, "write-baseline": { type: "boolean" } },
});
const BASELINE = new URL("./retrieval-baseline.json", import.meta.url);
const TOLERANCE = 0.02;

const tasks = JSON.parse(readFileSync(new URL("./tasks.json", import.meta.url), "utf8")) as RetrievalTask[];
const index = new SearchIndex(loadCorpus(values.corpus!));
const current = {
  question: retrievalMetrics(index, tasks, (t) => t.question),
  keywords: retrievalMetrics(index, tasks, (t) => t.keywords),
};

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
console.log("| Query form | Recall@1 | Recall@4 | MRR@10 | Misses at 4 |\n|---|---|---|---|---|");
for (const [form, m] of Object.entries(current) as [string, RetrievalMetrics][])
  console.log(`| ${form} | ${pct(m.recallAt1)} | ${pct(m.recallAt4)} | ${m.mrr.toFixed(2)} | ${m.missesAt4.join(", ") || "none"} |`);

if (values["write-baseline"]) {
  writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
  console.log("Baseline written.");
}
if (values.check) {
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as typeof current;
  const drops = (Object.keys(baseline) as (keyof typeof current)[]).flatMap((form) =>
    (["recallAt1", "recallAt4", "mrr"] as const)
      .filter((k) => current[form][k] < baseline[form][k] - TOLERANCE)
      .map((k) => `${form}.${k}: ${current[form][k].toFixed(3)} < baseline ${baseline[form][k].toFixed(3)}`),
  );
  if (drops.length) {
    console.error(`Retrieval regressed:\n${drops.join("\n")}`);
    process.exit(1);
  }
  console.log("Retrieval gate passed.");
}
