import { definitionText } from "@grasp-os/runtime/definition";
import { appIdSchema } from "@grasp-os/shared/ids";
import { describe, expect, it } from "vite-plus/test";

import { appDefinition, appFiles } from "../../../scripts/seed/app-files.ts";
import { apps } from "../../../scripts/seed/apps.ts";
import { gateVerdict } from "./draft-verdicts.ts";
import { mockSessionIdp, personApi } from "./page-client.ts";

// The demo company's Apps (scripts/seed/app-files.ts), written as the seed
// writes them and built as the App's gate builds a draft once a builder
// saved it: a seed whose files core refuses, or whose page fails its
// checks, stops halfway.

mockSessionIdp();

describe("the seed's Apps", { timeout: 300_000 }, () => {
  it("are written and build without a problem, each board over its own table", async () => {
    const builder = await personApi("builder");
    const problems: Record<string, string[]> = {};
    for (const seed of apps) {
      const { name } = seed;
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { id } = await builder.api.apps.create({ name });
      const subject = { kind: "app", id } as const;
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { revision } = await builder.api.drafts.get(subject);
      const definition: unknown = JSON.parse(
        definitionText(appDefinition(seed))
      );
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const defined = await builder.api.apps.define(id, revision, {
        op: "setDefinition",
        definition,
      });
      expect(defined).toMatchObject({ ok: true });
      // The definition was the write after `revision`.
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const written = await builder.api.drafts.write(
        subject,
        revision + 1,
        appFiles(seed)
      );
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const { builds } = await gateVerdict(
        appIdSchema.parse(id),
        written.revision
      );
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
      Object.fromEntries(apps.map(({ name }) => [name, []]))
    );
  });
});
