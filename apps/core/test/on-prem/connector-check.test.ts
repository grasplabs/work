import { describe, expect, it } from "vite-plus/test";

import {
  checkConnector,
  generateConnectorTools,
} from "../../src/connector-check.ts";
import { onPrem } from "./builds-harness.ts";

// A connector's source checked, and its tools generated from a spec, on
// the sandbox host (src/connector-check.ts): never in core's own process,
// whose Loader here throws if either reaches for it.

const fixture = import.meta.glob<string>(
  "../../../connect/test/fixtures/pipedrive/*.{ts,yaml}",
  { query: "?raw", import: "default", eager: true }
);

const fixtureFile = (name: string): string => {
  const text = fixture[`../../../connect/test/fixtures/pipedrive/${name}`];
  if (text === undefined) {
    throw new Error(`No ${name} in Pipedrive's fixture.`);
  }
  return text;
};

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
        "connector.ts": fixtureFile("connector.ts"),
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
