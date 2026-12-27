// Compiles the C beside it to WebAssembly and writes it as text into ../core.js. usage: node film/core/build.mjs
// Needs clang with wasm-ld (Ubuntu: apt install clang lld). Nobody else does: what comes out is kept in core.js.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const how = [
  "--target=wasm32", "-Os", "-msimd128", "-nostdlib", "-Wall", "-Wextra", "-Werror",
  // The same sums as JavaScript, in the same order: nothing may be drawn together. A root sets no flags, and a loop that copies stays a loop.
  "-ffp-contract=off", "-fno-math-errno",
  // A place is three numbers, and goes from one function to another as that.
  "-mbulk-memory", "-mmultivalue", "-Xclang", "-target-abi", "-Xclang", "experimental-mv",
  "-Wl,--no-entry", "-Wl,--strip-all", "-Wl,-z,stack-size=16384",
];
const room = mkdtempSync(join(tmpdir(), "core-"));
const lines = [];
for (const file of readdirSync(here).filter((f) => f.endsWith(".c")).sort()) {
  const name = file.slice(0, -2);
  const out = join(room, `${name}.wasm`);
  execFileSync(process.env.CLANG ?? "clang", [...how, "-o", out, join(here, file)], { stdio: "inherit" });
  const bytes = readFileSync(out);
  // As hex: longer than base64, and yet shorter once it is zipped, because zip still sees the bytes. New browsers read it by themselves.
  lines.push(`  ${name}: "${bytes.toString("hex")}",`);
  console.log(file, bytes.length, "bytes");
}
rmSync(room, { recursive: true });
const core = join(here, "../core.js");
const text = readFileSync(core, "utf8");
const [from, to] = ["const TEXT = {\n", "\n};"];
const a = text.indexOf(from) + from.length;
writeFileSync(core, text.slice(0, a) + lines.join("\n") + text.slice(text.indexOf(to, a - 1)));
