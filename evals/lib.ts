import type Anthropic from "@anthropic-ai/sdk";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export interface Task {
  id: string;
  question: string;
  /** Case-insensitive regexes; the answer passes only if every one matches. */
  expect: string[];
}

/** "no_tool" answers from memory, "tool" uses this server, "official" uses the official Supabase MCP search_docs baseline. */
export type Arm = "no_tool" | "tool" | "official";

export interface RunResult {
  taskId: string;
  arm: Arm;
  repeat: number;
  passed: boolean;
  answer: string;
  stopReason: string | null;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Null when the model has no entry in PRICES. */
  costUsd: number | null;
  latencyMs: number;
  error?: string;
}

/** USD per million tokens (input, output). */
export const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};
/** Cache reads are billed at a tenth of the input price. */
const CACHE_READ_FACTOR = 0.1;

export const SYSTEM_PROMPT =
  "You answer questions about Supabase in English. Give the specific numbers, names and limits the question asks for, in two or three sentences. " +
  "If tools are available, check the documentation before answering instead of relying on memory.";

/** Share of letters outside the Latin script; answers in another language fail even if the numbers match. */
export function foreignLetterShare(answer: string): number {
  const letters = answer.match(/\p{L}/gu) ?? [];
  return letters.length ? letters.filter((l) => !/\p{Script=Latin}/u.test(l)).length / letters.length : 0;
}

export function score(task: Task, answer: string): boolean {
  return foreignLetterShare(answer) < 0.2 && task.expect.every((pattern) => new RegExp(pattern, "i").test(answer));
}

export type CreateMessage = (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

export async function mcpTools(client: Client): Promise<Anthropic.Tool[]> {
  const { tools } = await client.listTools();
  return tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema as Anthropic.Tool.InputSchema }));
}

