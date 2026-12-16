import { describe, expect, it } from "vitest";
import { chunkDocument, cleanMdx, compactTables, loadCorpus, resolvePartials } from "../src/corpus.js";

const FIXTURES = new URL("./fixtures/guides", import.meta.url).pathname;

describe("cleanMdx", () => {
  it("reads the title and strips frontmatter, imports and JSX tags", () => {
    const { title, body } = cleanMdx("---\ntitle: 'Limits'\n---\nimport X from 'x'\n<Note>Keep this</Note>\n");
    expect(title).toBe("Limits");
    expect(body).toBe("Keep this");
  });
});

describe("compactTables", () => {
  it("collapses padding in table rows only", () => {
    expect(compactTables("| a     | b   |\n| ----- | --- |\ntext  with  spaces")).toBe("| a | b |\n| --- | --- |\ntext  with  spaces");
  });
});

describe("chunkDocument", () => {
  it("splits at h2/h3 headings but not at # lines inside code blocks", () => {
    const chunks = chunkDocument("functions/limits.mdx", "---\ntitle: 'Limits'\n---\nIntro\n\n## Runtime\nA\n```\n## not a heading\n```\n### Ports\nB");
    expect(chunks.map((c) => c.heading)).toEqual(["Limits", "Runtime", "Ports"]);
    expect(chunks[1].text).toContain("## not a heading");
    expect(chunks[0].url).toBe("https://supabase.com/docs/guides/functions/limits");
  });
});

describe("resolvePartials", () => {
  it("inlines known partials, drops unknown ones and stops on cycles", () => {
    const partials: Record<string, string> = { "a.mdx": "A <$Partial path=\"a.mdx\" />", "b.mdx": "---\nid: b\n---\nB" };
    const out = resolvePartials('x <$Partial path="b.mdx" /> y <$Partial path="missing.mdx" /> <$Partial path="a.mdx" />', (p) => partials[p]);
    expect(out).toContain("x B y");
    expect(out).not.toContain("missing");
    expect(out.match(/A/g)?.length).toBe(3);
  });
});

describe("loadCorpus", () => {
  it("loads pages, resolves partials and skips the partials folder itself", () => {
    const chunks = loadCorpus(FIXTURES);
    expect(new Set(chunks.map((c) => c.path))).toEqual(new Set(["functions-limits", "database/rls"]));
    expect(chunks.find((c) => c.heading === "Policies without a role")?.text).toContain("Wrap auth.uid()");
  });
});
