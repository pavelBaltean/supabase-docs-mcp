import type { Chunk } from "./corpus.js";

const STOPWORDS = new Set(
  "a an and are as at be by can do does for from how i in is it of on or that the this to what when which with you your".split(" "),
);

/** A light suffix stemmer so "limits", "limited" and "limit" match; short tokens are left alone. */
export function stem(token: string): string {
  if (token.length <= 4 || /\d/.test(token)) return token;
  if (token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 5) return token.slice(0, -2);
  if (token.endsWith("es") && /(x|ch|sh)es$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) return token.slice(0, -1);
  return token;
}

/** Lowercases, splits on anything that is not a letter, digit or underscore, drops stopwords and stems. Single digits are kept. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => (t.length > 1 || /\d/.test(t)) && !STOPWORDS.has(t))
    .map(stem);
}

export interface SearchHit {
  chunk: Chunk;
  score: number;
}

/** Okapi BM25 over chunks; headings and titles are indexed twice to boost them. */
export class SearchIndex {
  private readonly docs: { chunk: Chunk; tf: Map<string, number>; length: number }[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(
    readonly chunks: Chunk[],
    private readonly k1 = 0.9,
    private readonly b = 0.3,
  ) {
    this.docs = chunks.map((chunk) => {
      const tokens = tokenize(`${chunk.title} ${chunk.heading} ${chunk.title} ${chunk.heading} ${chunk.text}`);
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      return { chunk, tf, length: tokens.length };
    });
    this.avgLength = this.docs.reduce((sum, d) => sum + d.length, 0) / Math.max(this.docs.length, 1);
  }

  search(query: string, limit = 5): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    const n = this.docs.length;
    const hits: SearchHit[] = [];
    for (const doc of this.docs) {
      let score = 0;
      for (const term of terms) {
        const f = doc.tf.get(term);
        if (!f) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * doc.length) / this.avgLength));
      }
      if (score > 0) hits.push({ chunk: doc.chunk, score });
    }
    return hits.sort((x, y) => y.score - x.score).slice(0, limit);
  }

  getDocument(path: string): Chunk[] {
    return this.chunks.filter((c) => c.path === path);
  }
}
