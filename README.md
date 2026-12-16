# supabase-docs-mcp

An MCP server that lets agents search the Supabase documentation, built eval-first: the repo ships with an eval harness that measures whether the tool actually makes an agent better than answering from memory.

- **Server:** two read-only tools over stdio, `search_docs` (BM25 over ~5,700 doc sections) and `get_doc` (full page by path).
- **Evals:** 20 factual questions with deterministic assertions, run with and without the tool, repeated to measure variance, with tokens and cost per task.
- **Tests and CI:** Vitest suites for the corpus parser, search, the MCP protocol surface and the eval harness; GitHub Actions runs typecheck, tests and build.

## Quick start

```bash
npm install
npm run fetch-docs        # downloads the Supabase guides at a pinned commit into ./corpus
npm run build
node dist/cli.js corpus   # MCP server on stdio
```

Use it from Claude Code:

```bash
claude mcp add supabase-docs -- node /path/to/supabase-docs-mcp/dist/cli.js /path/to/supabase-docs-mcp/corpus
```

## Tools

| Tool | Input | Returns |
|---|---|---|
| `search_docs` | `query`, optional `limit` (1–10, default 4) | Top sections with title, heading, page path, URL and text, each cut at 1,200 characters |
| `get_doc` | `path` from a search result | The whole page, cut at 12,000 characters |

Design choices:

- **Small results by default.** Each section is capped and the agent can ask for the full page with `get_doc`. Long tool output costs tokens on every following turn and can bury the answer.
- **Tables are compacted.** The docs pad markdown tables with spaces for alignment; collapsing the padding cut limit tables by 45–60% (Edge Functions limits: 3,800 → 1,500 characters) and kept limit tables (where most factual answers live) inside the result cap.
- **Partials are inlined.** Many pages pull shared content with `<$Partial path="..."/>`; without resolving them, pages like Auth rate limits lose their main table.
- **Errors tell the agent what to do next** ("No results... try different keywords", "Use search_docs to find valid paths") instead of returning an empty string.
- **Read-only** and annotated with `readOnlyHint`.

## Evals

```bash
# Claude via the Anthropic API
export ANTHROPIC_API_KEY=...
npm run eval -- --model claude-haiku-5-5 --repeats 3

# or free, with a local model through Ollama
ollama pull qwen2.5:14b
npm run eval -- --model ollama:qwen2.5:14b --repeats 3

npm run eval -- --only ef-memory,auth-burst   # a subset
```

Each task in [`evals/tasks.json`](evals/tasks.json) is a question with regexes the answer must match, taken from the docs at the pinned commit (Edge Functions, Storage and Realtime limits, Auth rate limiting, RLS, Queues, Cron, pgvector). The runner:

1. Asks every question in two arms: **no_tool** (model memory only) and **tool** (the MCP server, called over an in-memory MCP transport, the same code path as stdio).
2. Repeats each arm N times and reports the mean success rate, its standard deviation across repeats, and which tasks flip between pass and fail.
3. Records tool calls, input and output tokens and cost per task, so a gain in accuracy can be weighed against what it costs.
4. Treats a refusal as a failure and does not enable model fallbacks, so one run measures one model.

Results are written to `results/latest.md` and a JSON file per run.

### Results

_Not run yet in this repo. Results will be added here after the first run._

### Known gaps

- Long natural-language questions rank worse than keyword queries with plain BM25; for a few limit questions the answer sits in a table section that ranks below prose pages. Agents usually search with keywords, but hybrid search (BM25 plus pgvector embeddings) is the next step.
- Assertions are regexes, which is right for numeric limits but would need an LLM judge with a rubric for open-ended "how do I" questions.

## Project layout

```
src/corpus.ts    MDX cleanup, partials, table compaction, chunking by heading
src/search.ts    BM25 index
src/tools.ts     search_docs / get_doc output formatting and truncation
src/server.ts    MCP server (tool registration, input schemas)
src/cli.ts       stdio entry point
evals/           tasks, harness (manual tool loop over MCP), runner, Ollama adapter
scripts/         docs fetcher (pinned commit)
test/            Vitest suites and fixtures
```

## License

MIT. The Supabase documentation is not included in the repo; `npm run fetch-docs` downloads it from [supabase/supabase](https://github.com/supabase/supabase) (Apache-2.0).
