import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

// Every component and block of Damsko installed in packages/ui can be
// imported from this app: a part that is a folder needs a line of its own in
// the package's `exports`, which adding one by hand can miss.

const source = path.join(import.meta.dirname, "../../../packages/ui/src");
const { resolve } = createRequire(import.meta.url);

/** The address each installed part is imported by. */
const parts = [
  ...readdirSync(path.join(source, "components"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.name.endsWith(".tsx"))
    .map(({ name }) => `components/${path.basename(name, ".tsx")}`),
  ...readdirSync(path.join(source, "blocks")).map(
    (block) => `blocks/${block}/${block}`
  ),
];

describe("Damsko's parts, as this app imports them", () => {
  it("are all reached through the package's exports", () => {
    const unreached = parts.filter((part) => {
      try {
        return !existsSync(resolve(`@grasp-os/ui/${part}`));
      } catch {
        return true;
      }
    });
    expect(unreached).toStrictEqual([]);
  });
});
