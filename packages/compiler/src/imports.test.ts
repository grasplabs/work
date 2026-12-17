import { tooLargeSentence } from "@grasp-os/shared/packages";
import type { PackageFile } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import { oxcWasmModule } from "../oxc-wasm/wasm.ts";
import { typeImportError } from "./app-code.ts";
import {
  iconsModuleCode,
  importError,
  pageIconsModule,
  rewriteAppCodeImports,
  rewriteImports,
} from "./imports.ts";
import {
  appSdk,
  iconFactory,
  kitModuleName,
  packageClassesOf,
  packageModuleName,
  packageRefusal,
  pageSdk,
} from "./kit.ts";
import type { BundledPackages, Kit, PackageEntry } from "./kit.ts";
import { startOxc } from "./oxc.ts";

startOxc(await oxcWasmModule());

/** A kit with the App SDK, recharts and two icons. */
const kit: Kit = {
  imports: ["react", "recharts", appSdk, pageSdk],
  icons: {
    Inbox: "inbox",
    InboxIcon: "inbox",
    House: "house",
    HouseIcon: "house",
  },
  iconData: {
    inbox: '{"name":"inbox","size":24,"node":[]}',
    house: '{"name":"house","size":24,"node":[]}',
  },
  stylesheets: {},
  moduleCandidates: {},
  moduleImports: {},
  components: {},
  previewModuleImports: {},
};

/** An approved entry as a build's manifest lists it (kit.ts `PackageEntry`). */
const entryOf = (
  address: string,
  exports: string[],
  commonJs = false
): PackageEntry => ({ address, exports: new Set(exports), commonJs });

const serverImport = (file: string, entry: string) =>
  rewriteAppCodeImports(`import "${entry}";`, file, new Set());

const pageError = (specifier: string, name: string, typeOnly = false) =>
  importError(
    { specifier, names: [name], line: 1, ...(typeOnly ? { typeOnly } : {}) },
    "src/routes/index.tsx",
    new Set(),
    kit
  );

describe("the App SDK's entry points", () => {
  it.each([
    ["server/schema.ts", "@grasp-os/sdk/app", "@grasp-os/sdk"],
    [
      "tests/tasks.test.ts",
      "@grasp-os/sdk/app/testing",
      "@grasp-os/sdk/testing",
    ],
  ])("%s resolves %s and refuses %s even for types", (file, entry, removed) => {
    expect(serverImport(file, entry)).toContain(kitModuleName(entry));
    expect(() => serverImport(file, removed)).toThrow(
      `Change the import to "${entry}"`
    );
    expect(typeImportError(file, removed, false)).toContain(
      `Change the import to "${entry}"`
    );
  });

  it("resolves the generated server module and directs authors to typed imports", () => {
    const entry = "@grasp-os/sdk/app/server";
    expect(serverImport("server/_generated/server.ts", entry)).toContain(
      kitModuleName(entry)
    );
    expect(() =>
      serverImport("server/tasks.ts", "@grasp-os/sdk/server")
    ).toThrow("@server/_generated/server");
    expect(pageError("@grasp-os/sdk/server", "query")).toContain(
      "@server/_generated/api"
    );
  });

  it.each(["@grasp-os/sdk/app/server", "@grasp-os/sdk/app/testing"])(
    "keeps %s out of handlers",
    (entry) => {
      expect(() => serverImport("server/tasks.ts", entry)).toThrow(
        "can't be imported here"
      );
    }
  );

  it("lets pages use hooks, types and v while keeping server code private", () => {
    expect(pageError("@grasp-os/sdk/app/react", "useQuery")).toBeUndefined();
    expect(pageError("@grasp-os/sdk/app", "Id", true)).toBeUndefined();
    expect(pageError("@grasp-os/sdk/app", "v")).toBeUndefined();
    expect(pageError("@grasp-os/sdk/app", "defineApp")).toContain(
      "only { v } from @grasp-os/sdk/app"
    );
    expect(pageError("@grasp-os/sdk/app/server", "QueryCtx", true)).toContain(
      "server code"
    );
  });

  it("refuses the old React entry for hooks and types", () => {
    expect(pageError("@grasp-os/sdk/react", "useQuery")).toContain(
      "@grasp-os/sdk/app/react"
    );
    expect(pageError("@grasp-os/sdk/react", "User", true)).toContain(
      "@grasp-os/sdk/app/react"
    );
  });
});

