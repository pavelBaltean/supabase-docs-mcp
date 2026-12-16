import { afterEach, describe, expect, it, vi } from "vitest";
import { ollamaCreateMessage } from "../evals/ollama.js";

afterEach(() => vi.unstubAllGlobals());

describe("ollamaCreateMessage", () => {
  it("maps tools, tool calls and tool results between the two formats", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "search_docs", arguments: { query: "ports" } } }] }, prompt_eval_count: 50, eval_count: 7 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const reply = await ollamaCreateMessage("http://ollama")({
      model: "ollama:qwen2.5:14b",
      max_tokens: 100,
      system: "sys",
      tools: [{ name: "search_docs", description: "d", input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: [{ type: "tool_use", id: "t0", name: "search_docs", input: { query: "a" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "result text" }] },
      ],
    });
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.model).toBe("qwen2.5:14b");
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(body.messages[3]).toMatchObject({ content: "result text", tool_name: "search_docs" });
    expect(body.options.num_ctx).toBeGreaterThanOrEqual(16384);
    expect(body.tools[0].function.name).toBe("search_docs");
    expect(reply.stop_reason).toBe("tool_use");
    expect(reply.content[0]).toMatchObject({ type: "tool_use", name: "search_docs", input: { query: "ports" } });
    expect(reply.usage).toMatchObject({ input_tokens: 50, output_tokens: 7 });
  });
});
