import type Anthropic from "@anthropic-ai/sdk";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export interface Task {
  id: string;
  question: string;
  /** Case-insensitive regexes; the answer passes only if every one matches. */
  expect: string[];
}

export type Arm = "no_tool" | "tool";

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
  costUsd: number;
}

/** USD per million tokens (input, output). */
export const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

export const SYSTEM_PROMPT =
  "You answer questions about Supabase. Give the specific numbers, names and limits the question asks for, in two or three sentences. " +
  "If tools are available, check the documentation before answering instead of relying on memory.";

export function score(task: Task, answer: string): boolean {
  return task.expect.every((pattern) => new RegExp(pattern, "i").test(answer));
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
  let inputTokens = 0;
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
      ...(arm === "tool" && opts.tools ? { tools: opts.tools } : {}),
    });
    inputTokens += response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0);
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

  const [inPrice, outPrice] = PRICES[opts.model] ?? [0, 0];
  return {
    taskId: task.id,
    arm,
    repeat,
    passed: stopReason !== "refusal" && score(task, answer),
    answer,
    stopReason,
    toolCalls,
    inputTokens,
    outputTokens,
    costUsd: (inputTokens * inPrice + outputTokens * outPrice) / 1e6,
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
  costPerTaskUsd: number;
}

export function summarize(results: RunResult[], arm: Arm): ArmSummary {
  const rows = results.filter((r) => r.arm === arm);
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
    costPerTaskUsd: avg((r) => r.costUsd),
  };
}

export function formatReport(model: string, summaries: ArmSummary[], results: RunResult[]): string {
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
  const lines = [
    `Model: \`${model}\` · ${summaries[0]?.runs ?? 0} runs per arm`,
    "",
    "| Arm | Task success | Std dev across repeats | Tool calls / task | Input tokens / task | Output tokens / task | Cost / task |",
    "|---|---|---|---|---|---|---|",
    ...summaries.map(
      (s) =>
        `| ${s.arm} | ${pct(s.successRate)} | ±${pct(s.successStdDev)} | ${s.avgToolCalls.toFixed(1)} | ${Math.round(s.avgInputTokens)} | ${Math.round(s.avgOutputTokens)} | $${s.costPerTaskUsd.toFixed(4)} |`,
    ),
    "",
    "Failed tasks:",
    ...summaries.map((s) => {
      const failed = [...new Set(results.filter((r) => r.arm === s.arm && !r.passed).map((r) => r.taskId))];
      return `- ${s.arm}: ${failed.length ? failed.join(", ") : "none"}${s.flakyTasks.length ? ` (flaky: ${s.flakyTasks.join(", ")})` : ""}`;
    }),
  ];
  return lines.join("\n");
}
