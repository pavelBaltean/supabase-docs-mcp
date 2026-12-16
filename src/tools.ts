import type { SearchIndex } from "./search.js";

export interface SearchOptions {
  limit?: number;
  /** Maximum characters per returned chunk. Long results cost tokens and can make the agent worse. */
  maxChars?: number;
}

const DOCS_PREFIX = /^(https?:\/\/supabase\.com)?\/?(docs\/)?(guides\/)?/;

/** Accepts a path, a docs URL or a file name: `functions/limits`, `/functions/limits.mdx`, `https://supabase.com/docs/guides/functions/limits#runtime`. */
export function normalizePath(input: string): string {
  return input.trim().replace(DOCS_PREFIX, "").replace(/[#?].*$/, "").replace(/\.mdx?$/, "").replace(/\/$/, "");
}

export function searchDocs(index: SearchIndex, query: string, { limit = 4, maxChars = 1200 }: SearchOptions = {}): string {
  const hits = index.search(query, limit);
  if (hits.length === 0) return `No results for "${query}". Try different keywords.`;
  return hits
    .map(({ chunk }, i) => {
      const text = chunk.text.length <= maxChars ? chunk.text : `${chunk.text.slice(0, maxChars).trimEnd()}\n[...truncated, call get_doc with path "${chunk.path}" for the full page]`;
      return `[${i + 1}] ${chunk.title} > ${chunk.heading}\npath: ${chunk.path}\nurl: ${chunk.url}\n\n${text}`;
    })
    .join("\n\n---\n\n");
}

/** Returns a page, paged by `offset` (in characters) so long pages can be read in full. */
export function getDoc(index: SearchIndex, input: string, offset = 0, maxChars = 12000): string {
  const path = normalizePath(input);
  const chunks = index.getDocument(path);
  if (chunks.length === 0) return `No page at path "${path}". Use search_docs to find valid paths.`;
  const sections: string[] = [];
  for (const c of chunks) {
    const last = sections.at(-1);
    if (last?.startsWith(`## ${c.heading}\n`)) sections[sections.length - 1] = `${last}\n\n${c.text}`;
    else sections.push(`## ${c.heading}\n\n${c.text}`);
  }
  const full = sections.join("\n\n");
  const page = full.slice(offset, offset + maxChars);
  const end = offset + page.length;
  const header = `# ${chunks[0].title}\nurl: ${chunks[0].url.replace(/#.*$/, "")}\ncharacters ${offset}-${end} of ${full.length}`;
  const more = end < full.length ? `\n\n[...page continues, call get_doc with path "${path}" and offset ${end}]` : "";
  return `${header}\n\n${page}${more}`;
}
