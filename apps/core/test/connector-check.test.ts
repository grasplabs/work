import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import pipedrive from "../../connect/test/fixtures/pipedrive/connector.ts";
import {
  checkConnector,
  checkConnectorMirror,
  generateConnectorTools,
} from "../src/connector-check.ts";
import { PlatformBoundError } from "../src/platform-sandbox.ts";
import { explodingTypes } from "./on-prem/builds-harness.ts";
import { sandboxStopping } from "./sandbox-stopping.ts";

// A connector's source checked, and its tools generated from a spec, in the
// sandbox (src/connector-check.ts), from its threat model: a spec is hostile
// input read only there, and stops at the sandbox's bounds as the spec's own
// verdict; source that imports past the SDK or holds the type checker says
// so where it does; and what the sandbox stops for the load is no verdict.
// Pipedrive's fixture is the connector of record, its spec beside it.

/** Pipedrive's fixture, as its files. */
const fixture = import.meta.glob<string>(
  "../../connect/test/fixtures/pipedrive/*.{ts,yaml}",
  { query: "?raw", import: "default", eager: true }
);

/** The fixture's file `name`. */
const fixtureFile = (name: string): string => {
  const text = fixture[`../../connect/test/fixtures/pipedrive/${name}`];
  if (text === undefined) {
    throw new Error(`No ${name} in Pipedrive's fixture.`);
  }
  return text;
};

const files = {
  "connector.ts": fixtureFile("connector.ts"),
  "tools.gen.ts": fixtureFile("tools.gen.ts"),
};

const spec = new TextEncoder().encode(fixtureFile("openapi.yaml"));

const specUrl = pipedrive.declaration.openapi?.url ?? "";

/** Whose checks these are, within the builders' share of the sandbox. */
const whose = "connector:test";

/** What a connector's isolate answers of its tools: plain data, any of it. */
type AnsweredTools = Record<
  string,
  { routes: readonly string[]; args: Record<string, unknown>; returns: unknown }
>;

/**
 * What Pipedrive's isolate answers of its shapes and manifest, as plain
 * data, with `change` made to its tools first.
 */
const answered = (
  change?: (tools: AnsweredTools) => void
): { declared: unknown; manifest: unknown } => {
  const { base, openapi, tools = {} } = pipedrive.declaration;
  const declared = structuredClone({
    base,
    openapi,
    tools: Object.fromEntries(
      Object.entries(tools).map(([name, { routes, args, returns }]) => [
        name,
        { routes, args, returns },
      ])
    ) satisfies AnsweredTools,
  });
  change?.(declared.tools);
  return { declared, manifest: structuredClone(pipedrive.manifest) };
};

/** `env` with a sandbox host that stops every run with `verdict`. */
const stoppedWith = (verdict: string) => ({
  ...env,
  SANDBOX_HOST: sandboxStopping({ verdict }).host,
});

/** A connector's diagnostics as `rule@line`, or `rule` where it has no line. */
const placed = ({
  diagnostics,
}: {
  diagnostics: readonly { rule: string; line?: number }[];
}): string[] =>
  diagnostics.map(({ rule, line }) =>
    line === undefined ? rule : `${rule}@${line}`
  );

