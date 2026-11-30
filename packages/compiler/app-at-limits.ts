/**
 * An App at its limits (`appLimits`: 200 files, 1,000,000 characters),
 * generated from a base App's files (the `hello` blueprint's): its own
 * files, then pages, the components they share and the modules of types
 * and helpers those share, each as an App written with the kit is, until
 * the files and characters left are spent. The same every time: no
 * randomness, no clock. What build-heap.ts builds and checks beside the
 * blueprints, to say what a build and a type check of the largest App
 * take.
 */
import { appLimits } from "@grasp-os/shared/app-limits";

import { isGeneratedPath, rootPage } from "./src/inputs.ts";

/** The name build-heap.ts builds and checks an App at its limits under. */
export const atLimits = "hello-at-its-limits";

/** How the files left are shared out: pages, components, then modules of types. */
const shares = { pages: 0.3, components: 0.5 } as const;

const pad = (at: number): string => String(at).padStart(3, "0");

/** A module of types and helpers the components share: its `index`-th section. */
const modelSection = (at: number, index: number): string => {
  const name = `Record${pad(at)}x${index}`;
  return `
/** One row of the list the section ${index} of model ${at} shows. */
export interface ${name} {
  readonly id: string;
  readonly title: string;
  readonly status: "open" | "pending" | "closed";
  readonly owner: { readonly name: string; readonly email: string };
  readonly amounts: readonly number[];
  readonly tags: ReadonlyMap<string, readonly string[]>;
}

/** What ${name} can be filtered by. */
export type ${name}Filter = Partial<
  Pick<${name}, "status" | "title"> & { readonly minimum: number }
>;

/** The rows of \`rows\` that \`filter\` lets through, by title. */
export const filter${name} = (
  rows: readonly ${name}[],
  filter: ${name}Filter
): ${name}[] =>
  rows
    .filter(
      (row) =>
        (filter.status === undefined || row.status === filter.status) &&
        (filter.title === undefined || row.title.includes(filter.title)) &&
        row.amounts.reduce((sum, amount) => sum + amount, 0) >=
          (filter.minimum ?? 0)
    )
    .toSorted((one, other) => one.title.localeCompare(other.title));

/** Each status's rows. */
export const group${name} = (
  rows: readonly ${name}[]
): Record<${name}["status"], ${name}[]> => {
  const grouped: Record<${name}["status"], ${name}[]> = {
    open: [],
    pending: [],
    closed: [],
  };
  for (const row of rows) {
    grouped[row.status].push(row);
  }
  return grouped;
};
`;
};

/** A component that shows a model's rows: its `index`-th section. */
const componentSection = (at: number, index: number, model: number): string => {
  const name = `Panel${pad(at)}x${index}`;
  const row = `Record${pad(model)}x0`;
  return `
interface ${name}Props {
  readonly title: string;
  readonly rows: readonly ${row}[];
  readonly onPick?: (row: ${row}) => void;
}

export const ${name} = ({ title, rows, onPick }: ${name}Props) => {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<${row}["status"] | undefined>();
  const shown = filter${row}(rows, { title: query, status });
  const grouped = group${row}(shown);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {shown.length} of {rows.length} shown
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="${name}-query">Search</FieldLabel>
          <Input
            id="${name}-query"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            value={query}
          />
        </Field>
        <div className="flex gap-2">
          {(["open", "pending", "closed"] as const).map((each) => (
            <Button
              key={each}
              onClick={() => {
                setStatus(status === each ? undefined : each);
              }}
              variant={status === each ? "default" : "outline"}
            >
              {each} ({grouped[each].length})
            </Button>
          ))}
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Owner</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((each) => (
              <TableRow
                key={each.id}
                onClick={() => {
                  onPick?.(each);
                }}
              >
                <TableCell>{each.title}</TableCell>
                <TableCell>{each.owner.name}</TableCell>
                <TableCell>
                  <Badge variant={each.status === "open" ? "default" : "secondary"}>
                    {each.status}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      </CardContent>
    </Card>
  );
};
`;
};

const componentImports = (
  model: number
): string => `import { Badge } from "@grasp-os/app-kit/components/badge";
import { Button } from "@grasp-os/app-kit/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/app-kit/components/card";
import { Field, FieldLabel } from "@grasp-os/app-kit/components/field";
import { Input } from "@grasp-os/app-kit/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/app-kit/components/table";
import { useState } from "react";

import { filterRecord${pad(model)}x0, groupRecord${pad(model)}x0 } from "../lib/model-${pad(model)}";
import type { Record${pad(model)}x0 } from "../lib/model-${pad(model)}";
`;

