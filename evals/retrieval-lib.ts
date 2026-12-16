import type { SearchIndex } from "../src/search.js";
import type { Task } from "./lib.js";

export interface RetrievalTask extends Task {
  /** Page paths where the answer is documented. */
  gold: string[];
  /** A short keyword query for the same need, the way agents tend to search. */
  keywords: string;
}

export interface RetrievalMetrics {
  recallAt1: number;
  recallAt4: number;
  /** Mean reciprocal rank of the first relevant section in the top 10. */
  mrr: number;
  missesAt4: string[];
}

/** A hit is a section from a gold page whose text matches every answer pattern of the task. */
export function isRelevant(task: RetrievalTask, chunk: { path: string; text: string }): boolean {
  return task.gold.includes(chunk.path) && task.expect.every((p) => new RegExp(p, "i").test(chunk.text));
}

export function retrievalMetrics(index: SearchIndex, tasks: RetrievalTask[], query: (t: RetrievalTask) => string): RetrievalMetrics {
  let at1 = 0;
  let at4 = 0;
  let rr = 0;
  const missesAt4: string[] = [];
  for (const task of tasks) {
    const rank = index.search(query(task), 10).findIndex((hit) => isRelevant(task, hit.chunk)) + 1;
    if (rank === 1) at1++;
    if (rank >= 1 && rank <= 4) at4++;
    else missesAt4.push(task.id);
    if (rank > 0) rr += 1 / rank;
  }
  const n = tasks.length || 1;
  return { recallAt1: at1 / n, recallAt4: at4 / n, mrr: rr / n, missesAt4 };
}
