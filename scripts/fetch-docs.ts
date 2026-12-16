// Downloads the Supabase guides, the partials they include and the shared config values they reference
// (Apache-2.0, github.com/supabase/supabase) at a pinned commit into ./corpus.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configToJson } from "./config-to-json.js";

const COMMIT = process.env.SUPABASE_DOCS_COMMIT ?? "1595a93a8d6e63fb7db8f8c7fdd9835dacf2a30d";
const CONTENT = "apps/docs/content/";
const OUT = process.argv[2] ?? "corpus";
const headers: Record<string, string> = process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};

async function get(url: string, attempts = 3): Promise<Response> {
  for (let i = 1; ; i++) {
    const res = await fetch(url, { headers });
    if (res.ok || i === attempts) return res;
    await new Promise((r) => setTimeout(r, 1000 * i));
  }
}

const treeRes = await get(`https://api.github.com/repos/supabase/supabase/git/trees/${COMMIT}?recursive=1`);
const tree = (await treeRes.json()) as { tree?: { path: string; type: string }[]; truncated?: boolean; message?: string };
if (!treeRes.ok || !tree.tree) throw new Error(`GitHub tree request failed: ${tree.message ?? treeRes.status}. Set GITHUB_TOKEN if rate limited.`);
if (tree.truncated) throw new Error("GitHub returned a truncated tree; the corpus would be incomplete.");

const files = tree.tree
  .filter((e) => e.type === "blob" && e.path.endsWith(".mdx") && !e.path.includes("/_fixtures/"))
  .filter((e) => e.path.startsWith(`${CONTENT}guides/`) || e.path.startsWith(`${CONTENT}_partials/`))
  .map((e) => e.path);

rmSync(OUT, { recursive: true, force: true });
const queue = [...files];
await Promise.all(
  Array.from({ length: 16 }, async () => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const res = await get(`https://raw.githubusercontent.com/supabase/supabase/${COMMIT}/${path}`);
      if (!res.ok) throw new Error(`${res.status} for ${path}`);
      const rel = path.slice(CONTENT.length).replace(/^guides\//, "");
      const target = join(OUT, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, await res.text());
    }
  }),
);

const config = await get(`https://raw.githubusercontent.com/supabase/supabase/${COMMIT}/packages/shared-data/config.ts`);
if (!config.ok) throw new Error(`${config.status} for shared-data config`);
mkdirSync(join(OUT, "_shared"), { recursive: true });
writeFileSync(join(OUT, "_shared", "config.json"), configToJson(await config.text()));

console.log(`Fetched ${files.length} pages and partials plus shared config at ${COMMIT.slice(0, 7)} into ${OUT}/`);