describe("a page's imports", () => {
  it("take recharts from the kit, where the kit's chart has it, even beside an approved copy", () => {
    const approvedCopy = packageModuleName("recharts");
    const imported = {
      app: new Set<string>(),
      kit: new Set<string>(),
      icons: new Set<string>(),
    };

    const code = rewriteImports(
      'import { Bar } from "recharts";\nexport const Chart = Bar;\n',
      "src/routes/index.tsx",
      new Set([approvedCopy]),
      kit,
      imported
    );

    expect({
      code: code.includes(JSON.stringify(kitModuleName("recharts"))),
      kit: [...imported.kit],
      app: [...imported.app],
    }).toStrictEqual({
      code: true,
      kit: [kitModuleName("recharts")],
      app: [],
    });
  });

  it("take lucide-react's icons from the build's icons module, by the names they are imported and exported under", () => {
    const imported = {
      app: new Set<string>(),
      kit: new Set<string>(),
      icons: new Set<string>(),
    };

    const code = rewriteImports(
      'import { InboxIcon as Mail, House } from "lucide-react";\nexport { InboxIcon } from "lucide-react";\nexport const icons = [Mail, House];\n',
      "src/routes/index.tsx",
      new Set(),
      kit,
      imported
    );

    expect({
      code,
      app: [...imported.app],
      kit: [...imported.kit],
      icons: [...imported.icons].toSorted(),
    }).toStrictEqual({
      code: `import{InboxIcon as Mail,House as House}from${JSON.stringify(pageIconsModule)};\nexport{InboxIcon as InboxIcon}from${JSON.stringify(pageIconsModule)};\nexport const icons = [Mail, House];\n`,
      app: [pageIconsModule],
      kit: [],
      icons: ["House", "InboxIcon"],
    });
  });

  it("make each icon once, under every name a build imports it by, the same bytes for the same icons", () => {
    const code = iconsModuleCode(
      ["InboxIcon", "House", "Inbox", "InboxIcon"],
      kit
    );

    expect({
      code,
      again: iconsModuleCode(["Inbox", "InboxIcon", "House"], kit) === code,
    }).toStrictEqual({
      code: [
        `import{createLucideIcon as c}from${JSON.stringify(kitModuleName(iconFactory))};`,
        `const i0=c(${kit.iconData.house ?? ""});export{i0 as House};`,
        `const i1=c(${kit.iconData.inbox ?? ""});export{i1 as Inbox,i1 as InboxIcon};`,
      ].join("\n"),
      again: true,
    });
  });

  it("hold an approved package's imports to what its built module exports, a CommonJS package's namespace and import() taken from its whole", () => {
    const [common, dates, starred] = [
      packageModuleName("common"),
      packageModuleName("dates"),
      packageModuleName("starred"),
    ];
    // As the package builder lists them: a CommonJS entry's names read off
    // its exports, its whole Vite's namespace of it; an ES module's names.
    const bundled: BundledPackages = {
      graphHash: "b".repeat(64),
      entries: new Map([
        ["common", entryOf("c1", ["double", "*", "default"], true)],
        ["dates", entryOf("d1", ["format"])],
        // An ES module that calls one of its names "*": no namespace.
        ["starred", entryOf("s1", ["value", "*"])],
      ]),
      files: new Map(),
      refused: {},
    };
    const imported = {
      app: new Set<string>(),
      kit: new Set<string>(),
      icons: new Set<string>(),
    };
    const rewrite = (code: string): string =>
      rewriteImports(
        code,
        "src/lib/maths.ts",
        new Set([common, dates, starred]),
        kit,
        imported,
        bundled
      );

    expect({
      named: rewrite(
        'import maths,{double}from"common";import{format}from"dates";'
      ),
      whole: rewrite(
        'import maths,*as all from"common";import*as d from"dates";'
      ),
      loaded: rewrite('const m=import("common");const d=import("dates");'),
      reexported: rewrite('export{"*" as all}from"common";'),
      esStarred: rewrite(
        'import*as all from"starred";import{"*" as one}from"starred";const m=import("starred");export*from"starred";'
      ),
    }).toStrictEqual({
      named: `import maths,{double}from${JSON.stringify(common)};import{format}from${JSON.stringify(dates)};`,
      whole: `import{"default" as maths,"*" as all}from${JSON.stringify(common)};import*as d from${JSON.stringify(dates)};`,
      loaded: `const m=import(${JSON.stringify(common)}).then((m)=>m["*"]);const d=import(${JSON.stringify(dates)});`,
      reexported: `export{"*" as all}from${JSON.stringify(common)};`,
      // Its namespace, its own "*" by name, and every name re-exported.
      esStarred: `import*as all from${JSON.stringify(starred)};import{"*" as one}from${JSON.stringify(starred)};const m=import(${JSON.stringify(starred)});export*from${JSON.stringify(starred)};`,
    });
    expect(() => rewrite('import{"*" as all}from"dates";')).toThrow(
      '"dates" doesn\'t export "*"'
    );
    expect(() => rewrite('import{formatt}from"dates";')).toThrow(
      '"dates" doesn\'t export "formatt": import only what it exports, and check the name\'s spelling and case.'
    );
    expect(() => rewrite('import d from"dates";')).toThrow(
      '"dates" has no default export'
    );
    expect(() => rewrite('export*from"common";')).toThrow(
      'export * can\'t re-export "common": it is a CommonJS package'
    );
  });
});

