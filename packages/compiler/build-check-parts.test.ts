import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vite-plus/test";

import { baseline, versionIn } from "./build-harness.ts";
import { oxcWasmModule } from "./oxc-wasm/wasm.ts";
import { checkParts, partCharacters } from "./src/check-parts.ts";
import type { CheckPart } from "./src/check-parts.ts";
import { withTypeCheck } from "./src/checked-build.ts";
import type { Diagnostic } from "./src/diagnostic.ts";
import { routeTreePath } from "./src/inputs.ts";
import { compilerAssets } from "./src/kit.ts";
import { startOxc } from "./src/oxc.ts";
import { routeTree } from "./src/route-tree.ts";
import { pageTarget, typeCheck, typeCheckRequest } from "./src/type-check.ts";
import type { KitTypes, KitTypesIndex, TypeTarget } from "./src/type-check.ts";
import { tsrsWasmModule } from "./tsrs-wasm/wasm.ts";

// An App's pages checked in parts (src/check-parts.ts) find what its
// whole check finds, over the kit's types as a release ships them: every
// way one file's types reach another's in another part, each part as
// small as the App allows (a bound of one character: each page a part of
// its own, each file no page reaches too), and at the bound builds use.
// What can go wrong: a part that lacks what types one of its files
// (a global, an augmentation, a route's search or loader, a declaration),
// so it passes what the whole check refuses, or refuses what it passes;
// a part that grows past the ceiling taken for the whole App's; a
// partition that moves with the order files come in, or with an edit that
// changes nothing another part reads.

const tsrs = await tsrsWasmModule();
startOxc(await oxcWasmModule());

let kit: readonly KitTypes[] = [];
/** A page's target, every module of the kit's allowed. */
let allowed: ReadonlySet<string> = new Set();
let target: TypeTarget = pageTarget(allowed);

/** The files a pages build checks of `files`: theirs, with the route tree the generator makes of them. */
const checkedFiles = async (
  files: Readonly<Record<string, string>>
): Promise<Record<string, string>> => {
  const tree = await routeTree(files);
  if (tree.source === undefined) {
    throw new Error(JSON.stringify(tree.diagnostics));
  }
  return { ...files, ...tree.routes, [routeTreePath]: tree.source };
};

/** A diagnostic as compared: where, what and its words. */
const said = ({ file, line, column, rule, message }: Diagnostic): string =>
  `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule} ${message}`;

/** What each of `parts` finds, in the plan's order. */
const foundIn = (parts: readonly CheckPart[]): Diagnostic[][] =>
  parts.map(
    ({ files, unreported, part }) =>
      typeCheck(tsrs, kit, typeCheckRequest(files, target, unreported, part))
        .diagnostics
  );

/** What parts are made with: the target's names and modules, and the files read for their types alone. */
const optionsOf = (unreported: readonly string[] = []) => ({
  paths: target.options.paths,
  unreported,
  allowed,
});

/** A diagnostic by its file and words, wherever in the file. */
const words = ({ file, rule, message }: Diagnostic): string =>
  `${file ?? "(App)"} ${rule} ${message}`;

/**
 * What the whole check of `files` finds, and what its parts at `bound`
 * find together, each once; and what a route stub says that its page
 * doesn't (`stubbed`), with each part checked again with its stubs'
 * diagnostics reported: a stub that leaves out what its `Route` reads
 * makes the route's types errors, which no part would otherwise say.
 */
const wholeAndParts = (
  files: Readonly<Record<string, string>>,
  bound: number,
  unreported: readonly string[] = []
): {
  whole: string[];
  parts: string[];
  stubbed: string[];
  checks: CheckPart[];
} => {
  const whole = typeCheck(
    tsrs,
    kit,
    typeCheckRequest(files, target, unreported)
  ).diagnostics;
  const checks = checkParts(files, optionsOf(unreported), bound);
  const pages = new Set(whole.map((each) => words(each)));
  const stubbed = checks.flatMap(
    ({ files: read, unreported: hidden, part }) => {
      const stubs = new Set(
        hidden.filter((file) => !unreported.includes(file))
      );
      return typeCheck(
        tsrs,
        kit,
        typeCheckRequest(
          read,
          target,
          hidden.filter((file) => !stubs.has(file)),
          part
        )
      )
        .diagnostics.filter(({ file }) => file !== undefined && stubs.has(file))
        .map((each) => words(each))
        .filter((each) => !pages.has(each));
    }
  );
  return {
    whole: [...new Set(whole.map((each) => said(each)))].toSorted(),
    parts: [
      ...new Set(
        foundIn(checks)
          .flat()
          .map((each) => said(each))
      ),
    ].toSorted(),
    stubbed: [...new Set(stubbed)],
    checks,
  };
};

