import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface Chunk {
  id: string;
  path: string;
  url: string;
  title: string;
  heading: string;
  text: string;
}

const DOCS_BASE = "https://supabase.com/docs/guides/";

const PARTIALS_DIR = "_partials";

function listMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === PARTIALS_DIR) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listMarkdown(full));
    else if (/\.mdx?$/.test(name)) out.push(full);
  }
  return out.sort();
}

/** Collapses the column padding in markdown tables, which otherwise costs tokens and pushes rows past the result limit. */
export function compactTables(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.trimStart().startsWith("|") ? line.replace(/-{3,}/g, "---").replace(/ {2,}/g, " ") : line))
    .join("\n");
}

/** Strips frontmatter, imports/exports and JSX tags so only readable prose and code remain. */
export function cleanMdx(source: string): { title: string; body: string } {
  let body = source.replace(/\r\n/g, "\n");
  let title = "";
  const fm = body.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    title = fm[1].match(/^title:\s*['"]?(.*?)['"]?\s*$/m)?.[1] ?? "";
    body = body.slice(fm[0].length);
  }
  body = body
    .replace(/^(import|export) .*$/gm, "")
    .replace(/<\/?[A-Z$][\w.]*(\s[^>]*)?\/?>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, body: compactTables(body) };
}

/** Splits a document into chunks at `##` and `###` headings. */
export function chunkDocument(path: string, source: string): Chunk[] {
  const { title, body } = cleanMdx(source);
  const slug = path.replace(/\.mdx?$/, "").split(sep).join("/");
  const url = DOCS_BASE + slug;
  const docTitle = title || slug;
  const chunks: Chunk[] = [];
  let heading = docTitle;
  let lines: string[] = [];
  let inCode = false;
  const flush = () => {
    const text = lines.join("\n").trim();
    if (text) chunks.push({ id: `${slug}#${chunks.length}`, path: slug, url, title: docTitle, heading, text });
    lines = [];
  };
  for (const line of body.split("\n")) {
    if (line.startsWith("```")) inCode = !inCode;
    const h = !inCode && line.match(/^#{2,3}\s+(.*)$/);
    if (h) {
      flush();
      heading = h[1].trim();
    } else {
      lines.push(line);
    }
  }
  flush();
  return chunks;
}

/** Inlines `<$Partial path="x.mdx" />` includes; unknown partials are dropped. */
export function resolvePartials(source: string, readPartial: (path: string) => string | undefined, depth = 0): string {
  return source.replace(/<\$Partial\s+path="([^"]+)"[^>]*\/>/g, (_, path: string) => {
    const partial = depth < 3 ? readPartial(path) : undefined;
    return partial === undefined ? "" : resolvePartials(partial.replace(/^---\n[\s\S]*?\n---\n/, ""), readPartial, depth + 1);
  });
}

export function loadCorpus(dir: string): Chunk[] {
  const readPartial = (path: string) => {
    try {
      return readFileSync(join(dir, PARTIALS_DIR, path), "utf8");
    } catch {
      return undefined;
    }
  };
  return listMarkdown(dir).flatMap((file) =>
    chunkDocument(relative(dir, file), resolvePartials(readFileSync(file, "utf8"), readPartial)),
  );
}
