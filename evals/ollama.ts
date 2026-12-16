// Adapter that serves the eval's Messages-API-shaped requests from a local Ollama model, so the evals can run for free.
import type Anthropic from "@anthropic-ai/sdk";
import type { CreateMessage } from "./lib.js";

interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_name?: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
}

interface OllamaResponse {
  message: OllamaMessage;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

function toOllamaMessages(params: Anthropic.MessageCreateParamsNonStreaming): OllamaMessage[] {
  const out: OllamaMessage[] = [];
  const toolNames = new Map<string, string>();
  if (typeof params.system === "string") out.push({ role: "system", content: params.system });
  for (const m of params.messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      for (const b of m.content) if (b.type === "tool_use") toolNames.set(b.id, b.name);
      out.push({
        role: "assistant",
        content: m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"),
        tool_calls: m.content.flatMap((b) =>
          b.type === "tool_use" ? [{ function: { name: b.name, arguments: b.input as Record<string, unknown> } }] : [],
        ),
      });
      continue;
    }
    for (const b of m.content) {
      if (b.type === "tool_result")
        out.push({ role: "tool", tool_name: toolNames.get(b.tool_use_id), content: typeof b.content === "string" ? b.content : JSON.stringify(b.content) });
      else if (b.type === "text") out.push({ role: "user", content: b.text });
    }
  }
  return out;
}

export function ollamaCreateMessage(baseUrl = "http://localhost:11434"): CreateMessage {
  let callId = 0;
  return async (params) => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: params.model.replace(/^ollama:/, ""),
        stream: false,
        // A large context so long tool results and multi-turn runs are not silently cut.
        options: { num_ctx: 32768 },
        messages: toOllamaMessages(params),
        tools: params.tools?.map((t) => {
          const tool = t as Anthropic.Tool;
          return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.input_schema } };
        }),
      }),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as OllamaResponse;
    const toolCalls = data.message.tool_calls ?? [];
    const content = [
      ...(data.message.content ? [{ type: "text", text: data.message.content, citations: null }] : []),
      ...toolCalls.map((c) => ({ type: "tool_use", id: `call_${++callId}`, name: c.function.name, input: c.function.arguments })),
    ] as Anthropic.ContentBlock[];
    return {
      id: `ollama_${callId}`,
      type: "message",
      role: "assistant",
      model: params.model,
      content,
      stop_reason: toolCalls.length ? "tool_use" : data.done_reason === "length" ? "max_tokens" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: data.prompt_eval_count ?? 0, output_tokens: data.eval_count ?? 0 },
    } as Anthropic.Message;
  };
}
