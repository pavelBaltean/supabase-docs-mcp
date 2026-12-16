#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadCorpus } from "./corpus.js";
import { SearchIndex } from "./search.js";
import { createServer } from "./server.js";

const dir = process.argv[2] ?? process.env.SUPABASE_DOCS_DIR ?? "corpus";
let chunks;
try {
  chunks = loadCorpus(dir);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
if (chunks.length === 0) {
  console.error(`No docs found in "${dir}". Run "npm run fetch-docs" or pass a docs directory.`);
  process.exit(1);
}
const server = createServer(new SearchIndex(chunks));
await server.connect(new StdioServerTransport());
// stdout is the MCP channel, so logs go to stderr.
console.error(`supabase-docs-mcp: ${chunks.length} sections loaded from ${dir}`);
