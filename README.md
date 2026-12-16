# supabase-docs-mcp

An MCP server that lets agents search the Supabase documentation, built eval-first: the repo ships with an eval harness that measures whether the tool actually makes an agent better than answering from memory.

- **Server:** two read-only tools over stdio, `search_docs` (BM25 over ~8,500 doc sections) and `get_doc` (a page by path or URL, paged for long pages).
- **Retrieval eval in CI:** recall@k and MRR against labelled gold pages, with no LLM in the loop; the build fails if search quality drops below the committed baseline.
- **End-to-end eval:** 20 factual questions with deterministic assertions, answered from memory, with this server, and with the official Supabase MCP `search_docs`; repeated runs, paired per-task comparison with a bootstrap interval, tokens, cost and latency per task.
- **Tests and CI:** Vitest suites for the parser, search, the MCP protocol surface (in-memory and over the built stdio binary) and the eval harness, on Node 20 and 22.

### Results so far

Local `qwen2.5:14b` via Ollama, 20 tasks × 3 repeats per arm (no_tool and this server at `4585c99`, the official arm in a separate run at `7ca730d`):

| Arm | Task success | Tool calls / task | Input tokens / task | Latency / task |
|---|---|---|---|---|
| no_tool (memory only) | 5% | 0 | 78 | 5.7 s |
| this server | **65%** | 1.0 | 1,615 | 21.5 s |
| official Supabase MCP `search_docs` | 2% | 1.6 | 4,115 | 21.2 s |

Paired by task: **+60 points** (95% bootstrap CI +42 to +75). The tool arm is noisy: success varies by ±12 points between repeats, and 10 of its 12 failing tasks pass in at least one repeat. Of the 21 failed runs with the tool, 16 were answers in Thai (a known `qwen2.5` habit, graded as failures), 3 never called the tool, and only 3 were retrieval misses, all on one task that the retrieval eval also flags. So for this model the bottleneck is instruction following, not search.

The official `search_docs` scored 2% with the same model (this server minus official, paired by task: +63 points, 95% CI +47 to +78). That is a statement about a 14B local model, not about the official tool in general: in 20 of 60 runs the model never called it, and in most of the rest its answers report GraphQL query errors before falling back to memory. When the query is valid, the tool returns the right page. The likely lesson is that a tool whose input is a query language raises the bar for the model, which is worth measuring with Claude before drawing conclusions; the harness supports that run, I have not paid for it yet.

Retrieval (`npm run eval:retrieval`, the CI gate):

| Query form | Recall@1 | Recall@4 | MRR@10 |
|---|---|---|---|
| full question | 70% | 95% | 0.78 |
| keyword query | 55% | 75% | 0.64 |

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
| `get_doc` | `path` or docs URL, optional `offset` | The page, 12,000 characters at a time, with the offset to continue from |

Design choices:

- **Small, section-sized results.** Sections are split at about 1,000 characters on paragraph, list-item or table-row boundaries, and split tables repeat their header row, so a hit carries its own context. Code blocks are never cut. Long tool output costs tokens on every following turn and can bury the answer.
- **What the docs site renders, not the raw MDX.** Shared `<$Partial>` includes are inlined and `<SharedData>` config values are resolved (without this, the Auth rate limits table shows config keys instead of numbers). Imports and JSX are stripped from prose but kept inside code samples.
- **Tables are compacted.** Collapsing the alignment padding in markdown tables roughly halves their size.
- **Section URLs.** Every hit links to its section anchor, not just the page.
- **Errors tell the agent what to do next** ("No results... try different keywords", "Use search_docs to find valid paths") instead of returning an empty string.
- **Read-only** and annotated with `readOnlyHint`.

## Evals

```bash
npm run eval:retrieval                        # search quality, no LLM, seconds

# end to end, free with a local model through Ollama
ollama pull qwen2.5:14b
npm run eval -- --model ollama:qwen2.5:14b --repeats 3 --arms no_tool,tool,official

# or Claude via the Anthropic API
export ANTHROPIC_API_KEY=...
npm run eval -- --model claude-haiku-5-5 --repeats 3

npm run eval -- --only ef-memory,auth-burst   # a subset
```

Each task in [`evals/tasks.json`](evals/tasks.json) is a question with regexes the answer must match, taken from the docs at the pinned commit (Edge Functions, Storage and Realtime limits, Auth rate limiting, RLS, Queues, Cron, pgvector). The runner:

1. Asks every question in up to three arms: **no_tool** (model memory only), **tool** (this server, through an MCP client over an in-memory transport) and **official** (a reimplementation of the official [Supabase MCP](https://github.com/supabase/mcp) `search_docs`: same name, input schema and description, querying the same public Content API).
2. Repeats each arm N times and reports the success rate, its spread across repeats, and which tasks flip between pass and fail.
3. Compares arms paired by task, with a 95% bootstrap interval on the difference, so a handful of easy tasks cannot carry the result.
4. Records tool calls, tokens, cost and latency per task, so a gain in accuracy can be weighed against what it costs.
5. Treats a refusal, a thrown error and an answer not in English as failures, and does not enable model fallbacks, so one run measures one model. Every run is streamed to a JSONL file, so a crash does not lose finished work.

`npm run eval:retrieval` scores search alone: each task has labelled gold pages, and a hit counts only if it comes from a gold page and contains the answer. It runs each task as the full question and as a short keyword query. The BM25 parameters (k1 0.9, b 0.3) were picked on this same set, so these numbers are optimistic; a held-out set is on the list below.

### How this differs from the official Supabase MCP

The official server's `search_docs` takes a GraphQL query against the hosted Content API and puts the GraphQL schema in the tool description. That is flexible and always current, but the model has to write valid GraphQL, and full pages come back. This server takes plain keywords, returns section-sized hits, and works offline at a pinned docs commit, which is what makes runs reproducible. The `official` arm exists to measure that trade-off instead of asserting it.

### Known gaps

- The task set is narrow: 10 of 20 tasks come from one page (Edge Functions limits) and most ask for plan limits a model cannot know from memory, so the no-tool arm is close to zero by design and the result mostly shows that lookup beats guessing. Because tasks sharing a page are not independent, the bootstrap interval is narrower than it should be. Next: a larger set from other pages, including "how do I" tasks, with a held-out split for tuning.
- The `official` arm queries the live Content API while the expected answers come from the docs pinned at `1595a93`; a limit that changed since then fails that arm by construction, so its failures need checking against the live page before counting them.
- Latency is measured with concurrent requests to one local Ollama instance, so it includes queueing and is only comparable within a run.
- Plain BM25 misses paraphrases (keyword recall@4 is 75%); hybrid search with pgvector embeddings is the obvious next experiment, judged by the same retrieval gate.
- Assertions are regexes, which suits numeric limits; open-ended "how do I" questions would need an LLM judge with a rubric, calibrated against human labels.
- Results above are from one local model; the harness supports Claude through the Anthropic API, which I have not run here.

## Project layout

```
src/corpus.ts    MDX cleanup, partials, shared config values, table compaction, chunking
src/search.ts    BM25 index with light stemming
src/tools.ts     search_docs / get_doc output formatting, path normalisation, paging
src/server.ts    MCP server (tool registration, input schemas)
src/cli.ts       stdio entry point
evals/           tasks with gold pages, end-to-end harness, retrieval eval, official baseline, Ollama adapter
scripts/         docs fetcher (pinned commit) and shared-config converter
test/            Vitest suites and fixtures
```

## License

MIT. The Supabase documentation is not included in the repo; `npm run fetch-docs` downloads it from [supabase/supabase](https://github.com/supabase/supabase) (Apache-2.0).
