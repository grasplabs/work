import { entryLoads } from "@grasp-os/shared/packages";
import { describe, expect, test } from "vite-plus/test";

import { packageImportsOf } from "../src/app/package-imports.ts";

// What an App's code takes of its approved packages, read from its syntax
// alone before they are built: a parser's reading, so unit tests. That
// each package is then built down to it, and that the compiler refuses
// what its built module doesn't export, is core's (app-packages-tests.ts).

const entries = [
  "date-fns",
  "date-fns/format",
  "lodash",
  "preact/jsx-runtime",
  "zod",
];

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
      entries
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
      entries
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
      entries
    );

    expect(taken).toStrictEqual({
      "date-fns": ["addDays"],
      lodash: [entryLoads],
      "preact/jsx-runtime": ["*"],
    });
  });

  test("leaves out a file that names no entry, and takes every entry a file names whole when it doesn't parse, or nests too deep for the parser's stack", () => {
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
      entries
    );

    expect(taken).toStrictEqual({ "date-fns": ["*"], lodash: ["*"] });
  });
});
