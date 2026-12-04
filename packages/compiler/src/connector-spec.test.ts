import { readFileSync } from "node:fs";
import path from "node:path";

import type { ChunkRead } from "@grasp-os/shared/chunks";
import { describe, expect, it } from "vite-plus/test";

import pipedrive from "../../../apps/connect/test/fixtures/pipedrive/connector.ts";
import { specPart } from "./connector-check.ts";
import { connectorMirrorOf, connectorToolsOf } from "./connector-spec.ts";
import { specMaxBytes } from "./openapi.ts";

// A connector's tools generated from a spec, and held to the mirror rule
// against it, as the spec reader runs them: Pipedrive's fixture, its
// spec beside it, and what a connector's isolate could answer instead of
// its own shapes. The spec's own hostile forms are openapi.test.ts's; the
// sandbox around both is core's connector-check.test.ts.

const folder = path.join(
  import.meta.dirname,
  "../../../apps/connect/test/fixtures/pipedrive"
);
const specBytes = new Uint8Array(
  readFileSync(path.join(folder, "openapi.yaml"))
);

/** `bytes`, read as core's `inOrderReader` hands them over. */
const reading = (bytes: Uint8Array): ChunkRead => {
  let next = 0;
  return async (name, offset) => {
    if (name !== specPart || offset !== next) {
      throw new RangeError("Read once, in order.");
    }
    const chunk = bytes.slice(next, next + 1024 * 1024);
    next += chunk.byteLength;
    return await Promise.resolve(chunk);
  };
};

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
  const shapes = structuredClone({
    base,
    openapi,
    tools: Object.fromEntries(
      Object.entries(tools).map(([name, { routes, args, returns }]) => [
        name,
        { routes, args, returns },
      ])
    ) satisfies AnsweredTools,
  });
  change?.(shapes.tools);
  return { declared: shapes, manifest: structuredClone(pipedrive.manifest) };
};

/** The mirror check of `declared` and `manifest` against `spec` (null: none given), by rule and message. */
const mirrored = async (
  { declared, manifest }: { declared: unknown; manifest: unknown },
  spec: Uint8Array | null = specBytes
): Promise<string[]> => {
  const found = await connectorMirrorOf(
    declared,
    manifest,
    spec?.byteLength ?? null,
    reading(spec ?? new Uint8Array())
  );
  return found.map(({ rule, message }) => `${rule}: ${message}`);
};

/** A read that fails the test if it is made. */
const unread: ChunkRead = () => {
  throw new Error("The spec was read.");
};

describe("a connector's spec in the spec reader", () => {
  it("generates Pipedrive's tools exactly as the repo's script did", async () => {
    const answer = await connectorToolsOf(
      specBytes.byteLength,
      reading(specBytes),
      pipedrive.declaration.openapi?.url ?? "",
      { scheme: "api_key", reach: "company" }
    );

    expect(answer.ok && answer.source).toBe(
      readFileSync(path.join(folder, "tools.gen.ts"), "utf-8")
    );
  });

  it("refuses a spec over the cap before reading a byte of it, and one that isn't UTF-8", async () => {
    const over = await connectorToolsOf(
      specMaxBytes + 1,
      unread,
      "https://a.test/s.yaml",
      {}
    );
    const latin1 = new Uint8Array([0x6f, 0x70, 0x65, 0x6e, 0xe9, 0x0a]);
    const notText = await connectorToolsOf(
      latin1.byteLength,
      reading(latin1),
      "https://a.test/s.yaml",
      {}
    );

    expect({ over, notText }).toStrictEqual({
      over: {
        ok: false,
        diagnostics: [
          {
            rule: "openapi",
            severity: "error",
            message:
              "The spec is larger than 16 MiB. Use a smaller spec, or one with only the operations the connector needs.",
          },
        ],
      },
      notText: {
        ok: false,
        diagnostics: [
          {
            rule: "openapi",
            severity: "error",
            message: "The spec isn't UTF-8 text.",
          },
        ],
      },
    });
  });

  // Five reads of Pipedrive's spec, about a second each.
  it("holds Pipedrive's tools to its spec, and finds a renamed argument, a tool hidden from the check and the wrong spec", async () => {
    const renamed = answered((tools) => {
      const get = tools["deals.get"];
      if (get !== undefined) {
        get.args = { deal: get.args.id };
      }
    });
    const hidden = answered((tools) => {
      Reflect.deleteProperty(tools, "deals.get");
    });
    const renamedFound = await mirrored(renamed);
    const [otherSpec] = await mirrored(
      answered(),
      new TextEncoder().encode(`${new TextDecoder().decode(specBytes)}\n`)
    );

    expect({
      pipedrive: await mirrored(answered()),
      renamed: renamedFound.map((line) =>
        line.startsWith("mirror: deals.get: ")
      ),
      hidden: await mirrored(hidden),
      otherSpec: otherSpec?.split(":").slice(0, 2).join(":"),
      noSpec: await mirrored(answered(), null),
    }).toStrictEqual({
      pipedrive: [],
      renamed: [true],
      hidden: [
        "mirror: deals.get: Its manifest has it, but it declares no such tool.",
      ],
      otherSpec:
        "mirror: The spec given isn't the one its tools were generated from",
      noSpec: [
        `mirror: It declares the spec its tools were generated from (${pipedrive.declaration.openapi?.url}): give that spec to hold its tools to it.`,
      ],
    });
  }, 30_000);

  it("refuses shapes that aren't a declaration's, as a connector's code may answer anything", async () => {
    const { manifest } = answered();
    const answers = [
      {
        tools: {
          "deals.get": {
            routes: ["GET /deals/{id}"],
            args: { id: { kind: "function" } },
            returns: {},
          },
        },
      },
      { tools: {}, extra: true },
      "shapes",
    ];
    const found = await Promise.all(
      answers.map(async (declared) => await mirrored({ declared, manifest }))
    );

    expect(found).toStrictEqual(
      answers.map(() => [
        "mirror: What the connector declares can't be read as a connector's declaration and manifest.",
      ])
    );
  });
});
