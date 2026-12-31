import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { runtimeBoundaryViolations } from "./check-runtime-boundary.ts";

// A small workspace (testdata/runtime-boundary) of the shape the check
// reads: the runtime in its folders (app, workflow, connector, common),
// the SDK, one connector, connect, whose Worker imports the connector's
// error rules, and the SDK's value cases, which a browser runs. Each test copies it and changes one file.
// What the connector entry reaches, the connector reaches too, through the
// SDK.

const fixture = path.join(import.meta.dirname, "../testdata/runtime-boundary");

const copies: string[] = [];

/** The violations in a copy of the fixture with `changes` written over it. */
const violationsWith = (
  changes: Record<string, string>
): { rule: string; chain: string[] }[] => {
  const copy = mkdtempSync(path.join(tmpdir(), "runtime-boundary-"));
  copies.push(copy);
  cpSync(fixture, copy, { recursive: true });
  for (const [file, source] of Object.entries(changes)) {
    mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    writeFileSync(path.join(copy, file), source);
  }
  return runtimeBoundaryViolations(copy);
};

describe(runtimeBoundaryViolations, () => {
  afterEach(() => {
    for (const copy of copies.splice(0)) {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("passes a workspace that keeps its boundaries", () => {
    expect(runtimeBoundaryViolations(fixture)).toStrictEqual([]);
  });

  it("refuses a package the SDK's value cases reach, which the browser would run unseen", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/values.js":
          'import { z } from "zod";\nexport const v = Object.freeze({ z });\n',
      })
    ).toStrictEqual([
      {
        rule: "browser-values",
        chain: [
          "packages/runtime/test/value-cases.js",
          "packages/runtime/src/common/values.js",
          "zod",
        ],
      },
    ]);
  });

  it("refuses another workspace package the SDK's value cases reach", () => {
    expect(
      violationsWith({
        "packages/runtime/test/value-cases.js":
          'import { v } from "../src/common/values.js";\nimport { query } from "@grasp-os/sdk/app/server";\nexport const runValueCases = () => [v, query];\n',
      })
    ).toContainEqual({
      rule: "browser-values",
      chain: [
        "packages/runtime/test/value-cases.js",
        "packages/sdk/src/server.js",
      ],
    });
  });

  it("refuses App code the connector entry reaches through another module", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/values.js":
          'export { defineTable } from "../app/define-table.js";\nexport const v = {};\n',
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/connector.js",
        "packages/runtime/src/common/values.js",
        "packages/runtime/src/app/define-table.js",
      ],
    });
  });

  it("refuses App code the reader of mail addresses reaches", () => {
    expect(
      violationsWith({
        "packages/runtime/src/connector/mail-addresses.js":
          'import { defineTable } from "../app/define-table.js";\nexport const addressesOf = () => defineTable;\n',
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/mail-addresses.js",
        "packages/runtime/src/app/define-table.js",
      ],
    });
  });

  it("refuses App code the recorded vendor answers reach", () => {
    expect(
      violationsWith({
        "packages/runtime/src/connector/fixtures.js":
          'import { defineTable } from "../app/define-table.js";\nexport const fixtureVendor = () => defineTable;\n',
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/fixtures.js",
        "packages/runtime/src/app/define-table.js",
      ],
    });
  });

  it("refuses workflow code the connector entry reaches", () => {
    expect(
      violationsWith({
        "packages/runtime/src/connector/define.js":
          'import { step } from "../workflow/workflow.js";\nexport const tool = () => step;\n',
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/connector.js",
        "packages/runtime/src/connector/define.js",
        "packages/runtime/src/workflow/workflow.js",
      ],
    });
  });

  it("refuses React reached from the connector entry through a package import", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/parse.js":
          'import { createRoot } from "react-dom/client";\nexport const parse = createRoot;\n',
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/connector.js",
        "packages/runtime/src/connector/define.js",
        "packages/runtime/src/common/parse.js",
        "react-dom/client",
      ],
    });
  });

  it("refuses a dynamic import of App code from the connector entry", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/values.js":
          'export const v = {};\nexport const table = () => import("../app/define-table.js");\n',
      }).map(({ rule }) => rule)
    ).toContain("connector-entry");
  });

  it("refuses an import() it can't follow from the connector entry", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/values.js":
          "export const v = {};\nexport const load = (name) => import(name);\n",
      })
    ).toContainEqual({
      rule: "connector-entry",
      chain: [
        "packages/runtime/src/connector/connector.js",
        "packages/runtime/src/common/values.js",
        "import() of a computed value in packages/runtime/src/common/values.js",
      ],
    });
  });

  it("lets a type-only import of App code through", () => {
    expect(
      violationsWith({
        "packages/runtime/src/common/values.ts":
          'import type { Table } from "../app/define-table.ts";\nexport type { Host } from "../app/host.ts";\nexport const v: Table = {};\n',
        "packages/runtime/src/common/values.js":
          'export * from "./values.ts";\n',
      })
    ).toStrictEqual([]);
  });

  it("checks a standalone connector that imports App code", () => {
    expect(
      violationsWith({
        "packages/connectors/vendor/index.ts":
          'export { host } from "@grasp-os/runtime/host";\n',
      })
    ).toStrictEqual([
      {
        rule: "connector-package",
        chain: [
          "packages/connectors/vendor/index.ts",
          "packages/runtime/src/app/host.js",
        ],
      },
    ]);
  });

  it("refuses the App host reached from a connector's own file", () => {
    expect(
      violationsWith({
        "packages/connectors/sample/src/list.js":
          'import { host } from "@grasp-os/runtime/host";\nexport const list = { host };\n',
      })
    ).toStrictEqual([
      {
        rule: "connector-package",
        chain: [
          "packages/connectors/sample/src/index.js",
          "packages/connectors/sample/src/list.js",
          "packages/runtime/src/app/host.js",
        ],
      },
    ]);
  });

  it("refuses App code a connector reaches through the SDK", () => {
    expect(
      violationsWith({
        "packages/connectors/sample/src/list.js":
          'export { defineTable as list } from "@grasp-os/sdk/app/server";\n',
      })
    ).toStrictEqual([
      {
        rule: "connector-package",
        chain: [
          "packages/connectors/sample/src/index.js",
          "packages/connectors/sample/src/list.js",
          "packages/sdk/src/server.js",
          "packages/runtime/src/app/server.js",
        ],
      },
    ]);
  });

  it("refuses the SDK a connector's module connect's Worker imports runs, through its own file too", () => {
    expect(
      violationsWith({
        "packages/connectors/sample/src/errors.js":
          'export { codes as sampleErrors } from "./codes.js";\n',
        "packages/connectors/sample/src/codes.js":
          'import { v } from "@grasp-os/sdk/connector";\nexport const codes = { v };\n',
      })
    ).toStrictEqual([
      {
        rule: "connect-connector-module",
        chain: [
          "apps/connect/src/reader.js",
          "packages/connectors/sample/src/errors.js",
          "packages/connectors/sample/src/codes.js",
          "packages/sdk/src/connector.js",
        ],
      },
    ]);
  });

  it("refuses an import() it can't follow in a connector's module connect's Worker imports", () => {
    expect(
      violationsWith({
        "packages/connectors/sample/src/errors.js":
          "export const sampleErrors = { load: (name) => import(name) };\n",
      })
    ).toStrictEqual([
      {
        rule: "connect-connector-module",
        chain: [
          "apps/connect/src/reader.js",
          "packages/connectors/sample/src/errors.js",
          "import() of a computed value in packages/connectors/sample/src/errors.js",
        ],
      },
    ]);
  });

  it("lets a type-only import of the SDK through in a connector's module connect's Worker imports", () => {
    expect(
      violationsWith({
        "packages/connectors/sample/src/errors.ts":
          'import type { VendorErrors } from "@grasp-os/sdk/connector";\nexport const sampleErrors: VendorErrors = {};\n',
        "packages/connectors/sample/src/errors.js":
          'export * from "./errors.ts";\n',
      })
    ).toStrictEqual([]);
  });

  it.each([
    ["common", "common/table.js", "../app/host.js", "app/host.js"],
    [
      "workflow",
      "workflow/tool.js",
      "../connector/define.js",
      "connector/define.js",
    ],
    [
      "connector",
      "connector/step.js",
      "../workflow/workflow.js",
      "workflow/workflow.js",
    ],
    [
      "app",
      "app/step.js",
      "@grasp-os/runtime/workflow",
      "workflow/workflow.js",
    ],
  ])(
    "refuses %s code's value import of another kind's",
    (_folder, file, specifier, reached) => {
      expect(
        violationsWith({
          [`packages/runtime/src/${file}`]: `export { v } from "${specifier}";\n`,
        })
      ).toStrictEqual([
        {
          rule: "runtime-folders",
          chain: [
            `packages/runtime/src/${file}`,
            `packages/runtime/src/${reached}`,
          ],
        },
      ]);
    }
  );
});