/**
 * Two areas of pages whose files reach each other's every way a type
 * can, with a mistake at each crossing.
 */
const crossing: Record<string, string> = {
  "src/routes/__root.tsx": `import { createRootRoute, Outlet } from "@tanstack/react-router";

import { Nav } from "../lib/nav";

const Layout = () => (
  <>
    <Nav />
    <Outlet />
  </>
);

export const Route = createRootRoute({ component: Layout });
`,
  "src/lib/nav.tsx": `import { Link } from "@tanstack/react-router";

export const Nav = () => (
  <nav>
    <Link to="/orders">Orders</Link>
    <Link search={{ tab: "all" }} to="/people">People</Link>
  </nav>
);
`,
  // Another area's route by its search, a global script's name, an
  // augmented interface, a declaration file's type.
  "src/routes/orders/index.tsx": `import { createFileRoute, Link } from "@tanstack/react-router";

import { OrderList } from "../../features/orders/list";
import type { Money } from "../../lib/money";
import type { Shared } from "../../types/shared";

const price: Money = { amount: 1 };
const version: number = APP_VERSION;
const shared: Shared = { id: 1, extra: 2 };

const Orders = () => (
  <main>
    <OrderList />
    <p>{price.amount}{version}{shared.id}</p>
    <Link search={{ tab: "everyone" }} to="/people">People</Link>
  </main>
);

export const Route = createFileRoute("/orders/")({ component: Orders });
`,
  // Another area's route by its loader, which reads a module of its own.
  "src/features/orders/list.tsx": `import { getRouteApi } from "@tanstack/react-router";

import type { Order } from "./order";

const person = getRouteApi("/people/$id");

export const OrderList = () => {
  const found = person.useLoaderData();
  const age: string = found.age;
  const first: Order | undefined = undefined;
  return <p>{age}{first?.total}</p>;
};
`,
  // Types that import each other's, across the areas.
  "src/features/orders/order.ts": `import type { Person } from "../people/person";

export interface Order {
  total: number;
  buyer?: Person;
}
`,
  "src/features/people/person.ts": `import type { Order } from "../orders/order";

export interface Person {
  name: string;
  age: number;
  orders?: Order[];
}

export const loadPerson = (id: string): Person => ({ name: id, age: 1 });
`,
  // Another area's type, a global declaration file's interface.
  "src/routes/people/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

import type { Order } from "../../features/orders/order";

const Everyone = () => {
  const { tab } = Route.useSearch();
  const order: Order = { total: "x" };
  const build: number = window.appBuild;
  return <p>{tab}{order.total}{build}</p>;
};

export const Route = createFileRoute("/people/")({
  validateSearch: (search: Record<string, unknown>): { tab: "all" | "mine" } => ({
    tab: search.tab === "mine" ? "mine" : "all",
  }),
  component: Everyone,
});
`,
  "src/routes/people/$id.tsx": `import { createFileRoute } from "@tanstack/react-router";

import { loadPerson } from "../../features/people/person";

const OnePerson = () => {
  const person = Route.useLoaderData();
  const flags: number = window.flags;
  return <p>{person.name}{flags}</p>;
};

export const Route = createFileRoute("/people/$id")({
  loader: ({ params }) => loadPerson(params.id),
  component: OnePerson,
});
`,
  "src/lib/money.ts": "export interface Money {\n  amount: number;\n}\n",
  // A module augmentation nothing imports.
  "src/lib/augment.ts":
    'declare module "./money" {\n  interface Money {\n    currency: string;\n  }\n}\n\nexport {};\n',
  // A module that declares globals, which nothing imports.
  "src/lib/flags.ts":
    "declare global {\n  interface Window {\n    flags: string[];\n  }\n}\n\nexport {};\n",
  // Global scripts, one name declared twice.
  "src/env.ts": "declare const APP_VERSION: string;\n",
  "src/env-again.ts": "declare const APP_VERSION: string;\n",
  // A declaration file of a module, with a mistake of its own, and a global one.
  "src/types/shared.d.ts":
    "export interface Shared {\n  id: string;\n  extra: Missing;\n}\n",
  "src/window.d.ts": "interface Window {\n  appBuild: string;\n}\n",
  // A file no page reaches.
  "src/lib/unused.ts": 'export const unused: number = "nobody imports this";\n',
};

/**
 * Routes whose search types a stub must keep whole, linked to from
 * another part, and globals declared beside the App's own files: by a
 * package the kit holds (recharts' redux types declare
 * `Symbol.observable`), by a UMD declaration (`export as namespace`), by a
 * page's triple-slash lib. With a declaration file of the App's.
 */
const reached: Record<string, string> = {
  "src/routes/__root.tsx":
    'import { createRootRoute } from "@tanstack/react-router";\n\nexport const Route = createRootRoute();\n',
  "src/routes/shapes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

namespace Shapes.Search {
  export type T = { q: string };
}

const ShapesPage = () => <p>Shapes</p>;

export const Route = createFileRoute("/shapes/")({
  validateSearch: (search: Record<string, unknown>): Shapes.Search.T => ({
    q: String(search.q),
  }),
  component: ShapesPage,
});
`,
  "src/routes/declared/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

declare namespace Declared.Search {
  export type T = { q: string };
}

const DeclaredPage = () => <p>Declared</p>;

export const Route = createFileRoute("/declared/")({
  validateSearch: (search: Record<string, unknown>): Declared.Search.T => ({
    q: String(search.q),
  }),
  component: DeclaredPage,
});
`,
  "src/routes/hoisted/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

if (typeof window !== "undefined") {
  var parse = (search: Record<string, unknown>): { q: string } => ({
    q: String(search.q),
  });
}

const HoistedPage = () => <p>Hoisted</p>;

export const Route = createFileRoute("/hoisted/")({
  validateSearch: (search: Record<string, unknown>) => parse(search),
  component: HoistedPage,
});
`,
  "src/routes/chart/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { LineChart } from "recharts";

const Chart = () => <LineChart data={[]} height={1} width={1} />;

export const Route = createFileRoute("/chart/")({ component: Chart });
`,
  "src/routes/lib/index.tsx": `/// <reference lib="es2025" />
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/lib/")({});
`,
  "src/routes/links/index.tsx": `import { createFileRoute, Link } from "@tanstack/react-router";

import {
  thing,
} from
  "../../lib/sub/use";
import { model } from "../../lib/model-user";
import type { Wrapped } from "../../types/wrapped";

// Imports of types written every way the parser reads them, and text that
// only looks like one, which reads nothing.
type Key = \`key-\${import("../../types/keys").Key}\`;
const key: Key = "key-c";
const wrapped: Wrapped = { thing: { name: 2 } };
const lookalike = "import('../../lib/lookalike')";
const notes = \`
/// <reference path="../../lib/lookalike.ts" />
\`;

const observed: symbol = Symbol.observable;
const both = new Set([1]).union(new Set([2]));
const version: string = Umd.version;

const Links = () => (
  <nav>
    <Link search={{ q: 1 }} to="/shapes">Shapes</Link>
    <Link search={{ q: 1 }} to="/declared">Declared</Link>
    <Link search={{ q: 1 }} to="/hoisted">Hoisted</Link>
    <p>{String(observed)}{both.size}{version}{thing.name}{model.id}{key}{wrapped.thing.name}{lookalike}{notes}</p>
  </nav>
);

export const Route = createFileRoute("/links/")({ component: Links });
`,
  // A folder's index by "..".
  "src/lib/index.ts": "export interface Thing {\n  name: string;\n}\n",
  "src/lib/sub/use.ts":
    'import type { Thing } from "..";\n\nexport const thing: Thing = { name: 1 };\n',
  // Declarations of modules, one importing a type of its own.
  "src/types/model.d.ts": "export interface Model {\n  id: string;\n}\n",
  "src/types/keys.ts": 'export type Key = "a" | "b";\n',
  "src/types/wrapped.d.ts":
    'import type { Thing } from "../lib";\n\nexport interface Wrapped {\n  thing: Thing;\n}\n',
  // Its only import of a type has a comment before its parenthesis.
  "src/lib/model-user.ts":
    'type Model = import /* shared */ ("../types/model").Model;\n\nexport const model: Model = { id: 1 };\n',
  // A file only text names, which no page reaches.
  "src/lib/lookalike.ts":
    'export const lookalike: number = "only a part of its own reads this";\n',
  "src/types/umd.d.ts":
    "export as namespace Umd;\n\nexport declare const version: string;\n",
  // A global script reading a package's global and the UMD global.
  "src/env.ts":
    "const observable: symbol = Symbol.observable;\nconst umdVersion: string = Umd.version;\n",
};

