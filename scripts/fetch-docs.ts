// Downloads the Supabase guides and the partials they include (Apache-2.0, github.com/supabase/supabase) at a pinned commit into ./corpus.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const COMMIT = process.env.SUPABASE_DOCS_COMMIT ?? "1595a93a8d6e63fb7db8f8c7fdd9835dacf2a30d";
const CONTENT = "apps/docs/content/";
const SOURCES = ["guides/", "_partials/"];
const OUT = process.argv[2] ?? "corpus";

const tree = (await (await fetch(`https://api.github.com/repos/supabase/supabase/git/trees/${COMMIT}?recursive=1`)).json()) as {
  tree: { path: string; type: string }[];
};
const files = tree.tree.filter((e) => e.type === "blob" && SOURCES.some((s) => e.path.startsWith(CONTENT + s)) && !e.path.includes("/_fixtures/") && e.path.endsWith(".mdx")).map((e) => e.path);

let done = 0;
const queue = [...files];
await Promise.all(
  Array.from({ length: 16 }, async () => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const res = await fetch(`https://raw.githubusercontent.com/supabase/supabase/${COMMIT}/${path}`);
      if (!res.ok) throw new Error(`${res.status} for ${path}`);
      const target = join(OUT, path.slice(CONTENT.length + "guides/".length * Number(path.startsWith(CONTENT + "guides/"))));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, await res.text());
      done++;
    }
  }),
);
console.log(`Fetched ${done} pages and partials at ${COMMIT.slice(0, 7)} into ${OUT}/`);