/** A page that shows two of the components, with the App's greetings: its `index`-th section. */
const pageSection = (
  at: number,
  index: number,
  [first, second]: readonly [number, number],
  model: number
): string => `
const rows${index}: Record${pad(model)}x0[] = [
  {
    id: "${at}-${index}",
    title: "Row ${index} of page ${at}",
    status: "open",
    owner: { name: "Ada", email: "ada@example.com" },
    amounts: [${index}, ${at}],
    tags: new Map([["kind", ["${index}"]]]),
  },
];

const Section${index} = () => {
  const [picked, setPicked] = useState<Record${pad(model)}x0 | null>(null);
  return (
    <section className="flex flex-col gap-4">
      <Panel${pad(first)}x0
        onPick={(row) => {
          setPicked(row);
        }}
        rows={rows${index}}
        title="First of section ${index}"
      />
      <Panel${pad(second)}x0 rows={rows${index}} title="Second of section ${index}" />
      <output>{picked?.title ?? "Nothing picked"}</output>
    </section>
  );
};
`;

/**
 * A file of `head`, then sections, then `tail`: as many sections as reach
 * `size`, or, with `within`, as many as stay within it (at least one).
 */
const sized = (
  head: string,
  section: (index: number) => string,
  tail: (count: number) => string,
  size: number,
  within: boolean
): string => {
  const sections: string[] = [];
  let { length } = head;
  for (;;) {
    const next = section(sections.length);
    const after = length + next.length + tail(sections.length + 1).length;
    if (
      sections.length > 0 &&
      (within ? after > size : length + tail(sections.length).length >= size)
    ) {
      break;
    }
    sections.push(next);
    length += next.length;
  }
  return `${head}${sections.join("")}${tail(sections.length)}`;
};

/**
 * `base`'s files with pages, components and modules added up to the App's
 * limits: as many files as it takes, and as many characters, each file
 * within its own limit.
 */
export const appAtLimits = (
  base: Readonly<Record<string, string>>
): Record<string, string> => {
  // Its own root page: a build gives an App without one a root of its
  // own, which counts as one of the App's files.
  const files: Record<string, string> = {
    [rootPage]: `import { createRootRoute } from "@tanstack/react-router";\n\nexport const Route = createRootRoute();\n`,
    ...base,
  };
  const own = Object.entries(files).filter(([path]) => !isGeneratedPath(path));
  const used = own.reduce((sum, [, source]) => sum + source.length, 0);
  const left = appLimits.files - own.length;
  const pages = Math.floor(left * shares.pages);
  const components = Math.floor(left * shares.components);
  const models = left - pages - components;
  let budget = appLimits.totalLength - used;
  let made = 0;
  /** The next file: its share of the characters left, the last within them. */
  const add = (
    path: string,
    head: string,
    section: (index: number) => string,
    tail: (count: number) => string = () => ""
  ): void => {
    const last = made === left - 1;
    const text = sized(head, section, tail, budget / (left - made), last);
    files[path] = text;
    budget -= text.length;
    made += 1;
  };
  for (let at = 0; at < models; at += 1) {
    add(
      `src/lib/model-${pad(at)}.ts`,
      `// Model ${at}: rows, filters and groups.\n`,
      (index) => modelSection(at, index)
    );
  }
  for (let at = 0; at < components; at += 1) {
    const model = at % models;
    add(
      `src/components/panel-${pad(at)}.tsx`,
      componentImports(model),
      (index) => componentSection(at, index, model)
    );
  }
  for (let at = 0; at < pages; at += 1) {
    const shown = [(2 * at) % components, (2 * at + 1) % components] as const;
    const model = shown[0] % models;
    add(
      `src/routes/page-${pad(at)}.tsx`,
      `import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { Panel${pad(shown[0])}x0 } from "../components/panel-${pad(shown[0])}";
import { Panel${pad(shown[1])}x0 } from "../components/panel-${pad(shown[1])}";
import type { Record${pad(model)}x0 } from "../lib/model-${pad(model)}";
`,
      (index) => pageSection(at, index, shown, model),
      (count) => `
const Page = () => (
  <main className="flex flex-col gap-6 p-6">
    <h1 className="text-2xl font-semibold tracking-tight">Page ${at}</h1>
${Array.from({ length: count }, (_, index) => `    <Section${index} />`).join("\n")}
  </main>
);

export const Route = createFileRoute("/page-${pad(at)}")({ component: Page });
`
    );
  }
  return files;
};
