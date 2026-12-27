import { entryLoads } from "@grasp-os/shared/packages";
import { describe, expect, test } from "vite-plus/test";

import { packageImportsOf } from "../src/app/host/package-imports.ts";

// What an App's code takes of its approved packages, read from its syntax
// alone before they are built: a parser's reading, so unit tests. That
// each package is then built down to it, and that the compiler refuses
// what its built module doesn't export, is core's (app-packages.test.ts).

/** The approved direct dependencies, each of whose entries the App may import. */
const packages = ["@acme/ui", "date-fns", "lodash", "preact", "zod"];

describe("what an App's code takes of its packages", () => {
  test("is each name it imports or re-exports by name, its default, and the whole entry for what names none", () => {
    const taken = packageImportsOf(
      [
        [
          "src/lib/dates.ts",
          `import { addDays, format as shown } from "date-fns";
import format from "date-fns/format";
export { isWeekend, "parseISO" as parse } from "date-fns";
`,
        ],
        [
          "src/lib/collections.ts",
          `import _, * as all from "lodash";
export const load = async () => await import("zod");
`,
        ],
        ["src/lib/everything.ts", 'export * from "date-fns/format";\n'],
      ],
      packages
    );

    expect(taken).toStrictEqual({
      "date-fns": ["addDays", "format", "isWeekend", "parseISO"],
      "date-fns/format": ["*", "default"],
      lodash: ["*", "default"],
      zod: ["*"],
    });
  });

  test("takes nothing of what only types name, and keeps that an entry is imported for what it does as it loads beside the names taken of it", () => {
    const taken = packageImportsOf(
      [
        [
          "src/routes/index.tsx",
          `import type { Locale } from "date-fns";
import { type Duration, format } from "date-fns";
import { type ZodType } from "zod";
export type { Interval } from "date-fns";
import "lodash";
import { Missing } from "lodash";

type Lacking = typeof Missing;
type Loaded = typeof import("date-fns/format");

export const Page = (): JSX.Element => <p>{format(new Date(), "PP")}</p>;
`,
        ],
      ],
      packages
    );

    expect(taken).toStrictEqual({
      "date-fns": ["format"],
      lodash: ["Missing", entryLoads],
    });
  });

  test("reads a specifier spelt with escapes, the JSX runtime a @jsxImportSource pragma names, and an export {} from as loading its module", () => {
    const taken = packageImportsOf(
      [
        [
          "src/lib/escaped.ts",
          'import { addDays } from "\\x64ate-fns";\nexport { } from "\\u{6c}odash";\n',
        ],
        [
          "src/routes/index.tsx",
          "/** @jsxImportSource preact */\nexport const Page = () => <p>hi</p>;\n",
        ],
      ],
      packages
    );

    expect(taken).toStrictEqual({
      "date-fns": ["addDays"],
      lodash: [entryLoads],
      "preact/jsx-runtime": ["*"],
    });
  });

  test("leaves out a file that names no package, and takes every entry a file quotes whole when it doesn't parse, or nests too deep for the parser's stack", () => {
    const taken = packageImportsOf(
      [
        ["src/lib/plain.ts", 'import { x } from "./x";\nexport const y = x;\n'],
        [
          "src/lib/broken.ts",
          'import { format } from "date-fns";\nexport const = ;\n',
        ],
        [
          "src/lib/deep.ts",
          `import { groupBy } from "lodash";\nexport const deep = ${"[".repeat(1000)}${"]".repeat(1000)};\n`,
        ],
      ],
      packages
    );

    expect(taken).toStrictEqual({ "date-fns": ["*"], lodash: ["*"] });
  });

  test("takes any entry of an approved package, a subpath at any depth or of a scoped one, and nothing of another package or of what is no entry", () => {
    const taken = packageImportsOf(
      [
        [
          "src/lib/subpaths.ts",
          `import { nl } from "date-fns/locale/nl";
import { Button } from "@acme/ui/button";
import { zonedTime } from "date-fns-tz";
import { up } from "date-fns/../up";
import { trail } from "lodash/";
import { near } from "./date-fns";
export const used = [nl, Button, zonedTime, up, trail, near];
`,
        ],
      ],
      packages
    );

    expect(taken).toStrictEqual({
      "@acme/ui/button": ["Button"],
      "date-fns/locale/nl": ["nl"],
    });
  });
});
