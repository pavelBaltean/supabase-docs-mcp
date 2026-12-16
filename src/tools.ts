import type { SearchIndex } from "./search.js";

export interface SearchOptions {
  limit?: number;
  /** Maximum characters per returned chunk. Long results cost tokens and can make the agent worse. */
  maxChars?: number;
}

function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars).trimEnd()}\n[...truncated, use get_doc for the full page]`;
}

export function searchDocs(index: SearchIndex, query: string, { limit = 4, maxChars = 1200 }: SearchOptions = {}): string {
  const hits = index.search(query, limit);
  if (hits.length === 0) return `No results for "${query}". Try different keywords.`;
  return hits
    .map(({ chunk }, i) => `[${i + 1}] ${chunk.title} > ${chunk.heading}\npath: ${chunk.path}\nurl: ${chunk.url}\n\n${truncate(chunk.text, maxChars)}`)
    .join("\n\n---\n\n");
}

export function getDoc(index: SearchIndex, path: string, maxChars = 12000): string {
  const chunks = index.getDocument(path);
  if (chunks.length === 0) return `No page at path "${path}". Use search_docs to find valid paths.`;
  const text = chunks.map((c) => `## ${c.heading}\n\n${c.text}`).join("\n\n");
  return `# ${chunks[0].title}\nurl: ${chunks[0].url}\n\n${truncate(text, maxChars)}`;
}
