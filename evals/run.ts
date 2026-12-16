// Runs every task with and without the MCP tools and reports task success, variance, tokens and cost.
// Usage: npm run eval -- [--model claude-opus-5-5 | ollama:qwen2.5:14b] [--repeats 3] [--arms no_tool,tool,official] [--only ef-memory,ef-cpu-time]
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createServer, loadCorpus, SearchIndex } from "../src/index.js";
import { createOfficialDocsServer } from "./official.js";
import { ollamaCreateMessage } from "./ollama.js";
import { failedRun, formatReport, mcpTools, runTask, summarize, type Arm, type RunResult, type Task } from "./lib.js";

const { values } = parseArgs({
  options: {
    model: { type: "string", default: process.env.EVAL_MODEL ?? "claude-opus-5-5" },
    repeats: { type: "string", default: "3" },
    only: { type: "string" },
    corpus: { type: "string", default: "corpus" },
    concurrency: { type: "string", default: "4" },
    arms: { type: "string", default: "no_tool,tool" },
  },
});
const model = values.model!;
const repeats = Number(values.repeats);
const only = values.only?.split(",");
const allTasks = JSON.parse(readFileSync(new URL("./tasks.json", import.meta.url), "utf8")) as Task[];
const unknown = only?.filter((id) => !allTasks.some((t) => t.id === id)) ?? [];
if (unknown.length) throw new Error(`Unknown task ids: ${unknown.join(", ")}`);
const tasks = allTasks.filter((t) => !only || only.includes(t.id));

const arms = values.arms!.split(",") as Arm[];
const bad = arms.filter((a) => !["no_tool", "tool", "official"].includes(a));
if (bad.length) throw new Error(`Unknown arms: ${bad.join(", ")}`);

async function connect(server: { connect: (t: InMemoryTransport) => Promise<void> }) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "eval-runner", version: "0.1.0" });
  await client.connect(clientTransport);
  return { mcp: client, tools: await mcpTools(client) };
}
const servers: Partial<Record<Arm, Awaited<ReturnType<typeof connect>>>> = {};
if (arms.includes("tool")) servers.tool = await connect(createServer(new SearchIndex(loadCorpus(values.corpus!))));
if (arms.includes("official")) servers.official = await connect(await createOfficialDocsServer());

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
  for (const arm of arms)
    for (const task of tasks)
      jobs.push(() => runTask(task, arm, repeat, { model, createMessage, ...servers[arm] }).catch((e) => failedRun(task, arm, repeat, e)));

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

const summaries = arms.map((arm) => summarize(results, arm));
const report = formatReport(model, repeats, summaries, results);
writeFileSync(`${base}.json`, JSON.stringify({ model, repeats, summaries, results }, null, 2));
writeFileSync("results/latest.md", `${report}\n`);
console.log(report);
for (const s of Object.values(servers)) await s.mcp.close();
