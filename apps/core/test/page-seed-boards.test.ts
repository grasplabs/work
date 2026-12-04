import { appIdSchema } from "@grasp-os/shared/ids";
import { describe, expect, it } from "vite-plus/test";

import {
  boardFiles,
  boardOperations,
  boards,
} from "../../../scripts/seed/pages.ts";
import { testApp, writeApp } from "./app-definitions.ts";
import { gateVerdict } from "./draft-verdicts.ts";
import { mockSessionIdp, personApi } from "./page-client.ts";

// The demo company's board pages (scripts/seed/pages.ts), built as the
// App's gate builds a draft's pages once a builder saved them: a seed
// whose page fails its checks stops halfway.

mockSessionIdp();

describe("the seed's board pages", { timeout: 300_000 }, () => {
  it("build without a problem, each over its own table", async () => {
    const builder = await personApi("builder");
    const problems: Record<string, string[]> = {};
    for (const [name, board] of Object.entries(boards)) {
      const [table] = boardOperations(board);
      if (table?.op !== "addTable") {
        throw new Error(`${name} adds no table`);
      }
      const app = testApp(
        {
          name,
          tables: {
            [board.table]: {
              fields: table.fields ?? {},
              indexes: { by_stage: ["stage"] },
              access: { read: "appMembers", write: "appMembers" },
            },
          },
        },
        boardFiles(board)
      );
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { id } = await builder.api.apps.create({ name });
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const revision = await writeApp(builder.api, id, app);
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { builds } = await gateVerdict(appIdSchema.parse(id), revision);
      // Every build publishing waits on: the pages, the server and the lint.
      problems[name] = [
        ...builds.pages.diagnostics,
        ...builds.server.diagnostics,
        ...builds.lint.diagnostics,
      ].map(
        ({ file, line, rule, message }) => `${file}:${line} ${rule} ${message}`
      );
    }

    expect(problems).toStrictEqual(
      Object.fromEntries(Object.keys(boards).map((name) => [name, []]))
    );
  });
});
