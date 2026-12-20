import type { PersonReader } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";

import { forIdentityRead } from "../src/identity.ts";
import { findMemories } from "../src/recall-memories.ts";
import type { Reached } from "../src/recall-memories.ts";
import type { BrainStore } from "../src/store.ts";

export const lookupContexts = async (
  store: DurableObjectStub<BrainStore>,
  hits: Reached[],
  as: PersonReader,
  withheld?: Set<string>
) =>
  await runInDurableObject(store, (_store, state) => {
    const { sql } = state.storage;
    const exec = sql.exec.bind(sql);
    const queries: string[] = [];
    Object.defineProperty(sql, "exec", {
      configurable: true,
      value: (...args: Parameters<typeof sql.exec>) => {
        queries.push(args[0]);
        return exec(...args);
      },
    });
    try {
      const { memories } = findMemories(
        sql,
        {
          reader: forIdentityRead(as, withheld),
          at: Date.now(),
          question: "",
          words: hits,
          meaning: [],
          links: undefined,
          withPassages: true,
          inProse: () => false,
        },
        (_way, run) => run()
      );
      return {
        contexts: memories.words.map(({ context }) => context),
        queries: queries.filter((query) => /\bchunks\b/iu.test(query)),
      };
    } finally {
      Object.defineProperty(sql, "exec", {
        configurable: true,
        value: exec,
      });
    }
  });