describe("a connector's source, checked in the sandbox", () => {
  it("checks Pipedrive's source clean against the connector SDK's types, and gives its built code", async () => {
    const checked = await checkConnector(env, whose, {
      files,
      entry: "connector.ts",
    });

    expect({
      diagnostics: checked.diagnostics,
      exportsItsServer: checked.code?.includes("fetch") === true,
    }).toStrictEqual({ diagnostics: [], exportsItsServer: true });
  });

  it("says where a type is wrong and where it imports past the SDK, and gives no code", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": [
          'import { readFileSync } from "node:fs";',
          'import { defineConnector } from "@grasp-os/sdk/connector";',
          "",
          "export const title: string = 42;",
          "export default { defineConnector, readFileSync };",
          "",
        ].join("\n"),
      },
      entry: "connector.ts",
    });

    expect({
      placed: placed(checked),
      saysTheImport: checked.diagnostics
        .find(({ rule }) => rule === "build")
        ?.message.includes(
          'connector.ts imports "node:fs": a connector imports @grasp-os/sdk/connector or @grasp-os/sdk/connector/formats and its own files, nothing else.'
        ),
      code: checked.code,
    }).toStrictEqual({
      placed: ["TS2591@1", "TS2322@4", "build"],
      saysTheImport: true,
      code: undefined,
    });
  });

  it("refuses files that aren't a connector's own TypeScript before anything is checked", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": "export default 1;",
        "types.d.ts": "",
        "../outside.ts": "",
        "node_modules/x/index.ts": "",
        "page.tsx": "",
      },
      entry: "index.ts",
    });

    expect(
      checked.diagnostics.map(({ file, rule }) => `${rule} ${file ?? ""}`)
    ).toStrictEqual([
      "files types.d.ts",
      "files ../outside.ts",
      "files node_modules/x/index.ts",
      "files page.tsx",
      "files ",
    ]);
  });

  it("stops a type that expands without end at the check's ceiling, and says what to change", async () => {
    const checked = await checkConnector(env, whose, {
      files: {
        "connector.ts": `import { defineConnector } from "@grasp-os/sdk/connector";\n${explodingTypes}\nexport default defineConnector;\n`,
      },
      entry: "connector.ts",
    });

    expect(
      checked.diagnostics.filter(({ rule }) => rule === "limits")
    ).toStrictEqual([
      {
        rule: "limits",
        severity: "error",
        message:
          "The type check of the connector's files needs more memory than one check may use. A type that keeps expanding, one very large type or code nested very deeply is the usual cause. Simplify the connector's types, or split a very large file.",
      },
    ]);
  });
});

describe("a connector's spec, read in the sandbox", () => {
  it("generates Pipedrive's tools from its spec exactly as the repo's script did", async () => {
    const answer = await generateConnectorTools(env, whose, spec, specUrl, {
      scheme: "api_key",
      reach: "company",
    });

    expect(answer.ok && answer.source).toBe(files["tools.gen.ts"]);
  });

  it("refuses a spec it can't read, one that points at other documents among them, as the spec's own", async () => {
    const pointing = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      servers: [{ url: "https://api.example.test" }],
      paths: {
        "/deals": {
          get: {
            operationId: "getDeals",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      $ref: "https://169.254.169.254/latest/meta-data#/x",
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const generated = await Promise.all(
      ["paths: [\n  not: yaml", pointing].map(
        async (text) =>
          await generateConnectorTools(
            env,
            whose,
            new TextEncoder().encode(text),
            "https://api.example.test/openapi.json"
          )
      )
    );

    expect(
      generated.map((answer) =>
        answer.ok ? "generated" : answer.diagnostics.map(({ rule }) => rule)
      )
    ).toStrictEqual([["openapi"], ["openapi"]]);
  });

  it("holds Pipedrive's tools to its spec, and names a tool that breaks the rule", async () => {
    const renamed = answered((tools) => {
      const get = tools["deals.get"];
      if (get !== undefined) {
        get.args = { deal: get.args.id };
      }
    });

    const renamedFound = await checkConnectorMirror(env, whose, renamed, spec);

    expect({
      pipedrive: await checkConnectorMirror(env, whose, answered(), spec),
      renamed: renamedFound.map(
        ({ rule, message }) => `${rule} ${message.split(":")[0] ?? ""}`
      ),
    }).toStrictEqual({
      pipedrive: [],
      renamed: ["mirror deals.get"],
    });
  });

  it("says a spec or a check the sandbox stopped at its own bounds needs too much, and throws on a stop the load caused", async () => {
    const generated = await generateConnectorTools(
      stoppedWith("memory"),
      whose,
      spec,
      specUrl
    );
    const checked = await checkConnector(stoppedWith("cpu"), whose, {
      files,
      entry: "connector.ts",
    });
    const crashed = await generateConnectorTools(
      stoppedWith("crashed"),
      whose,
      spec,
      specUrl
    ).then(
      () => "answered",
      (error: unknown) => error instanceof PlatformBoundError && error.verdict
    );

    expect({
      generated: generated.ok ? "generated" : generated.diagnostics,
      checked: checked.diagnostics.map(({ message }) => message),
      crashed,
    }).toStrictEqual({
      generated: [
        {
          rule: "limits",
          severity: "error",
          message:
            "Reading the spec needs more memory than the sandbox gives one run. Use a smaller spec, or one with only the operations the connector needs.",
        },
      ],
      checked: [
        "Checking the connector needs more time than the sandbox gives one run. Simplify the connector's types, or split a very large file.",
        "Checking the connector needs more time than the sandbox gives one run. Simplify the connector's types, or split a very large file.",
      ],
      crashed: "crashed",
    });
  });
});
