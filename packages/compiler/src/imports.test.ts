import { tooLargeSentence } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import { oxcWasmModule } from "../oxc-wasm/wasm.ts";
import {
  iconsModuleCode,
  pageIconsModule,
  rewriteImports,
  rewritePackageImports,
} from "./imports.ts";
import {
  iconFactory,
  kitModuleName,
  packageModuleName,
  packageRefusal,
} from "./kit.ts";
import type { Kit } from "./kit.ts";
import { startOxc } from "./oxc.ts";

startOxc(await oxcWasmModule());

/** A kit that provides recharts and two icons, as the release's does (build.ts). */
const kit: Kit = {
  imports: ["react", "recharts"],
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
  colors: [],
  previewModuleImports: {},
};

describe("a page's imports", () => {
  it("take recharts from the kit, where the kit's chart has it, even beside an approved copy", () => {
    const approvedCopy = packageModuleName("recharts", "a".repeat(64));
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

  it("point an approved package at React's modules of the kit alone, never at its lucide-react", () => {
    const withModules: Kit = {
      ...kit,
      moduleImports: {
        [kitModuleName("react")]: ["kit~react.js"],
        [kitModuleName(iconFactory)]: ["kit~base.js"],
      },
    };
    const imported = {
      app: new Set<string>(),
      kit: new Set<string>(),
      icons: new Set<string>(),
    };

    const react = rewritePackageImports(
      'import { useState } from "react";\nexport const use = useState;\n',
      withModules,
      imported,
      new Map()
    );

    expect({
      react: react.includes(JSON.stringify(kitModuleName("react"))),
      kit: [...imported.kit],
    }).toStrictEqual({ react: true, kit: [kitModuleName("react")] });
    expect(() =>
      rewritePackageImports(
        'import { createLucideIcon } from "lucide-react";\nexport const make = createLucideIcon;\n',
        withModules,
        imported,
        new Map()
      )
    ).toThrow(
      "An approved package imports lucide-react, which neither it nor the kit has."
    );
  });

  it("hold an approved package's imports to what its entry's module exports, its namespace and import() taken from its whole", () => {
    const graph = "b".repeat(64);
    const [common, dates, plain] = [
      packageModuleName("common", graph),
      packageModuleName("dates", graph),
      packageModuleName("plain", graph),
    ];
    // As the package builder makes them: each entry's module re-exports
    // what the App takes from its package's module, its whole as `"*"`.
    const bundled = {
      graphHash: graph,
      modules: {
        common:
          'export{"double" as "double","*" as "*","default" as "default"}from"./~PCOMMON.js";',
        dates: 'export{"format" as "format","*" as "*"}from"./~PDATES.js";',
        plain: 'export{"format" as "format"}from"./~PPLAIN.js";',
      },
      chunks: {},
      aliases: {},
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
        new Set([common, dates, plain]),
        kit,
        imported,
        bundled
      );

    const thrown = (code: string): string | undefined => {
      try {
        rewrite(code);
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    expect({
      named: rewrite(
        'import maths,{double}from"common";import{format}from"dates";'
      ),
      whole: rewrite(
        'import maths,*as all from"common";import*as d from"dates";'
      ),
      loaded: rewrite('const m=import("common");const d=import("dates");'),
      reexported: rewrite('export{"*" as all}from"common";'),
      refused: [
        'import*as p from"plain";',
        'const p=import("plain");',
        'import{formatt}from"dates";',
        'import d from"dates";',
        'export*from"common";',
      ].map(thrown),
    }).toStrictEqual({
      named: `import maths,{double}from${JSON.stringify(common)};import{format}from${JSON.stringify(dates)};`,
      whole: `import{"default" as maths,"*" as all}from${JSON.stringify(common)};import{"*" as d}from${JSON.stringify(dates)};`,
      loaded: `const m=import(${JSON.stringify(common)}).then((m)=>m["*"]);const d=import(${JSON.stringify(dates)}).then((m)=>m["*"]);`,
      reexported: `export{"*" as all}from${JSON.stringify(common)};`,
      refused: [
        `"plain" doesn't export "*": import only what it exports, and check the name's spelling and case.`,
        `"plain" doesn't export "*": import only what it exports, and check the name's spelling and case.`,
        `"dates" doesn't export "formatt": import only what it exports, and check the name's spelling and case.`,
        `"dates" has no default export: import its names instead, as import { name } from "dates".`,
        `export * can't re-export "common": an npm package's module gives only the names the App takes of it. Re-export each name instead, as export { name } from "common".`,
      ],
    });
  });
});

describe("why an approved package's entry can't build", () => {
  it("says a size refusal in core's own sentence, as it is, and quotes anything else the builder said as the builder's", () => {
    const bundled = {
      graphHash: "c".repeat(64),
      modules: {},
      chunks: {},
      aliases: {},
      refused: {
        grid: [tooLargeSentence("grid")],
        chart: ["chart imports fs, which a page doesn't have."],
      },
    };

    expect({
      grid: packageRefusal(bundled, "grid", "in a page"),
      chart: packageRefusal(bundled, "chart", "in a page"),
    }).toStrictEqual({
      grid: "grid is too large to use in an App. Choose a smaller package, or one that does less.",
      chart:
        '"chart" is approved, but it can\'t run in a page. The package builder said: "chart imports fs, which a page doesn\'t have."',
    });
  });
});
