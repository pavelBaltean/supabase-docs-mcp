// Runs every task with and without the MCP tools and reports task success, variance, tokens and cost.
// Usage: npm run eval -- [--model claude-opus-5-5 | ollama:qwen2.5:14b] [--repeats 3] [--only ef-memory,ef-cpu-time]
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createServer, loadCorpus, SearchIndex } from "../src/index.js";
import { ollamaCreateMessage } from "./ollama.js";
import { failedRun, formatReport, mcpTools, runTask, summarize, type Arm, type RunResult, type Task } from "./lib.js";

const { values } = parseArgs({
  options: {
    model: { type: "string", default: process.env.EVAL_MODEL ?? "claude-opus-5-5" },
    repeats: { type: "string", default: "3" },
    only: { type: "string" },
    corpus: { type: "string", default: "corpus" },
    concurrency: { type: "string", default: "4" },
  },
});
const model = values.model!;
const repeats = Number(values.repeats);
const only = values.only?.split(",");
const allTasks = JSON.parse(readFileSync(new URL("./tasks.json", import.meta.url), "utf8")) as Task[];
const unknown = only?.filter((id) => !allTasks.some((t) => t.id === id)) ?? [];
if (unknown.length) throw new Error(`Unknown task ids: ${unknown.join(", ")}`);
const tasks = allTasks.filter((t) => !only || only.includes(t.id));

const index = new SearchIndex(loadCorpus(values.corpus!));
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await createServer(index).connect(serverTransport);
const mcp = new Client({ name: "eval-runner", version: "0.1.0" });
await mcp.connect(clientTransport);
const tools = await mcpTools(mcp);

// No server-side model fallbacks here on purpose: a fallback would swap the model mid-run and mix two models in one measurement.
// Models prefixed with "ollama:" run locally and free through Ollama.
const createMessage = model.startsWith("ollama:")
  ? ollamaCreateMessage(process.env.OLLAMA_URL)
  : (params: Anthropic.MessageCreateParamsNonStreaming) => new Anthropic().messages.create(params);

mkdirSync("results", { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const base = `results/${stamp}-${model.replace(/[:/]/g, "_")}`;

const jobs: (() => Promise<RunResult>)[] = [];
for (let repeat = 0; repeat < repeats; repeat++)
  for (const arm of ["no_tool", "tool"] as Arm[])
    for (const task of tasks)
      jobs.push(() => runTask(task, arm, repeat, { model, createMessage, mcp, tools }).catch((e) => failedRun(task, arm, repeat, e)));

const results: RunResult[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: Number(values.concurrency) }, async () => {
    while (next < jobs.length) {
      const result = await jobs[next++]();
      results.push(result);
      appendFileSync(`${base}.jsonl`, `${JSON.stringify(result)}\n`);
      process.stderr.write(`${results.length}/${jobs.length} ${result.arm} ${result.taskId} ${result.passed ? "pass" : "FAIL"}\n`);
    }
  }),
);

const summaries = (["no_tool", "tool"] as Arm[]).map((arm) => summarize(results, arm));
const report = formatReport(model, repeats, summaries, results);
writeFileSync(`${base}.json`, JSON.stringify({ model, repeats, summaries, results }, null, 2));
writeFileSync("results/latest.md", `${report}\n`);
console.log(report);
await mcp.close();