describe("why an approved package's entry can't build", () => {
  it("says a size refusal in core's own sentence, as it is, and quotes anything else the builder said as the builder's", () => {
    const bundled: BundledPackages = {
      graphHash: "c".repeat(64),
      entries: new Map(),
      files: new Map(),
      refused: {
        dates: [tooLargeSentence("dates")],
        chart: ["chart imports fs, which a page doesn't have."],
      },
    };

    expect({
      dates: packageRefusal(bundled, "dates", "in a page"),
      chart: packageRefusal(bundled, "chart", "in a page"),
    }).toStrictEqual({
      dates:
        "dates is too large for an App right now. Choose a smaller package, or one that does less.",
      chart:
        '"chart" is approved, but it can\'t run in a page. The package builder said: "chart imports fs, which a page doesn\'t have."',
    });
  });
});

/** A file of a package build, by its address, as the package builder lists it. */
const fileOf = (
  address: string,
  type: "js" | "css",
  imports: string[],
  classes?: string[]
): [string, PackageFile] => [
  address,
  {
    address,
    sha256: address,
    size: 1,
    type,
    imports,
    kit: [],
    ...(classes === undefined ? {} : { classes }),
  },
];

describe("the classes an App's approved packages give its pages", () => {
  it("are those the stylesheets its imported entries load declare, never one of an entry it no longer imports", () => {
    const [map, styles, mapCss, grid, gridCss] = ["a", "b", "c", "d", "e"].map(
      (letter) => letter.repeat(64)
    );
    // A build of more entries than the App imports now (core's `covers`):
    // the map's stylesheet entry, its import dropped since, and a grid
    // whose module loads its own stylesheet.
    const bundled: BundledPackages = {
      graphHash: "f".repeat(64),
      entries: new Map([
        ["leaflet", entryOf(map ?? "", ["map"])],
        ["leaflet/dist/leaflet.css", entryOf(styles ?? "", [])],
        ["grid", entryOf(grid ?? "", ["Grid"])],
      ]),
      files: new Map([
        fileOf(map ?? "", "js", []),
        fileOf(styles ?? "", "js", [mapCss ?? ""]),
        fileOf(mapCss ?? "", "css", [], ["leaflet-container"]),
        fileOf(grid ?? "", "js", [gridCss ?? ""]),
        fileOf(gridCss ?? "", "css", [], ["ag-theme-alpine"]),
      ]),
      refused: {},
    };

    expect({
      dropped: [
        ...packageClassesOf(bundled, [
          packageModuleName("leaflet"),
          packageModuleName("grid"),
        ]),
      ],
      imported: [
        ...packageClassesOf(bundled, [
          packageModuleName("leaflet"),
          packageModuleName("leaflet/dist/leaflet.css"),
        ]),
      ],
    }).toStrictEqual({
      dropped: ["ag-theme-alpine"],
      imported: ["leaflet-container"],
    });
  });
});
