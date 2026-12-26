import {
  appModuleName,
  kitFileCode,
  kitFiles,
  kitModuleName,
  pageIcons,
} from "@grasp-os/compiler";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { parse } from "es-module-lexer/js";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildKeepMs,
  buildPages,
  requestKeyPart,
  sweepBuilds,
} from "../src/apps/versions/builds.ts";
import {
  packageFileKey,
  packageFilesKeepMs,
  packageFilesPrefix,
} from "../src/packages/files.ts";
import { evaluate, reexported } from "./page-frames.ts";

/** A sample App: two pages on the kit, sharing one of its own components. */
const sampleApp: Record<string, string> = {
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router"; import { Button } from "@grasp-os/app-kit/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@grasp-os/app-kit/components/card";
import { useState } from "react";

import { Greeting } from "../components/greeting";

function Desk() {
  const [count, setCount] = useState(0);
  return (
    <Card>
      <CardHeader>
        <CardTitle><Greeting name="desk" /></CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-2">
          <Button onClick={() => setCount(count + 1)}>Clicked {count}</Button>
        </div>
      </CardContent>
    </Card>
  );
}
export const Route = createFileRoute("/")({ component: Desk });
`,
  "src/routes/inbox.tsx": `import { createFileRoute } from "@tanstack/react-router"; import { Badge } from "@grasp-os/app-kit/components/badge";
import { Input } from "@grasp-os/app-kit/components/input";
import { type LucideProps, InboxIcon, LucideIcon } from "lucide-react";

import { Greeting } from "../components/greeting";
import { Mail } from "../components/icons";

const iconProps: LucideProps = { "aria-hidden": true };
// LucideIcon is a type imported as a value: compiling drops it, as TypeScript's emit does.
const Badged: LucideIcon = InboxIcon;

function Inbox() {
  return (
    <main className="flex flex-col gap-4 p-6">
      <Greeting name="inbox" />
      <Badge variant="secondary"><Badged {...iconProps} /> 3 new</Badge>
      <Mail {...iconProps} />
      <Input placeholder="Search" />
    </main>
  );
}
export const Route = createFileRoute("/inbox")({ component: Inbox });
`,
  "src/components/icons.ts": `export { MailIcon as Mail } from "lucide-react";
`,
  "src/components/greeting.tsx": `export function Greeting({ name }: { name: string }) {
  return <h1 className="text-lg font-semibold">Hello from {name}</h1>;
}
`,
};

/** The code of the kit's file a module of the kit's is in, by the module's flat name. */
const kitCodeOf = async (name: string): Promise<string> => {
  const { files } = await kitFiles(env.ASSETS);
  const code = await kitFileCode(env.ASSETS, files[name] ?? "");
  return code === undefined ? "" : new TextDecoder().decode(code);
};

/**
 * These of the kit's modules, by flat name, as an isolate loads them
 * under those names, and those the kit's files import: each file once,
 * under its hash, and each name a module that re-exports it, as a page's
 * import map points each name at its file.
 */
const kitModulesNamed = async (
  names: string[]
): Promise<Record<string, string>> => {
  const { files } = await kitFiles(env.ASSETS);
  const modules: Record<string, string> = {};
  const queue = [...names];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const file = files[name] ?? "";
    const own = `kit-file~${file}.js`;
    if (!Object.hasOwn(modules, name)) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another
      const code = modules[own] ?? (await kitCodeOf(name));
      const [imports] = parse(code);
      modules[own] = code;
      modules[name] = reexported(own, code);
      queue.push(
        ...imports.flatMap(({ specifier }) =>
          typeof specifier === "string" ? [specifier] : []
        )
      );
    }
  }
  return modules;
};

/**
 * `names` of a build's App modules, each at its address, as a frame loads
 * them: they import each other there (@grasp-os/compiler's
 * module-addresses.ts), the kit's by flat name.
 */
const atAddresses = (
  built: { modules: Record<string, string>; addresses: Record<string, string> },
  names: string[] = Object.keys(built.modules)
): Record<string, string> =>
  Object.fromEntries(
    names.map((name) => [
      `${built.addresses[name] ?? ""}.js`,
      built.modules[name] ?? "",
    ])
  );

/** Where a build loads its App module `name`: at its address. */
const addressOf = (
  built: { addresses: Record<string, string> },
  name: string
): string => `${built.addresses[name] ?? ""}.js`;

/** The kit's modules a build's pages load, all of them. */
const kitModulesOf = (built: { closure: { kitModules: string[] } }): string[] =>
  built.closure.kitModules;

/** A page that says `text`. */
const page = (text: string): Record<string, string> => ({
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router"; function Desk() {
  return <p>${text}</p>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
});

/** A Worker Loader that fails the test if anything is built. */
const noBuilds: WorkerLoader = {
  get: () => {
    throw new Error("Built again");
  },
  load: () => {
    throw new Error("Built again");
  },
};

/** Runs the clock's builds sweep at `at` until it has read every kind. */
const sweptAt = async (at: number): Promise<void> => {
  for (let run = 0; run < 24; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another, as the clock runs
    await sweepBuilds(env, new Date(at));
  }
};

// Every build starts an isolate with the compiler in it.
describe("a type check's key", () => {
  it("names each file by its bytes' digest, and refuses a file that isn't bytes", async () => {
    const options = { strict: true };
    const keyed = await requestKeyPart({
      files: { "src/a.ts": new TextEncoder().encode("export const a = 1;\n") },
      options,
    });
    expect(keyed).toStrictEqual({
      options,
      files: [
        [
          "src/a.ts",
          // SHA-256 of the file's UTF-8: `printf 'export const a = 1;\n' | shasum -a 256`.
          "037ecd1db38c230c248787e60fd7bfc0cb0101b187b59535b6e7483be762d350",
        ],
      ],
    });
    // A file sent as text, as the compiler once sent it, would hash as an
    // empty file's bytes: refused instead.
    await expect(
      requestKeyPart({
        files: { "src/a.ts": "export const a = 1;\n" },
        options,
      })
    ).rejects.toThrow("The type check's src/a.ts isn't bytes.");
  });
});

describe("page builds", { timeout: 60_000 }, () => {
  it("builds every page into modules that run on the kit's", async () => {
    const built = await buildPages(env, sampleApp, "app-test");
    if (!built.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    expect(built.diagnostics).toStrictEqual([]);

    // Evaluating the route tree at its address, with only the kit modules
    // the build names, links every import, the icons' too, without
    // `require`: every route, its component the page's.
    const tree = addressOf(built, built.entry);
    await expect(
      evaluate(
        {
          ...(await kitModulesNamed(kitModulesOf(built))),
          ...atAddresses(built),
        },
        [tree]
      )
    ).resolves.toMatchObject({ [tree]: { routeTree: "object" } });
    // The App's own classes, the kit's classes (quotes and all, from the
    // button's icon sizing) and the kit's theme.
    expect(built.css).toContain(".grid-cols-3");
    expect(built.css).toContain("svg:not([class*='size-'])");
    expect(built.css).toContain("--primary:");
  });

  it("names only the kit modules the App needs, and holds the icons its pages draw in one module of its own", async () => {
    const built = await buildPages(
      env,
      {
        ...sampleApp,
        // No route reaches it: its icon stays out.
        "src/components/unused.tsx":
          'import { HouseIcon } from "lucide-react";\nexport const Unused = () => <HouseIcon />;\n',
      },
      "app-test"
    );
    if (!built.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    const icons = built.modules[appModuleName(pageIcons.path)] ?? "";

    expect({
      dialog: kitModulesOf(built).includes(
        kitModuleName("@grasp-os/app-kit/components/dialog")
      ),
      icons: [...icons.matchAll(/"name":"(?<icon>[a-z-]+)"/gu)].map(
        (match) => match.groups?.icon
      ),
      exported: [...icons.matchAll(/i\d+ as (?<name>\w+)/gu)].map(
        (match) => match.groups?.name
      ),
    }).toStrictEqual({
      dialog: false,
      icons: ["inbox", "mail"],
      exported: ["InboxIcon", "MailIcon"],
    });
  });

  it("loads what the App's routes reach from their route tree, and nothing else of the App", async () => {
    const built = await buildPages(
      env,
      {
        ...sampleApp,
        "src/components/unused.tsx": "export const Unused = () => null;\n",
      },
      "app-test"
    );
    if (!built.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    expect({
      entry: built.entry,
      modules: built.closure.modules,
    }).toStrictEqual({
      entry: "app~src~routeTree.gen.js",
      modules: [
        appModuleName(pageIcons.path),
        "app~src~components~greeting.js",
        "app~src~components~icons.js",
        "app~src~routeTree.gen.js",
        "app~src~routes~__root.js",
        "app~src~routes~inbox.js",
        "app~src~routes~index.js",
      ],
    });
  });

  it("keeps every component of the kit available, and loads none a page doesn't import", async () => {
    const { files } = await kitFiles(env.ASSETS);
    const components = Object.keys(files).filter((name) =>
      name.startsWith("@grasp-os~app-kit~components~")
    );
    const specifiers = components.map((name) =>
      name.slice(0, -".js".length).replaceAll("~", "/")
    );
    const built = await buildPages(
      env,
      {
        ...page("small"),
        "src/routes/all.tsx": `import { createFileRoute } from "@tanstack/react-router"; ${specifiers.map((specifier, index) => `import * as c${index} from "${specifier}";`).join("\n")}

function All() {
  return <p>{[${specifiers.map((_, index) => `c${index}`).join(", ")}].length}</p>;
}
export const Route = createFileRoute("/all")({ component: All });
`,
      },
      "app-test"
    );
    const small = await buildPages(env, page("small"), "app-test");
    if (!built.ok || !small.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    const route = addressOf(built, "app~src~routes~all.js");

    expect(components.length).toBeGreaterThan(0);
    expect(kitModulesOf(built)).toStrictEqual(
      expect.arrayContaining(components)
    );
    await expect(
      evaluate(
        {
          ...(await kitModulesNamed(kitModulesOf(built))),
          ...atAddresses(built),
        },
        [route]
      )
    ).resolves.toMatchObject({ [route]: { Route: "object" } });
    // An App whose pages import none of them loads none of them.
    expect(
      kitModulesOf(small).filter((name) =>
        name.startsWith("@grasp-os~app-kit~")
      )
    ).toStrictEqual([]);
  });

  it("builds the registry's chart, aspect ratio and toggle group as their docs use them, in the theme's font", async () => {
    // recharts from the kit, a series' colour through the chart's config,
    // and the props upstream passes as inline styles: none refused.
    const built = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { AspectRatio } from "@grasp-os/app-kit/components/aspect-ratio";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@grasp-os/app-kit/components/chart";
import type { ChartConfig } from "@grasp-os/app-kit/components/chart";
import { ToggleGroup, ToggleGroupItem } from "@grasp-os/app-kit/components/toggle-group";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";

const data = [{ month: "May", desktop: 186 }, { month: "June", desktop: 305 }];
const chartConfig = { desktop: { label: "Desktop", color: "var(--chart-1)" } } satisfies ChartConfig;

function Charts() {
  return (
    <main className="flex flex-col gap-4 p-6">
      <ChartContainer config={chartConfig} className="min-h-50 w-full">
        <BarChart accessibilityLayer data={data}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="desktop" fill="var(--color-desktop)" radius={4} />
        </BarChart>
      </ChartContainer>
      <AspectRatio ratio={16 / 9}>
        <p>Wide</p>
      </AspectRatio>
      <ToggleGroup spacing={2}>
        <ToggleGroupItem value="a">A</ToggleGroupItem>
      </ToggleGroup>
    </main>
  );
}
export const Route = createFileRoute("/")({ component: Charts });
`,
      },
      "app-test"
    );
    if (!built.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }

    expect(built.diagnostics).toStrictEqual([]);
    expect(kitModulesOf(built)).toStrictEqual(
      expect.arrayContaining(["recharts.js"])
    );
    // Geist's Latin face, as a data: URL: the frame takes fonts no other way.
    expect(built.css).toContain("font-family: 'Geist Variable';");
    expect(built.css).toContain("url(data:font/woff2;base64,");
  });

  it("builds a code block whose highlighter loads its language's grammar from the kit", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { CodeBlock, CodeBlockContent, CodeBlockLine } from "@grasp-os/app-kit/components/code-block";
import { useHighlightedCode } from "@grasp-os/app-kit/hooks/use-highlighted-code";

const source = "const total = 1 + 2;";

function Code() {
  const lines = useHighlightedCode(source, "ts");
  return (
    <CodeBlock>
      <CodeBlockContent>
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}
export const Route = createFileRoute("/")({ component: Code });
`,
      },
      "app-test"
    );
    if (!built.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    // The grammar is a module of the kit's that the highlighter imports when
    // a block first shows the language: in the page's closure, so its frame
    // can load it.
    const modules = kitModulesOf(built);
    expect(built.diagnostics).toStrictEqual([]);
    expect(modules).toStrictEqual(
      expect.arrayContaining([
        "@grasp-os~app-kit~hooks~use-highlighted-code.js",
      ])
    );
    const code = await Promise.all(modules.map(kitCodeOf));
    expect(code.some((text) => text.includes("TypeScript"))).toBeTruthy();
  });

  it("builds a model's answer in Markdown with Streamdown's classes, which a page without it doesn't carry", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Bubble, BubbleContent } from "@grasp-os/app-kit/components/bubble";
import { Markdown } from "@grasp-os/app-kit/components/markdown";
import { Message, MessageContent } from "@grasp-os/app-kit/components/message";

const answer = "Two are **overdue**:\\n\\n| Supplier | Days |\\n| --- | --- |\\n| Noord | 3 |\\n\\n\`\`\`ts\\nconst late = 3;\\n\`\`\`\\n";

function Answer() {
  return (
    <Message>
      <MessageContent>
        <Bubble variant="ghost">
          <BubbleContent>
            <Markdown isAnimating={false}>{answer}</Markdown>
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
}
export const Route = createFileRoute("/")({ component: Answer });
`,
      },
      "app-test"
    );
    const without = await buildPages(env, sampleApp, "app-test");
    if (!built.ok || !without.ok) {
      throw new Error(JSON.stringify(built.diagnostics, null, 2));
    }
    // The table's frame, a class only Streamdown draws with.
    const tableFrame = ".divide-border";

    expect(built.diagnostics).toStrictEqual([]);
    expect(kitModulesOf(built)).toStrictEqual(
      expect.arrayContaining(["@grasp-os~app-kit~components~markdown.js"])
    );
    expect(built.css).toContain(tableFrame);
    expect(without.css).not.toContain(tableFrame);
  });

  it("has the classes of the App and of the kit modules it loads in its CSS, not the catalog's, nor an earlier build's", async () => {
    // The sidebar's width, a class only the sidebar has, and a margin only
    // the first page has: the second build's CSS holds neither, though the
    // compiler's one isolate made the first's just before it (Tailwind's
    // compiler answers every class it was ever given: worker.ts
    // `cssCache`). Each page is its own, so neither is the cache's.
    const sidebarClass = "w-\\(--sidebar-width\\)";
    const firstClass = ".mt-13";
    const withSidebar = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router"; import { Sidebar, SidebarProvider } from "@grasp-os/app-kit/components/sidebar";

function Desk() {
  return (
    <SidebarProvider>
      <Sidebar />
      <p className="mt-13">${crypto.randomUUID()}</p>
    </SidebarProvider>
  );
}
export const Route = createFileRoute("/")({ component: Desk });
`,
      },
      "app-test"
    );
    const without = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

function Desk() {
  return <p className="mt-7">${crypto.randomUUID()}</p>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
      },
      "app-test"
    );
    const holds = (css: string) => ({
      sidebar: css.includes(sidebarClass),
      first: css.includes(firstClass),
      own: css.includes(".mt-7"),
    });

    expect({
      withSidebar: withSidebar.ok && holds(withSidebar.css),
      without: without.ok && holds(without.css),
    }).toStrictEqual({
      withSidebar: { sidebar: true, first: true, own: false },
      without: { sidebar: false, first: false, own: true },
    });
  });

  it("has React DOM in the kit, for the page that renders pages", async () => {
    await expect(
      evaluate(await kitModulesNamed(["react-dom~client.js"]), [
        "react-dom~client.js",
      ])
    ).resolves.toMatchObject({
      "react-dom~client.js": { createRoot: "function" },
    });
  });

  it("runs pages through the React Compiler", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/counter.tsx": `import { createFileRoute } from "@tanstack/react-router"; import { useState } from "react";

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
export const Route = createFileRoute("/counter")({ component: Counter });
`,
      },
      "app-test"
    );

    expect(built.ok && built.modules["app~src~routes~counter.js"]).toContain(
      '"react~compiler-runtime.js"'
    );
  });

  it("refuses imports from outside the kit, saying where", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router"; import leftPad from "left-pad";
import { Dialog } from "@base-ui/react/dialog";
import { Nope } from "@grasp-os/app-kit/components/nope";
import { secret } from "../../outside";
import { InboxIcon, NotAnIcon } from "lucide-react";
import * as icons from "lucide-react";
export * from "lucide-react";

const remote = import("https://example.com/remote.js");

function Desk() {
  return <p>{leftPad(Dialog, Nope, secret, remote, InboxIcon, NotAnIcon, icons)}</p>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
      },
      "app-test"
    );

    expect(built.ok).toBeFalsy();
    expect(
      built.diagnostics.map(
        ({ file, line, rule, message }) => `${file}:${line} ${rule}: ${message}`
      )
    ).toStrictEqual([
      expect.stringContaining(
        'src/routes/index.tsx:1 imports: "left-pad" is outside the kit'
      ),
      expect.stringContaining(
        'src/routes/index.tsx:2 imports: "@base-ui/react/dialog" is outside the kit'
      ),
      expect.stringContaining(
        'src/routes/index.tsx:3 imports: "@grasp-os/app-kit/components/nope" is outside the kit'
      ),
      'src/routes/index.tsx:4 imports: "../../outside" is not a file in this App.',
      expect.stringContaining(
        "src/routes/index.tsx:6 imports: import or export icons from lucide-react by name"
      ),
      expect.stringContaining(
        "src/routes/index.tsx:7 imports: import or export icons from lucide-react by name"
      ),
      expect.stringContaining(
        'src/routes/index.tsx:9 imports: "https://example.com/remote.js" is outside the kit'
      ),
      // Which names are icons, the compiled code says, once nothing else
      // stops it; lucide-react's declarations say it has no such name.
      `src/routes/index.tsx:5 TS2305: Module '"lucide-react"' has no exported member 'NotAnIcon'.`,
    ]);
  });

  it("takes a component's declaration file as types alone, never as a module", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/labels.tsx": `import { createFileRoute } from "@tanstack/react-router"; import type { Label } from "../components/labels";
import { Tag } from "../components/tag";

const label: Label = "urgent";

function Labels() {
  return <Tag label={label} />;
}
export const Route = createFileRoute("/labels")({ component: Labels });
`,
        "src/components/labels.d.ts": `export type Label = "urgent" | "later";
export declare const labels: readonly Label[];
`,
        // A module beside its declaration: a value import names the module.
        "src/components/tag.tsx": `export function Tag({ label }: { label: string }) {
  return <span>{label}</span>;
}
`,
        "src/components/tag.d.ts": `export declare function Tag(props: { label: string }): unknown;
`,
      },
      "app-test"
    );

    expect(
      built.ok ? Object.keys(built.modules).toSorted() : built
    ).toStrictEqual([
      "app~src~components~tag.js",
      "app~src~routeTree.gen.js",
      "app~src~routes~__root.js",
      "app~src~routes~labels.js",
    ]);
  });

  it("refuses a value import of a declaration file, which holds only types", async () => {
    const built = await buildPages(
      env,
      {
        "src/routes/labels.tsx": `import { createFileRoute } from "@tanstack/react-router"; import { labels } from "../components/labels";
import { more } from "../components/labels.d.ts";
import { Ticket } from "../../server";
import { value } from "../components/value";

function Labels() {
  return <p>{[labels, more, Ticket, value].join()}</p>;
}
export const Route = createFileRoute("/labels")({ component: Labels });
`,
        // A folder module beside a declaration of the same name: TypeScript
        // reads the declaration first, so the page would run other code
        // than it was checked against.
        "src/components/value.d.ts": `export declare const value: string;
`,
        "src/components/value/index.ts": `export const value = 123;
`,
        "src/components/labels.d.ts": `export declare const labels: readonly string[];
export declare const more: readonly string[];
`,
        "server.d.ts": `export declare const Ticket: string;
`,
      },
      "app-test"
    );

    expect(
      built.ok
        ? built
        : built.diagnostics.map(
            ({ file, line, rule, message }) =>
              `${file}:${line} ${rule}: ${message}`
          )
    ).toStrictEqual([
      'src/routes/labels.tsx:1 imports: "../components/labels" is src/components/labels.d.ts, a declaration file: it holds only types, so import it with import type.',
      'src/routes/labels.tsx:2 imports: "../components/labels.d.ts" is src/components/labels.d.ts, a declaration file: it holds only types, so import it with import type.',
      'src/routes/labels.tsx:3 imports: "../../server" is server.d.ts, a declaration file: it holds only types, so import it with import type.',
      'src/routes/labels.tsx:4 imports: "../components/value" is src/components/value.d.ts, a declaration file: it holds only types, so import it with import type.',
    ]);
  });

  it("builds the same files once and serves them from the cache after", async () => {
    // Files of this test's own, so no earlier build is in the cache.
    const files = page(`once ${crypto.randomUUID()}`);
    // The isolates the build asked for, by kind: the compiler's and the
    // type checker's.
    const asked: string[] = [];
    const counting: WorkerLoader = {
      get: (name, code) => {
        asked.push(name?.split(":")[0] ?? "(unnamed)");
        return env.LOADER.get(name, code);
      },
      load: (code) => env.LOADER.load(code),
    };
    const built = await buildPages(
      { ...env, LOADER: counting },
      files,
      "app-test"
    );
    expect({ ok: built.ok, asked }).toStrictEqual({
      ok: true,
      asked: ["compiler", "check"],
    });

    // A build is its files': whichever App or version they come from, the
    // same files, next to any the build doesn't read, are built already.
    const cached = await buildPages(
      { ...env, LOADER: noBuilds },
      files,
      "app-test"
    );
    expect(cached).toStrictEqual(built);
    await expect(
      buildPages(
        { ...env, LOADER: noBuilds },
        { ...files, "server/notes.ts": "export {};\n" },
        "app-test"
      )
    ).resolves.toStrictEqual(built);

    // Other files it reads build again.
    await expect(
      buildPages(
        { ...env, LOADER: noBuilds },
        { ...files, "src/components/extra.ts": "export {};\n" },
        "app-test"
      )
    ).rejects.toThrow("Built again");
  });

  it("keeps a cached build for its time, and builds one the sweep took again, the same", async () => {
    const files = page(`kept ${crypto.randomUUID()}`);
    const built = await buildPages(env, files, "app-test");
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    // An object of another kind of cache, which this sweep leaves alone.
    await env.FILES.put("package-builds/kept.json", "{}");
    // Within its time: kept.
    await sweptAt(now + buildKeepMs - day);
    const kept = await buildPages(
      { ...env, LOADER: noBuilds },
      files,
      "app-test"
    );
    // Past its time: gone.
    await sweptAt(now + buildKeepMs + day);
    const swept = await buildPages(
      { ...env, LOADER: noBuilds },
      files,
      "app-test"
    )
      .then(() => "served")
      .catch((error: unknown) => (error instanceof Error ? error.message : ""));
    const rebuilt = await buildPages(env, files, "app-test");
    expect({
      kept,
      swept,
      rebuilt,
      other: (await env.FILES.head("package-builds/kept.json")) !== null,
    }).toStrictEqual({
      kept: built,
      swept: "Built again",
      rebuilt: built,
      other: true,
    });
  });

  it("writes a cached build in use again once it is a week old, so the sweep never takes it, and resumes no other prefix's sweep", async () => {
    const files = page(`used ${crypto.randomUUID()}`);
    const built = await buildPages(env, files, "app-test");
    const servedAt = async (at: number) => {
      // R2, as core writes to it, counting what is written.
      let writes = 0;
      const counted = {
        ...env,
        LOADER: noBuilds,
        FILES: {
          get: env.FILES.get.bind(env.FILES),
          head: env.FILES.head.bind(env.FILES),
          delete: env.FILES.delete.bind(env.FILES),
          put: async (...args: Parameters<R2Bucket["put"]>) => {
            writes += 1;
            return await env.FILES.put(...args);
          },
        },
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(at);
      try {
        return { served: await buildPages(counted, files, "app-test"), writes };
      } finally {
        vi.useRealTimers();
      }
    };
    const day = 24 * 60 * 60 * 1000;
    const soon = await servedAt(Date.now() + day);
    const weekOn = await servedAt(Date.now() + 8 * day);
    // A sweep's state from before the one cache: its cursor is another
    // prefix's, which the sweep never lists the cache with.
    await env.FILES.put(
      "build-cache-sweep.json",
      JSON.stringify({ prefix: "page-builds/", cursor: "elsewhere" })
    );
    await sweptAt(Date.now());
    expect({
      soon,
      weekOn: { served: weekOn.served, written: weekOn.writes > 0 },
    }).toStrictEqual({
      soon: { served: built, writes: 0 },
      // Written again as it is served: its age starts over.
      weekOn: { served: built, written: true },
    });
  });

  it("serves no build, not even a cached one, where nothing bounds the compiler", async () => {
    const files = page(`unbounded ${crypto.randomUUID()}`);
    const built = await buildPages(env, files, "app-test");
    expect(built.ok).toBeTruthy();

    // On plain workerd with no sandbox and no opt-in
    // (src/apps/versions/builds.ts).
    await expect(
      buildPages({ ...env, SANDBOX_IN_PROCESS: undefined }, files, "app-test")
    ).rejects.toThrow("No sandbox bounds App code here");
  });

  it("builds other files on their own", async () => {
    const first = await buildPages(env, page("first"), "app-test");
    const second = await buildPages(env, page("second"), "app-test");

    expect(first.ok && first.modules["app~src~routes~index.js"]).toContain(
      "first"
    );
    expect(second.ok && second.modules["app~src~routes~index.js"]).toContain(
      "second"
    );
  });
});

describe("the sweep of the package builder's files", () => {
  it("leaves a file the builder put again after the sweep listed it as old, and deletes one nobody put again", async () => {
    const files = await Promise.all(
      ["again", "left"].map(async (name) => {
        const bytes = new TextEncoder().encode(`export const ${name} = 1;\n`);
        const sha256 = await sha256HexOfBytes(bytes);
        await env.FILES.put(packageFileKey(sha256), bytes, { sha256 });
        return { key: packageFileKey(sha256), bytes, sha256 };
      })
    );
    const [again, left] = files;
    if (again === undefined || left === undefined) {
      throw new Error("No files.");
    }
    // Past how long a file is kept: both old.
    const at = Date.now() + packageFilesKeepMs + 24 * 60 * 60 * 1000;
    // The builder answers the first again between the sweep's listing
    // of the files and its delete.
    const { list } = { list: env.FILES.list.bind(env.FILES) };
    const putAgain = { done: false };
    Reflect.set(env.FILES, "list", async (options?: R2ListOptions) => {
      const listed = await list(options);
      if (options?.prefix === packageFilesPrefix && !putAgain.done) {
        putAgain.done = true;
        await env.FILES.put(again.key, again.bytes, { sha256: again.sha256 });
      }
      return listed;
    });
    try {
      for (let run = 0; run < 24 && !putAgain.done; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one page after another, as the clock runs
        await sweepBuilds(env, new Date(at));
      }
    } finally {
      Reflect.set(env.FILES, "list", list);
    }

    expect({
      putAgain: putAgain.done,
      again: (await env.FILES.head(again.key)) !== null,
      left: (await env.FILES.head(left.key)) !== null,
    }).toStrictEqual({ putAgain: true, again: true, left: false });
  });
});
