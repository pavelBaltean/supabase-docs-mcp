// Baseline: the `search_docs` tool of Supabase's official MCP server, reimplemented from its source
// (github.com/supabase/mcp, packages/mcp-server-supabase/src/tools/docs-tools.ts at d808ce5) against the same
// public Content API it uses. Same tool name, input schema, description and GraphQL schema in the description.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const CONTENT_API_URL = "https://supabase.com/docs/api/graphql";

async function graphql(query: string, url: string): Promise<unknown> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) });
  if (!res.ok) throw new Error(`Content API ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function createOfficialDocsServer(url = CONTENT_API_URL): Promise<McpServer> {
  const { data } = (await graphql("{ schema }", url)) as { data: { schema: string } };
  // The official server minifies the schema with gqlmin; collapsing whitespace is the closest dependency-free equivalent.
  const schema = data.schema.replace(/\s+/g, " ").trim();
  const server = new McpServer({ name: "supabase-official-docs-baseline", version: "0.0.0" });
  server.registerTool(
    "search_docs",
    {
      description:
        "Search the Supabase documentation using GraphQL. Must be a valid GraphQL query that uses only the fields, arguments and types defined in the schema below; anything else fails.\n" +
        'Example: `{ searchDocs(query: "row level security", limit: 5) { nodes { title href content } } }`\n' +
        "You should default to calling this even if you think you already know the answer, since the documentation is always being updated.\n\n" +
        `Below is the GraphQL schema for this tool:\n\n${schema}`,
      inputSchema: { graphql_query: z.string().describe("GraphQL query string") },
      annotations: { readOnlyHint: true },
    },
    async ({ graphql_query }) => ({ content: [{ type: "text", text: JSON.stringify({ result: await graphql(graphql_query, url) }) }] }),
  );
  return server;
}