describe("an App's pages checked in parts", { timeout: 300_000 }, () => {
  beforeAll(() => {
    const { assets, versionModule } = baseline();
    const release = path.join(
      assets,
      compilerAssets.directory(versionIn(versionModule))
    );
    const part = (blob: string, index: string): KitTypes => ({
      // SAFETY: the release's own index, as build.ts writes it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      ...(JSON.parse(
        readFileSync(path.join(release, index), "utf-8")
      ) as KitTypesIndex),
      blob: readFileSync(path.join(release, blob)),
    });
    kit = [
      part(compilerAssets.kitTypes, compilerAssets.kitTypesIndex),
      part(compilerAssets.types, compilerAssets.typesIndex),
    ];
    allowed = new Set(kit.flatMap(({ resolved }) => Object.keys(resolved)));
    target = pageTarget(allowed);
  }, 300_000);

  it("find what the whole check finds, where every crossing is between parts and at the bound builds use", async () => {
    const files = await checkedFiles(crossing);
    const apart = wholeAndParts(files, 1);
    const together = wholeAndParts(files, partCharacters);
    const partOf = (file: string): number =>
      apart.checks.findIndex(({ part }) => part?.includes(file));
    expect({
      apart: apart.parts,
      together: together.parts,
      stubbed: [...apart.stubbed, ...together.stubbed],
      // Each page its own part; the files no page reaches, and the
      // declaration files, parts of their own.
      pagesApart: new Set(
        [
          "src/routes/orders/index.tsx",
          "src/routes/people/index.tsx",
          "src/routes/people/$id.tsx",
        ].map((file) => partOf(file))
      ).size,
      unusedApart:
        partOf("src/lib/unused.ts") > partOf("src/routes/people/$id.tsx"),
      declarations: apart.checks.at(-1)?.part,
      // At the bound builds use, this App is its whole check, with its
      // declaration files checked on their own.
      togetherParts: together.checks.map(({ part }) => part?.length),
      // Each crossing is a mistake the whole check finds.
      wrongIn: [
        ...new Set(apart.whole.map((each) => each.slice(0, each.indexOf(":")))),
      ],
    }).toStrictEqual({
      apart: apart.whole,
      together: apart.whole,
      stubbed: [],
      pagesApart: 3,
      unusedApart: true,
      declarations: ["src/types/shared.d.ts", "src/window.d.ts"],
      togetherParts: [Object.keys(files).length - 2, 2],
      wrongIn: [
        "src/env-again.ts",
        "src/env.ts",
        "src/features/orders/list.tsx",
        "src/lib/unused.ts",
        "src/routes/orders/index.tsx",
        "src/routes/people/$id.tsx",
        "src/routes/people/index.tsx",
        "src/types/shared.d.ts",
      ],
    });
  });

  it("read another part's page as its route alone: its components and what only they read left out", async () => {
    const files = await checkedFiles(crossing);
    const checks = checkParts(files, optionsOf(), 1);
    const orders = checks.find(({ part }) =>
      part?.includes("src/routes/orders/index.tsx")
    );
    expect({
      // The route's loader reads its module, which the part reads too.
      person: orders?.files["src/routes/people/$id.tsx"],
      read: orders?.files["src/features/people/person.ts"] !== undefined,
      reported: orders?.unreported.includes("src/routes/people/$id.tsx"),
    }).toStrictEqual({
      person: `import { createFileRoute } from "@tanstack/react-router";
import { loadPerson } from "../../features/people/person";
export const Route = createFileRoute("/people/$id")({ loader: ({ params }) => loadPerson(params.id) });
`,
      read: true,
      reported: true,
    });
  });

  it("are the same parts whatever order the files come in, and an edit no other part reads changes one part", async () => {
    const files = await checkedFiles(crossing);
    const reversed = Object.fromEntries(Object.entries(files).toReversed());
    const options = optionsOf();
    const checks = checkParts(files, options, 1);
    const edited = checkParts(
      {
        ...files,
        "src/routes/people/index.tsx": (
          files["src/routes/people/index.tsx"] ?? ""
        ).replace("<p>{tab}", '<p className="font-medium">{tab}'),
      },
      options,
      1
    );
    expect({
      same: checkParts(reversed, options, 1),
      changed: edited
        .filter(
          (check, at) => JSON.stringify(check) !== JSON.stringify(checks[at])
        )
        .map(({ part }) => part),
    }).toStrictEqual({
      same: checks,
      changed: [["src/routes/people/index.tsx"]],
    });
  });

  it("find what the whole check finds where a route's search reads a dotted namespace or a hoisted var, and through globals the kit, a UMD declaration or a lib reference declares", async () => {
    const files = await checkedFiles(reached);
    const apart = wholeAndParts(files, 1);
    const together = wholeAndParts(files, partCharacters);
    const links = apart.checks.find(({ part }) =>
      part.includes("src/routes/links/index.tsx")
    );
    expect({
      apart: apart.parts,
      together: together.parts,
      stubbed: [...apart.stubbed, ...together.stubbed],
      parts: apart.checks.length > 6,
      wrongIn: [
        ...new Set(apart.whole.map((each) => each.slice(0, each.indexOf(":")))),
      ],
      // What the links page imports, every way it is written, and never
      // what text only looks like an import of.
      read: [
        "src/types/model.d.ts",
        "src/types/keys.ts",
        "src/types/wrapped.d.ts",
        "src/lib/index.ts",
        "src/lib/lookalike.ts",
      ].map((file) => links?.files[file] !== undefined),
    }).toStrictEqual({
      apart: apart.whole,
      together: apart.whole,
      stubbed: [],
      parts: true,
      wrongIn: [
        "src/lib/lookalike.ts",
        "src/lib/model-user.ts",
        "src/lib/sub/use.ts",
        "src/routes/links/index.tsx",
      ],
      read: [true, true, true, true, false],
    });
  });

  it("read the server code read for its types alone only where a part's files import it, never reporting it", async () => {
    const root =
      'import { createRootRoute } from "@tanstack/react-router";\n\nexport const Route = createRootRoute();\n';
    const files = await checkedFiles({
      "src/routes/__root.tsx": root,
      "src/routes/a/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import type { Count } from "@server/_generated/api";

const wrong: string = 0 as Count;
const Counted = () => <p>{wrong}</p>;

export const Route = createFileRoute("/a/")({ component: Counted });
`,
      "src/routes/b/index.tsx":
        'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/b/")({});\n',
      "server/_generated/api.ts":
        'export type Count = ReturnType<typeof import("../counts.ts").count>;\n',
      "server/counts.ts":
        'export const count = (): number => 1;\nexport const broken: number = "its own check reports this";\n',
      "server/alone.ts": 'export const alone: number = "nothing reads this";\n',
    });
    const unreported = ["server/counts.ts", "server/alone.ts"];
    const { whole, parts, checks } = wholeAndParts(files, 1, unreported);
    const pageA = checks.find(({ part }) =>
      part?.includes("src/routes/a/index.tsx")
    );
    expect({
      parts,
      whole: whole.map((each) => each.slice(0, each.indexOf(" "))),
      read: [
        pageA?.files["server/counts.ts"] !== undefined,
        pageA?.unreported.includes("server/counts.ts"),
      ],
      alone: checks.some(
        ({ files: read, part }) =>
          read["server/alone.ts"] !== undefined ||
          part?.includes("server/alone.ts")
      ),
    }).toStrictEqual({
      parts: whole,
      whole: ["src/routes/a/index.tsx:4:7"],
      read: [true, true],
      alone: false,
    });
  });

  it("refuse a part that runs into the ceiling by its pages, the build failing, and pass the others", async () => {
    // Each module a map of 90,000 keys, about 17 MiB of the checker's
    // memory: eight of them pass the ceiling together.
    const keys = Object.fromEntries(
      Array.from({ length: 8 }, (_, at) => [
        `src/lib/keys-${at}.ts`,
        `type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
export type Key${at} = \`k${at}_\${Digit}\${Digit}\${Digit}\${Digit}\${Exclude<Digit, "0">}\`;
export type Keys${at} = { [K in Key${at}]: K };
export const first${at} = (keys: Keys${at}): string => keys.k${at}_00001;
`,
      ])
    );
    const files = await checkedFiles({
      "src/routes/__root.tsx":
        'import { createRootRoute } from "@tanstack/react-router";\n\nexport const Route = createRootRoute();\n',
      "src/routes/heavy.tsx": `import { createFileRoute } from "@tanstack/react-router";

${Object.keys(keys)
  .map(
    (file, at) =>
      `import { first${at} } from "../lib/${path.basename(file, ".ts")}";`
  )
  .join("\n")}

const Heavy = () => <p>{[${Object.keys(keys)
        .map((_, at) => `first${at}`)
        .join(", ")}].length}</p>;

export const Route = createFileRoute("/heavy")({ component: Heavy });
`,
      "src/routes/light.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Light = () => <p>Light</p>;

export const Route = createFileRoute("/light")({ component: Light });
`,
      ...keys,
    });
    const checks = checkParts(files, optionsOf(), 1);
    const found = foundIn(checks);
    const built = withTypeCheck(
      {
        built: { ok: true },
        typeCheck: {
          requests: checks.map(({ files: each, unreported, part }) =>
            typeCheckRequest(each, target, unreported, part)
          ),
        },
      },
      found
    );
    expect({
      byPart: checks.map(({ part }, at) => [
        part?.join(", "),
        (found[at] ?? []).map(({ rule }) => rule),
      ]),
      built: built.ok,
      said: built.ok
        ? undefined
        : built.diagnostics.map(({ message }) => message),
    }).toStrictEqual({
      byPart: [
        ["src/routes/__root.tsx", []],
        ["src/routes/heavy.tsx", ["limits"]],
        ["src/routes/light.tsx", []],
      ],
      built: false,
      said: [
        "The type check of src/routes/heavy.tsx (1 file and what it imports) needs more memory than one check may use. A type that keeps expanding, one very large type these files share or code nested very deeply is the usual cause. Split the pages, or simplify the types they share.",
      ],
    });
  });

  it("check an App within the bound as one part, its declaration files in one of their own, and read a file that doesn't parse in every part", async () => {
    const files = await checkedFiles({
      "src/routes/__root.tsx": crossing["src/routes/__root.tsx"] ?? "",
      "src/lib/nav.tsx": crossing["src/lib/nav.tsx"] ?? "",
      "src/routes/orders/index.tsx":
        'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/orders/")({});\n',
      "src/routes/people/index.tsx":
        'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/people/")({});\n',
    });
    const own = Object.keys(files).toSorted();
    const broken = checkParts(
      {
        ...files,
        "src/lib/broken.ts":
          'import { Nav } from "./nav";\nexport const = Nav;\n',
      },
      optionsOf(),
      1
    );
    expect({
      plain: checkParts(files, optionsOf(), partCharacters).map(
        ({ part, unreported }) => [part, unreported]
      ),
      declared: checkParts(
        {
          ...files,
          "src/types.d.ts": "export interface Extra {\n  a: string;\n}\n",
        },
        optionsOf(),
        partCharacters
      ).map(({ part }) => part),
      broken: broken.every(
        ({ files: read }) => read["src/lib/broken.ts"] !== undefined
      ),
    }).toStrictEqual({
      plain: [[own, []]],
      declared: [own, ["src/types.d.ts"]],
      broken: true,
    });
  });
});
