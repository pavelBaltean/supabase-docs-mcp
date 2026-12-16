import { describe, expect, it } from "vitest";
import { loadCorpus } from "../src/corpus.js";
import { SearchIndex, tokenize } from "../src/search.js";
import { getDoc, searchDocs } from "../src/tools.js";

const index = new SearchIndex(loadCorpus(new URL("./fixtures/guides", import.meta.url).pathname));

describe("tokenize", () => {
  it("lowercases, splits on punctuation and drops stopwords", () => {
    expect(tokenize("What is the Max CPU-time?")).toEqual(["max", "cpu", "time"]);
  });
});

describe("SearchIndex", () => {
  it("ranks the matching section first", () => {
    expect(index.search("cpu time memory")[0].chunk.heading).toBe("Runtime limits");
    expect(index.search("policy role public")[0].chunk.path).toBe("database/rls");
  });

  it("returns nothing for unknown terms", () => {
    expect(index.search("kubernetes")).toEqual([]);
  });
});

describe("tools", () => {
  it("search_docs returns path and url and truncates long sections", () => {
    const out = searchDocs(index, "ports", { limit: 1, maxChars: 20 });
    expect(out).toContain("path: functions-limits");
    expect(out).toContain("https://supabase.com/docs/guides/functions-limits");
    expect(out).toContain("[...truncated");
  });

  it("search_docs and get_doc explain what to do when nothing matches", () => {
    expect(searchDocs(index, "kubernetes")).toMatch(/No results/);
    expect(getDoc(index, "nope")).toMatch(/Use search_docs/);
  });

  it("get_doc returns every section of a page", () => {
    const doc = getDoc(index, "functions-limits");
    expect(doc).toContain("## Runtime limits");
    expect(doc).toContain("## Other limits");
  });
});
