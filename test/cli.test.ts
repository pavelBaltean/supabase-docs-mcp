import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;
const FIXTURES = new URL("./fixtures/guides", import.meta.url).pathname;

// Runs against the built package, the way an MCP client starts it; CI builds before testing.
describe.skipIf(!existsSync(CLI))("stdio binary", () => {
  it("serves tools over stdio", async () => {
    const client = new Client({ name: "smoke", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, FIXTURES] }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_doc", "search_docs"]);
    const result = await client.callTool({ name: "search_docs", arguments: { query: "ports" } });
    expect(JSON.stringify(result.content)).toContain("587");
    await client.close();
  });

  it("explains a missing docs directory instead of crashing", () => {
    const run = spawnSync(process.execPath, [CLI, "/nonexistent-docs"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("npm run fetch-docs");
    expect(run.stderr).not.toContain("ENOENT");
  });
});
