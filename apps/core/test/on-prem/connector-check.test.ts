import { describe, expect, it } from "vite-plus/test";

import {
  checkConnector,
  generateConnectorTools,
} from "../../src/connections/connector-check.ts";
import { onPrem } from "./builds-harness.ts";

// A connector's source checked, and its tools generated from a spec, on
// the sandbox host (src/connections/connector-check.ts): never in core's own
// process, whose Loader here throws if either reaches for it.

const fixtureFolder = "../../../connect/test/fixtures/pipedrive/";

const fixture = import.meta.glob<string>(
  "../../../connect/test/fixtures/pipedrive/**/*.{ts,yaml}",
  { query: "?raw", import: "default", eager: true }
);

const fixtureFile = (name: string): string => {
  const text = fixture[`${fixtureFolder}${name}`];
  if (text === undefined) {
    throw new Error(`No ${name} in Pipedrive's fixture.`);
  }
  return text;
};

/** Pipedrive's source: every TypeScript file of its folder, by its path there. */
const files: Record<string, string> = Object.fromEntries(
  Object.entries(fixture).flatMap(([at, text]) =>
    at.endsWith(".ts") ? [[at.slice(fixtureFolder.length), text]] : []
  )
);

describe("a connector on-prem", () => {
  it("is checked and generated on the sandbox host", async () => {
    const generated = await generateConnectorTools(
      onPrem,
      "connector:test",
      new TextEncoder().encode(fixtureFile("openapi.yaml")),
      "https://developers.pipedrive.com/docs/api/v1/openapi-v2.yaml",
      { scheme: "api_key", reach: "company" }
    );
    const checked = await checkConnector(onPrem, "connector:test", {
      files: {
        ...files,
        "tools.gen.ts": generated.ok ? generated.source : "",
      },
      entry: "connector.ts",
    });

    expect({
      generated:
        generated.ok && generated.source === fixtureFile("tools.gen.ts"),
      diagnostics: checked.diagnostics,
      built: checked.code !== undefined,
    }).toStrictEqual({ generated: true, diagnostics: [], built: true });
  });
});
