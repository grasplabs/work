import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { optionsOf } from "./connector-openapi.ts";

// The generator's script, run as a person runs it, on a spec already
// downloaded: its address is a name that never resolves, so a run that
// asked for it would fail. Refusals for the arguments alone are asked of the
// function that reads them: a process for each is slow enough on a busy
// machine to time the test out.

const script = path.join(import.meta.dirname, "connector-openapi.ts");

const run = async (args: readonly string[]) => {
  const child = spawn(process.execPath, [script, ...args]);
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  return { code: child.exitCode, stdout, stderr };
};

/** Comments and spacing a parser would lose: kept as it came. */
const spec = `# As its vendor wrote it
openapi: 3.0.3
info: { title: Hire,   version: "1" }
servers: [{ url: "https://api.hire.test/v1" }]
paths:
  /depots:
    get:
      responses: { "200": { description: ok, content: { application/json: {} } } }
    post:
      responses: { "204": { description: done } }
`;

const folderOf = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "connector-openapi-"));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const file = path.join(folder, "downloaded.yml");
  writeFileSync(file, spec);
  return { folder, file };
};

describe("the connector generator's script", () => {
  it("reads a spec already downloaded, keeps it as it came, and records its address without what may hold a key", async () => {
    const { folder, file } = folderOf();
    const address = new URL(
      "https://docs.hire.invalid/spec.yml?token=s3cret#depots"
    );
    address.username = "s3cret";
    address.password = "s3cret";
    const { stdout } = await run([
      folder,
      address.href,
      "--file",
      file,
      "--methods",
      "GET",
      "--list",
      "entries",
    ]);
    const source = readFileSync(path.join(folder, "tools.gen.ts"), "utf-8");
    const hash = createHash("sha256").update(spec).digest("hex");
    expect(readFileSync(path.join(folder, "openapi.yaml"), "utf-8")).toBe(spec);
    expect(source).toContain(
      `export const openapi = { url: "https://docs.hire.invalid/spec.yml", sha256: "${hash}", list: {"items":"entries"} } as const;`
    );
    expect(`${source}${stdout}`).not.toContain("s3cret");
    expect(stdout.split("\n")).toStrictEqual([
      `1 tools from https://docs.hire.invalid/spec.yml (sha256 ${hash}).`,
      "Skipped POST /depots: Only GET operations were asked for.",
      "",
    ]);
  });

  it("records lists read by an offset and a limit, as it is told to read them", async () => {
    const { folder, file } = folderOf();
    const { code } = await run([
      folder,
      "https://docs.hire.invalid/spec.yml",
      "--file",
      file,
      "--list",
      "entries",
      "--offset",
      "skip",
      "--limit",
      "size",
      "--most",
      "100",
      "--every-list",
    ]);
    const source = readFileSync(path.join(folder, "tools.gen.ts"), "utf-8");
    expect(code).toBe(0);
    expect(source).toContain(
      'list: {"items":"entries","offset":"skip","limit":"size","most":100,"everyList":true} } as const;'
    );
    expect(source).toContain(
      "next: offsetAfter(args.skip ?? 0, args.size ?? 100, listed.length)"
    );
  });

  it("makes again, byte for byte, the connectors it made of specs whose lists it is told how to read", async () => {
    const fixtures = path.join(
      import.meta.dirname,
      "../../apps/connect/test/fixtures"
    );
    // As each connector's own file says it was made.
    const made: [string, string[]][] = [
      [
        "sample-hire",
        [
          "--scheme",
          "hireKey",
          "--server",
          "https://{company}.sample-hire.test/v2",
          "--list",
          "entries",
          "--page",
          "sheet",
        ],
      ],
      [
        "sample-tally",
        [
          "--list",
          "objects",
          "--offset",
          "offset",
          "--limit",
          "limit",
          "--most",
          "3",
          "--every-list",
        ],
      ],
    ];
    const again = await Promise.all(
      made.map(async ([name, flags]) => {
        const { folder } = folderOf();
        const { code } = await run([
          folder,
          `https://docs.${name}.test/openapi.yaml`,
          "--file",
          path.join(fixtures, name, "openapi.yaml"),
          "--reach",
          "company",
          "--methods",
          "GET",
          ...flags,
        ]);
        return [
          code,
          readFileSync(path.join(folder, "tools.gen.ts"), "utf-8") ===
            readFileSync(path.join(fixtures, name, "tools.gen.ts"), "utf-8"),
        ];
      })
    );
    expect(again).toStrictEqual(made.map(() => [0, true]));
  });

  it("makes nothing of a method no connector calls", async () => {
    const { folder, file } = folderOf();
    const { code, stderr } = await run([
      folder,
      "https://docs.hire.invalid/s",
      "--file",
      file,
      "--methods",
      "GET,DELETE",
    ]);
    expect(code).toBe(1);
    expect(stderr).toContain("No connector calls DELETE.");
    expect(readdirSync(folder)).toStrictEqual(["downloaded.yml"]);
  });

  it("takes no pages of lists it isn't told of", () => {
    const given = ["folder", "https://docs.hire.invalid/s"];
    const unlisted = "--page and --offset page the lists --list names.";
    for (const flags of [
      ["--page", "sheet"],
      ["--offset", "skip", "--limit", "size", "--most", "100"],
      ["--every-list"],
    ]) {
      expect(() => optionsOf([...given, ...flags])).toThrow(unlisted);
    }
  });

  it("takes no lists told of in two ways, or half told of", () => {
    const listed = [
      "folder",
      "https://docs.hire.invalid/s",
      "--list",
      "entries",
    ];
    const byOffset = ["--offset", "skip", "--limit", "size"];
    for (const flags of [
      ["--page", "sheet", ...byOffset, "--most", "100"],
      byOffset,
      [...byOffset, "--most", "100000"],
      ["--offset", "at", "--limit", "at", "--most", "9"],
      ["--every-list"],
      ["--limit", "size", "--most", "9", "--every-list"],
      [...byOffset, "--most", "2.5"],
      [...byOffset, "--most", "ten"],
    ]) {
      expect(() => optionsOf([...listed, ...flags])).toThrow(z.ZodError);
    }
  });
});
