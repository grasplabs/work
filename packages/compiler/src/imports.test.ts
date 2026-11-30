import { describe, expect, it } from "vite-plus/test";

import { oxcWasmModule } from "../oxc-wasm/wasm.ts";
import { rewriteImports, rewritePackageImports } from "./imports.ts";
import { kitModuleName, packageModuleName } from "./kit.ts";
import type { BundledPackages, Kit } from "./kit.ts";
import { startOxc } from "./oxc.ts";

startOxc(await oxcWasmModule());

/** A kit that provides recharts and a platform package, as the release's does (build.ts). */
const kit: Kit = {
  imports: ["react", "recharts"],
  packages: ["lucide-react"],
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

  it("take a platform package from the module core built of it for the App, before an approved copy, held to what that exports", () => {
    const graph = "c".repeat(64);
    const [platform, approvedCopy] = [
      packageModuleName("lucide-react"),
      packageModuleName("lucide-react", graph),
    ];
    // As core hands it over: built from the release's copy, not the graph.
    const bundled: BundledPackages = {
      graphHash: graph,
      modules: {
        "lucide-react":
          'import{"dist/esm/createLucideIcon.mjs#default" as c}from"lucide-react";const i=c({});export{i as InboxIcon,i as Inbox};',
      },
      refused: {},
      commonJs: new Set(),
      platform: new Set(["lucide-react"]),
    };
    const imported = { app: new Set<string>(), kit: new Set<string>() };
    const rewrite = (code: string): string =>
      rewriteImports(
        code,
        "src/routes/index.tsx",
        new Set([platform, approvedCopy]),
        kit,
        imported,
        bundled
      );

    const code = rewrite(
      'import { InboxIcon as Mail } from "lucide-react";\nexport { Inbox } from "lucide-react";\nexport const icons = [Mail];\n'
    );

    expect({
      code,
      app: [...imported.app],
      kit: [...imported.kit],
    }).toStrictEqual({
      code: `import { InboxIcon as Mail } from ${JSON.stringify(platform)};\nexport { Inbox } from ${JSON.stringify(platform)};\nexport const icons = [Mail];\n`,
      app: [platform],
      kit: [],
    });
    expect(() =>
      rewrite(
        'import { InboxIcn } from "lucide-react";\nexport const icon = InboxIcn;\n'
      )
    ).toThrow(
      '"lucide-react" doesn\'t export "InboxIcn": import only what it exports, and check the name\'s spelling and case.'
    );
  });

  it("point a package's module at the kit's React and its module of a platform package alone, never at the kit's other modules", () => {
    const withModules: Kit = {
      ...kit,
      moduleImports: {
        [kitModuleName("react")]: ["kit~react.js"],
        [kitModuleName("lucide-react")]: ["kit~base.js"],
        [kitModuleName("recharts")]: ["kit~chart.js"],
      },
    };
    const imported = { app: new Set<string>(), kit: new Set<string>() };

    const code = rewritePackageImports(
      'import { useState } from "react";\nimport { "dist/esm/Icon.mjs#default" as Icon } from "lucide-react";\nexport const use = [useState, Icon];\n',
      withModules,
      imported
    );

    expect({ code, kit: [...imported.kit] }).toStrictEqual({
      code: `import { useState } from ${JSON.stringify(kitModuleName("react"))};\nimport { "dist/esm/Icon.mjs#default" as Icon } from ${JSON.stringify(kitModuleName("lucide-react"))};\nexport const use = [useState, Icon];\n`,
      kit: [kitModuleName("react"), kitModuleName("lucide-react")],
    });
    expect(() =>
      rewritePackageImports(
        'import { Bar } from "recharts";\nexport const Chart = Bar;\n',
        withModules,
        imported
      )
    ).toThrow("A package imports recharts, which neither it nor the kit has.");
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
      refused: {},
      commonJs: new Set(["common"]),
      platform: new Set<string>(),
    };
    const imported = {
      app: new Set<string>(),
      kit: new Set<string>(),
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
