import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface Chunk {
  id: string;
  path: string;
  /** Page URL with the section anchor. */
  url: string;
  title: string;
  heading: string;
  text: string;
}

export interface ParseOptions {
  /** Values for `<SharedData data="config">a.b.c</SharedData>`, from the docs' shared-data package. */
  sharedData?: Record<string, unknown>;
  /** Sections longer than this are split at paragraph boundaries outside code blocks. */
  maxChunkChars?: number;
}

const DOCS_BASE = "https://supabase.com/docs/guides/";
const PARTIALS_DIR = "_partials";
const SHARED_DATA_FILE = "_shared/config.json";
const DEFAULT_MAX_CHUNK_CHARS = 1000;

function listMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith("_")) continue;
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

/** Resolves `a.b.c` in the shared data; `{ value, unit }` objects render as "value unit", like the docs site does. */
export function resolveSharedData(data: Record<string, unknown> | undefined, path: string): string | undefined {
  let node: unknown = data;
  for (const key of path.split(".")) node = node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined;
  if (node && typeof node === "object" && "value" in node) {
    const { value, unit } = node as { value: unknown; unit?: unknown };
    return `${value}${unit ? ` ${unit}` : ""}`;
  }
  return typeof node === "string" || typeof node === "number" ? String(node) : undefined;
}

const isFence = (line: string) => line.trimStart().startsWith("```");

/**
 * Strips frontmatter, MDX imports/exports and JSX tags so only readable prose and code remain.
 * Code blocks are left untouched, so samples keep their import lines and JSX.
 */
export function cleanMdx(source: string, { sharedData }: ParseOptions = {}): { title: string; body: string } {
  let body = source.replace(/\r\n/g, "\n");
  let title = "";
  const fm = body.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    title = fm[1].match(/^title:\s*['"]?(.*?)['"]?\s*$/m)?.[1] ?? "";
    body = body.slice(fm[0].length);
  }
  let inCode = false;
  const lines = body.split("\n").map((line) => {
    if (isFence(line)) {
      inCode = !inCode;
      return line;
    }
    if (inCode) return line;
    if (/^(import|export) /.test(line)) return "";
    return line
      .replace(/<SharedData data="config">([^<]+)<\/SharedData>/g, (raw, path: string) => resolveSharedData(sharedData, path.trim()) ?? raw)
      .replace(/<\/?[A-Z$][\w.]*(\s[^>]*)?\/?>/g, "");
  });
  return { title, body: compactTables(lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()) };
}

/** GitHub-style heading slug, which the docs site uses for section anchors. */
export function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** Splits text at blank lines outside code blocks into pieces of at most `max` characters where possible. */
export function splitText(text: string, max: number): string[] {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let inCode = false;
  for (const line of text.split("\n")) {
    if (isFence(line)) inCode = !inCode;
    if (!inCode && line.trim() === "" && current.length) {
      paragraphs.push(current.join("\n"));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) paragraphs.push(current.join("\n"));

  const pieces: string[] = [];
  let piece = "";
  for (const p of paragraphs.flatMap((para) => splitParagraph(para, max))) {
    if (piece && piece.length + p.length + 2 > max) {
      pieces.push(piece);
      piece = p;
    } else {
      piece = piece ? `${piece}\n\n${p}` : p;
    }
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Splits an oversized paragraph line by line: tables repeat their header row in every piece, lists split between items.
 * Code blocks stay whole, since a cut code sample is worse for an agent than a long one.
 */
function splitParagraph(paragraph: string, max: number): string[] {
  if (paragraph.length <= max || isFence(paragraph)) return [paragraph];
  const lines = paragraph.split("\n");
  const isTable = lines.every((l) => l.trimStart().startsWith("|"));
  const header = isTable && lines.length > 2 && /^\s*\|[\s:|-]+\|\s*$/.test(lines[1]) ? lines.slice(0, 2) : [];
  const body = lines.slice(header.length);
  const pieces: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of body) {
    const startsItem = isTable || /^\s{0,1}([-*]|\d+\.)\s/.test(line);
    if (current.length && startsItem && size + line.length > max) {
      pieces.push([...header, ...current].join("\n"));
      current = [];
      size = header.join("\n").length;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length) pieces.push([...header, ...current].join("\n"));
  return pieces;
}

/** Splits a document into chunks at `##` and `###` headings, then splits long sections. */
export function chunkDocument(path: string, source: string, options: ParseOptions = {}): Chunk[] {
  const { title, body } = cleanMdx(source, options);
  const max = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const slug = path.replace(/\.mdx?$/, "").split(sep).join("/");
  const pageUrl = DOCS_BASE + slug;
  const docTitle = title || slug;
  const chunks: Chunk[] = [];
  let heading = docTitle;
  let anchor = "";
  let lines: string[] = [];
  let inCode = false;
  const flush = () => {
    const text = lines.join("\n").trim();
    for (const part of text ? splitText(text, max) : []) {
      chunks.push({ id: `${slug}#${chunks.length}`, path: slug, url: anchor ? `${pageUrl}#${anchor}` : pageUrl, title: docTitle, heading, text: part });
    }
    lines = [];
  };
  for (const line of body.split("\n")) {
    if (isFence(line)) inCode = !inCode;
    const h = !inCode && line.match(/^#{2,3}\s+(.*)$/);
    if (h) {
      flush();
      const custom = h[1].match(/\s*\[#([\w-]+)\]\s*$/);
      heading = h[1].replace(/\s*\[#[\w-]+\]\s*$/, "").trim();
      anchor = custom?.[1] ?? slugify(heading);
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

export function loadCorpus(dir: string, options: ParseOptions = {}): Chunk[] {
  if (!existsSync(dir)) throw new Error(`Docs directory "${dir}" does not exist. Run "npm run fetch-docs" first.`);
  const sharedFile = join(dir, SHARED_DATA_FILE);
  const sharedData = options.sharedData ?? (existsSync(sharedFile) ? JSON.parse(readFileSync(sharedFile, "utf8")) : undefined);
  const readPartial = (path: string) => {
    try {
      return readFileSync(join(dir, PARTIALS_DIR, path), "utf8");
    } catch {
      return undefined;
    }
  };
  return listMarkdown(dir).flatMap((file) =>
    chunkDocument(relative(dir, file), resolvePartials(readFileSync(file, "utf8"), readPartial), { ...options, sharedData }),
  );
}
