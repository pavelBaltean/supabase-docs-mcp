import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadCorpus } from "../src/corpus.js";
import { SearchIndex } from "../src/search.js";
import { createServer } from "../src/server.js";

const client = new Client({ name: "test", version: "0.0.0" });

beforeAll(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(new SearchIndex(loadCorpus(new URL("./fixtures/guides", import.meta.url).pathname))).connect(serverTransport);
  await client.connect(clientTransport);
});

describe("MCP server", () => {
  it("lists two read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_doc", "search_docs"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it("answers search_docs over the protocol", async () => {
    const result = await client.callTool({ name: "search_docs", arguments: { query: "blocked ports", limit: 1 } });
    expect(JSON.stringify(result.content)).toContain("587");
  });

  it("rejects invalid arguments", async () => {
    const result = await client.callTool({ name: "search_docs", arguments: { query: "" } });
    expect(result.isError).toBe(true);
  });
});
