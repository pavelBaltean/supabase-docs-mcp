import { describe, expect, it } from "vitest";
import { chunkDocument, cleanMdx, resolveSharedData, slugify, splitText } from "../src/corpus.js";
import { configToJson } from "../scripts/config-to-json.js";

describe("content fidelity", () => {
  it("keeps import lines and JSX inside code blocks", () => {
    const src = "import X from 'x'\n\n```js\nimport { createClient } from '@supabase/supabase-js'\n<Auth supabaseClient={supabase} />\n```\n";
    const { body } = cleanMdx(src);
    expect(body).toContain("import { createClient } from '@supabase/supabase-js'");
    expect(body).toContain("<Auth supabaseClient={supabase} />");
    expect(body).not.toContain("import X from 'x'");
  });

  it("replaces SharedData config paths with their values", () => {
    const sharedData = { auth: { rate_limits: { otp: { period: { value: 60, unit: "seconds" } }, sms: { requests_per_hour: { value: 30 } } } } };
    const { body } = cleanMdx('OTP every <SharedData data="config">auth.rate_limits.otp.period</SharedData>, SMS <SharedData data="config">auth.rate_limits.sms.requests_per_hour</SharedData>/h', { sharedData });
    expect(body).toBe("OTP every 60 seconds, SMS 30/h");
    expect(resolveSharedData(sharedData, "auth.missing")).toBeUndefined();
  });

  it("removes custom heading anchors and puts section anchors in URLs", () => {
    const chunks = chunkDocument("ai/hnsw.mdx", "Intro\n\n## HNSW, understanding `m` [#hnsw-m]\nA\n\n## Rate limits\nB");
    expect(chunks.map((c) => [c.heading, c.url])).toEqual([
      ["ai/hnsw", "https://supabase.com/docs/guides/ai/hnsw"],
      ["HNSW, understanding `m`", "https://supabase.com/docs/guides/ai/hnsw#hnsw-m"],
      ["Rate limits", "https://supabase.com/docs/guides/ai/hnsw#rate-limits"],
    ]);
    expect(slugify("Edge Functions `limits`!")).toBe("edge-functions-limits");
  });

  it("splits long sections, repeating table headers and keeping code blocks whole", () => {
    const table = ["| Limit | Value |", "| --- | --- |", ...Array.from({ length: 40 }, (_, i) => `| row ${i} | ${i} |`)].join("\n");
    const pieces = splitText(table, 200);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(p.startsWith("| Limit | Value |\n| --- | --- |")).toBe(true);
    const code = "```\n" + "x\n".repeat(500) + "```";
    expect(splitText(code, 100)).toEqual([code]);
  });
});

describe("configToJson", () => {
  it("turns the shared-data TypeScript literal into JSON without running it", () => {
    const ts = "const config = {\n  auth: {\n    /** doc */\n    otp: { period: { value: 60, unit: 'seconds', }, },\n  },\n  pausing: { free_tier: { value: '1', unit: 'week' } },\n} as const\n\nexport default config\n";
    expect(JSON.parse(configToJson(ts))).toEqual({ auth: { otp: { period: { value: 60, unit: "seconds" } } }, pausing: { free_tier: { value: "1", unit: "week" } } });
  });
});
