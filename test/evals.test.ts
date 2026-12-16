import type Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bootstrapDelta, failedRun, formatReport, mcpTools, pairedTasks, runTask, score, summarize, type RunResult, type Task } from "../evals/lib.js";
import { loadCorpus } from "../src/corpus.js";
import { SearchIndex } from "../src/search.js";
import { createServer } from "../src/server.js";

const task: Task = { id: "ports", question: "Which ports are blocked?", expect: ["\\b25\\b", "\\b587\\b"] };

function message(content: Anthropic.ContentBlock[], stop_reason: Anthropic.Message["stop_reason"]): Anthropic.Message {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 100 },
  } as Anthropic.Message;
}

describe("score", () => {
  it("needs every pattern to match, case-insensitively", () => {
    expect(score(task, "Ports 25 and 587")).toBe(true);
    expect(score(task, "Port 25 only")).toBe(false);
  });

  it("fails answers in another language even when the numbers match", () => {
    expect(score(task, "พอร์ต 25 และ 587 ถูกบล็อก")).toBe(false);
  });

  it("every task in tasks.json has valid regexes", () => {
    const tasks = JSON.parse(readFileSync(new URL("../evals/tasks.json", import.meta.url), "utf8")) as Task[];
    expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
    for (const t of tasks) for (const p of t.expect) expect(() => new RegExp(p)).not.toThrow();
  });
});

describe("runTask", () => {
  it("executes tool calls through MCP and scores the final answer", async () => {
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await createServer(new SearchIndex(loadCorpus(new URL("./fixtures/guides", import.meta.url).pathname))).connect(st);
    const mcp = new Client({ name: "t", version: "0" });
    await mcp.connect(ct);
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const replies = [
      message([{ type: "tool_use", id: "t1", name: "search_docs", input: { query: "ports" } } as Anthropic.ToolUseBlock], "tool_use"),
      message([{ type: "text", text: "Ports 25 and 587 are blocked.", citations: null } as Anthropic.TextBlock], "end_turn"),
    ];
    const result = await runTask(task, "tool", 0, {
      model: "claude-opus-5-5",
      mcp,
      tools: await mcpTools(mcp),
      createMessage: async (params) => {
        seen.push(structuredClone(params));
        return replies[seen.length - 1];
      },
    });
    expect(result).toMatchObject({ passed: true, toolCalls: 1, inputTokens: 2000, outputTokens: 200 });
    expect(result.costUsd).toBeCloseTo((2000 * 4 + 200 * 20) / 1e6);
    const toolResult = (seen[1].messages[2].content as Anthropic.ToolResultBlockParam[])[0];
    expect(String(toolResult.content)).toContain("587");
  });

  it("does not send tools in the no-tool arm and fails refusals", async () => {
    let params: Anthropic.MessageCreateParamsNonStreaming | undefined;
    const result = await runTask(task, "no_tool", 0, {
      model: "claude-opus-5-5",
      tools: [{ name: "x", description: "", input_schema: { type: "object" } }],
      createMessage: async (p) => {
        params = p;
        return message([{ type: "text", text: "25 and 587", citations: null } as Anthropic.TextBlock], "refusal");
      },
    });
    expect(params?.tools).toBeUndefined();
    expect(result.passed).toBe(false);
  });
});

describe("summarize", () => {
  const row = (repeat: number, taskId: string, passed: boolean): RunResult => ({
    taskId, arm: "tool", repeat, passed, answer: "", stopReason: "end_turn", toolCalls: 1, inputTokens: 100, outputTokens: 10, costUsd: 0.001, latencyMs: 1000,
  });

  it("reports mean success, spread across repeats and flaky tasks", () => {
    const results = [row(0, "a", true), row(0, "b", true), row(1, "a", true), row(1, "b", false)];
    const s = summarize(results, "tool");
    expect(s.successRate).toBeCloseTo(0.75);
    expect(s.successStdDev).toBeCloseTo(0.25);
    expect(s.flakyTasks).toEqual(["b"]);
    expect(formatReport("claude-opus-5-5", 2, [s], results)).toContain("| tool | 75% | ±25% |");
  });
});

describe("paired comparison", () => {
  it("compares arms per task and bootstraps the mean difference", () => {
    const r = (taskId: string, arm: "tool" | "no_tool", passed: boolean): RunResult => ({
      taskId, arm, repeat: 0, passed, answer: "", stopReason: "end_turn", toolCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0,
    });
    const results = [r("a", "tool", true), r("a", "no_tool", false), r("b", "tool", true), r("b", "no_tool", true)];
    expect(pairedTasks(results)).toEqual([{ taskId: "a", noTool: 0, tool: 1 }, { taskId: "b", noTool: 1, tool: 1 }]);
    const [low, high] = bootstrapDelta(pairedTasks(results));
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
  });

  it("records a thrown run as a failure with the error message", () => {
    expect(failedRun(task, "tool", 0, new Error("429"))).toMatchObject({ passed: false, error: "429", costUsd: null });
  });

  it("reports unknown model prices as n/a instead of $0", async () => {
    const result = await runTask(task, "no_tool", 0, {
      model: "some-unknown-model",
      createMessage: async () => message([{ type: "text", text: "25 587", citations: null } as Anthropic.TextBlock], "end_turn"),
    });
    expect(result.costUsd).toBeNull();
    expect(formatReport("some-unknown-model", 1, [summarize([result], "no_tool")], [result])).toContain("| n/a |");
  });
});
