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

// The generator's script, run as a person runs it, on a spec already
// downloaded: its address is a name that never resolves, so a run that
// asked for it would fail.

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

  it("makes nothing of a method no connector calls, or of pages of lists it isn't told of", async () => {
    const { folder, file } = folderOf();
    const given = [folder, "https://docs.hire.invalid/s", "--file", file];
    const ends = [
      await run([...given, "--methods", "GET,DELETE"]),
      await run([...given, "--page", "sheet"]),
    ];
    expect(ends.map(({ code }) => code)).toStrictEqual([1, 1]);
    expect(ends[0]?.stderr).toContain("No connector calls DELETE.");
    expect(ends[1]?.stderr).toContain(
      "--page counts the pages of the lists --list names."
    );
    expect(readdirSync(folder)).toStrictEqual(["downloaded.yml"]);
  });
});
