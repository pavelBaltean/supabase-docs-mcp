import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SearchIndex } from "./search.js";
import { getDoc, searchDocs, type SearchOptions } from "./tools.js";

export const SEARCH_DESCRIPTION =
  "Search the Supabase documentation (guides for Database, Auth, Storage, Edge Functions, Realtime, AI and more). " +
  "Returns the most relevant sections with their page path and URL. Use short keyword queries.";
export const GET_DOC_DESCRIPTION = "Get the full text of one Supabase docs page by the path returned from search_docs.";

export function createServer(index: SearchIndex, options: SearchOptions = {}): McpServer {
  const server = new McpServer({ name: "supabase-docs-mcp", version: "0.1.0" });

  server.registerTool(
    "search_docs",
    {
      description: SEARCH_DESCRIPTION,
      inputSchema: {
        query: z.string().min(1).describe("Keywords to search for"),
        limit: z.number().int().min(1).max(10).optional().describe("Number of sections to return (default 4)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => ({
      content: [{ type: "text", text: searchDocs(index, query, { ...options, limit: limit ?? options.limit }) }],
    }),
  );

  server.registerTool(
    "get_doc",
    {
      description: GET_DOC_DESCRIPTION,
      inputSchema: { path: z.string().min(1).describe("Page path, e.g. database/postgres/row-level-security") },
      annotations: { readOnlyHint: true },
    },
    async ({ path }) => ({ content: [{ type: "text", text: getDoc(index, path) }] }),
  );

  return server;
}
