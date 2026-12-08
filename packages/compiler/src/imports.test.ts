import {
  tooLargeSentence,
  tooLargeTogetherSentence,
} from "@grasp-os/shared/packages";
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

  it("hold an approved package's imports to what its built module exports, a CommonJS package's namespace and import() taken from its whole", () => {
    const graph = "b".repeat(64);
    const [common, dates, starred] = [
      packageModuleName("common", graph),
      packageModuleName("dates", graph),
      packageModuleName("starred", graph),
    ];
    // As the package builder makes them: a CommonJS entry's names read off
    // its exports, its whole Vite's namespace of it; an ES module's names.
    const bundled = {
      graphHash: graph,
      modules: {
        common:
          'const e=1;const w={};export{e as double,w as "*",e as default};',
        dates: "const f=1;export{f as format};",
        // An ES module that calls one of its names "*": no namespace.
        starred: 'const value=1;export{value,value as "*"};',
      },
      chunks: {},
      refused: {},
      commonJs: new Set(["common"]),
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
    const bundled = {
      graphHash: "c".repeat(64),
      modules: {},
      chunks: {},
      refused: {
        grid: [tooLargeTogetherSentence(["grid", "charts"])],
        dates: [tooLargeSentence("dates")],
        chart: ["chart imports fs, which a page doesn't have."],
      },
      commonJs: new Set<string>(),
    };

    expect({
      grid: packageRefusal(bundled, "grid", "in a page"),
      dates: packageRefusal(bundled, "dates", "in a page"),
      chart: packageRefusal(bundled, "chart", "in a page"),
    }).toStrictEqual({
      grid: "The App's packages are too large together for an App right now. The largest are grid, charts. Choose a smaller package, or one that does less.",
      dates:
        "dates is too large for an App right now. Choose a smaller package, or one that does less.",
      chart:
        '"chart" is approved, but it can\'t run in a page. The package builder said: "chart imports fs, which a page doesn\'t have."',
    });
  });
});