/** Runs one question through a manual tool loop, executing tool calls against the MCP client. */
export async function runTask(
  task: Task,
  arm: Arm,
  repeat: number,
  opts: { model: string; createMessage: CreateMessage; mcp?: Client; tools?: Anthropic.Tool[]; maxTurns?: number },
): Promise<RunResult> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: task.question }];
  const started = Date.now();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let toolCalls = 0;
  let answer = "";
  let stopReason: string | null = null;

  for (let turn = 0; turn < (opts.maxTurns ?? 6); turn++) {
    const response = await opts.createMessage({
      model: opts.model,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      messages,
      ...(arm !== "no_tool" && opts.tools ? { tools: opts.tools } : {}),
    });
    inputTokens += response.usage.input_tokens;
    cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    outputTokens += response.usage.output_tokens;
    stopReason = response.stop_reason;
    answer = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");

    const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || toolUses.length === 0 || !opts.mcp) break;

    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of toolUses) {
      toolCalls++;
      try {
        const result = await opts.mcp.callTool({ name: use.name, arguments: use.input as Record<string, unknown> });
        const text = (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
        results.push({ type: "tool_result", tool_use_id: use.id, content: text, is_error: Boolean(result.isError) });
      } catch (error) {
        results.push({ type: "tool_result", tool_use_id: use.id, content: String(error), is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }

  const price = PRICES[opts.model] ?? (opts.model.startsWith("ollama:") ? ([0, 0] as [number, number]) : undefined);
  return {
    taskId: task.id,
    arm,
    repeat,
    passed: stopReason !== "refusal" && score(task, answer),
    answer,
    stopReason,
    toolCalls,
    inputTokens: inputTokens + cacheReadTokens,
    outputTokens,
    costUsd: price ? ((inputTokens + cacheReadTokens * CACHE_READ_FACTOR) * price[0] + outputTokens * price[1]) / 1e6 : null,
    latencyMs: Date.now() - started,
  };
}

/** Records a run that threw (rate limit, network, local model down) as a failure instead of losing the whole eval. */
export function failedRun(task: Task, arm: Arm, repeat: number, error: unknown): RunResult {
  return {
    taskId: task.id, arm, repeat, passed: false, answer: "", stopReason: null, toolCalls: 0,
    inputTokens: 0, outputTokens: 0, costUsd: null, latencyMs: 0, error: error instanceof Error ? error.message : String(error),
  };
}

export interface ArmSummary {
  arm: Arm;
  runs: number;
  successRate: number;
  /** Standard deviation of the success rate across repeats. */
  successStdDev: number;
  /** Tasks whose result differed between repeats. */
  flakyTasks: string[];
  avgToolCalls: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  costPerTaskUsd: number | null;
  avgLatencyMs: number;
  errors: number;
}

export function summarize(results: RunResult[], arm: Arm): ArmSummary {
  const rows = results.filter((r) => r.arm === arm);
  if (rows.length === 0) throw new Error(`No results for arm "${arm}"`);
  const repeats = [...new Set(rows.map((r) => r.repeat))];
  const rates = repeats.map((rep) => {
    const run = rows.filter((r) => r.repeat === rep);
    return run.filter((r) => r.passed).length / run.length;
  });
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const variance = rates.reduce((a, r) => a + (r - mean) ** 2, 0) / rates.length;
  const byTask = new Map<string, Set<boolean>>();
  for (const r of rows) byTask.set(r.taskId, (byTask.get(r.taskId) ?? new Set()).add(r.passed));
  const avg = (f: (r: RunResult) => number) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  return {
    arm,
    runs: rows.length,
    successRate: mean,
    successStdDev: Math.sqrt(variance),
    flakyTasks: [...byTask].filter(([, outcomes]) => outcomes.size > 1).map(([id]) => id),
    avgToolCalls: avg((r) => r.toolCalls),
    avgInputTokens: avg((r) => r.inputTokens),
    avgOutputTokens: avg((r) => r.outputTokens),
    costPerTaskUsd: rows.every((r) => r.costUsd !== null || r.error) ? avg((r) => r.costUsd ?? 0) : null,
    avgLatencyMs: avg((r) => r.latencyMs),
    errors: rows.filter((r) => r.error).length,
  };
}

/** Per-task pass rate in two arms, so the comparison is paired by task rather than by pooled averages. */
export function pairedTasks(results: RunResult[], a: Arm = "no_tool", b: Arm = "tool"): { taskId: string; noTool: number; tool: number }[] {
  const ids = [...new Set(results.map((r) => r.taskId))];
  const rate = (id: string, arm: Arm) => {
    const rows = results.filter((r) => r.taskId === id && r.arm === arm);
    return rows.length ? rows.filter((r) => r.passed).length / rows.length : 0;
  };
  return ids.map((taskId) => ({ taskId, noTool: rate(taskId, a), tool: rate(taskId, b) }));
}

/** 95% bootstrap interval for the mean per-task difference (tool minus no_tool), resampling tasks. */
export function bootstrapDelta(pairs: { noTool: number; tool: number }[], iterations = 2000, seed = 1): [number, number] {
  let state = seed;
  const random = () => ((state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const deltas = pairs.map((p) => p.tool - p.noTool);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < deltas.length; j++) sum += deltas[Math.floor(random() * deltas.length)];
    means.push(sum / deltas.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(iterations * 0.025)], means[Math.floor(iterations * 0.975)]];
}

export function formatReport(model: string, repeats: number, summaries: ArmSummary[], results: RunResult[]): string {
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
  const tasks = new Set(results.map((r) => r.taskId)).size;
  const arms = new Set(results.map((r) => r.arm));
  const comparisons = ([["no_tool", "tool"], ["no_tool", "official"], ["official", "tool"]] as [Arm, Arm][])
    .filter(([a, b]) => arms.has(a) && arms.has(b))
    .map(([a, b]) => {
      const pairs = pairedTasks(results, a, b);
      const [low, high] = bootstrapDelta(pairs);
      const mean = pairs.reduce((sum, p) => sum + p.tool - p.noTool, 0) / pairs.length;
      return `- ${b} minus ${a}: ${mean >= 0 ? "+" : ""}${pct(mean)} (95% bootstrap CI ${pct(low)} to ${pct(high)})`;
    });
  const lines = [
    `Model: \`${model}\` · ${tasks} tasks × ${repeats} repeats per arm`,
    "",
    "| Arm | Task success | Spread across repeats (SD) | Tool calls / task | Input tokens / task | Output tokens / task | Cost / task | Latency / task | Errors |",
    "|---|---|---|---|---|---|---|---|---|",
    ...summaries.map(
      (s) =>
        `| ${s.arm} | ${pct(s.successRate)} | ±${pct(s.successStdDev)} | ${s.avgToolCalls.toFixed(1)} | ${Math.round(s.avgInputTokens)} | ${Math.round(s.avgOutputTokens)} | ${s.costPerTaskUsd === null ? "n/a" : `$${s.costPerTaskUsd.toFixed(4)}`} | ${(s.avgLatencyMs / 1000).toFixed(1)}s | ${s.errors} |`,
    ),
    "",
    "Paired by task:",
    ...comparisons,
    "",
    "Failed tasks:",
    ...summaries.map((s) => {
      const failed = [...new Set(results.filter((r) => r.arm === s.arm && !r.passed).map((r) => r.taskId))];
      return `- ${s.arm}: ${failed.length ? failed.join(", ") : "none"}${s.flakyTasks.length ? ` (flaky: ${s.flakyTasks.join(", ")})` : ""}`;
    }),
  ];
  return lines.join("\n");
}
