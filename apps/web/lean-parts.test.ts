import { describe, expect, it } from "vite-plus/test";

import { leanModules, stylesheetPart } from "./lean-parts.ts";

// The stylesheet in two parts. What every page paints first, which
// index.html links: every rule written by hand, fonts and layers among
// them. Then the rules Tailwind's utilities layer and StyleX generated for
// class names. A lean page keeps the rules its modules name and the
// keyframes they reference. The whole keeps every one. Each part
// keeps the whole's order, so loaded one after the other they win as the
// whole alone.

const whole = [
  "@layer base,utilities;",
  "@font-face{font-family:Geist;src:url(geist.woff2)}",
  "@layer base{html{color:red}}",
  ".painted-field{color:blue}",
  ".dark .painted-field{color:green}",
  "@media (prefers-reduced-motion:reduce){.calm{transition:none}}",
  "@layer utilities{.flex{display:flex}.grid{display:grid}",
  "@media (width>=40rem){.sm\\:grid{display:grid}.sm\\:flex{display:flex}}}",
  "@keyframes xk1abcd{0%{opacity:0}}",
  '@property --x5abcde{syntax:"*";inherits:false}',
  ".x1abcde{margin:0}",
  ".x6uvwxy:where(.x-default-marker:hover *){color:red}",
  ".x2fghij:not(#\\#){padding:0}",
  ".x3klmno:hover{color:red}",
  "@media (prefers-reduced-motion:reduce){.x4pqrst{transition:none}}",
].join("");

describe("the stylesheet's parts", () => {
  it("paints first with every rule written by hand, in order", () => {
    expect(stylesheetPart(whole, { hand: true, used: new Set() })).toBe(
      [
        // The layers' order said by their first blocks, as Lightning CSS
        // writes it, and the font after them, which no order changes.
        "@layer base{html{color:red}}",
        "@layer utilities;",
        "@font-face{font-family:Geist;src:url(geist.woff2)}",
        ".painted-field{color:#00f}",
        ".dark .painted-field{color:green}",
        "@media (prefers-reduced-motion:reduce){.calm{transition:none}}",
      ].join("")
    );
  });

  it("keeps the generated rules a lean page's classes name, in order", () => {
    expect(
      stylesheetPart(whole, {
        used: new Set(["flex", "sm:grid", "x2fghij", "x3klmno"]),
      })
    ).toBe(
      [
        "@layer base;",
        "@layer utilities{.flex{display:flex}",
        "@media (width>=40rem){.sm\\:grid{display:grid}}}",
        '@property --x5abcde{syntax:"*";inherits:false}',
        ".x2fghij:not(#\\#){padding:0}",
        ".x3klmno:hover{color:red}",
      ].join("")
    );
  });

  it("keeps only the keyframes the page uses, including names inside a shorthand and a media query", () => {
    const css = [
      "@keyframes draw{to{opacity:1}}",
      "@keyframes build{to{opacity:1}}",
      ".x1abcde{animation-name:draw}",
      ".x2fghij{animation:3s build}",
      "@media (width>=40rem){.x1abcde{animation:1s slide,2s fade}}",
      "@keyframes slide{to{opacity:0}}",
      "@keyframes fade{to{opacity:0}}",
    ].join("");
    const part = stylesheetPart(css, { used: new Set(["x1abcde"]) });
    expect(part.match(/@keyframes [a-z]+/gu)).toStrictEqual([
      "@keyframes draw",
      "@keyframes slide",
      "@keyframes fade",
    ]);
  });

  it("keeps a generated rule only where a selector names used classes alone", () => {
    const rules = [
      ".x1abcde.x2fghij{margin:0}",
      ".x1abcde .x3klmno,.x4pqrst{padding:0}",
      ".x1abcde:where(.x-default-marker:hover *){color:red}",
    ].join("");
    expect(
      stylesheetPart(rules, { used: new Set(["x1abcde", "x4pqrst"]) })
    ).toBe(".x1abcde .x3klmno,.x4pqrst{padding:0}");
  });

  it("paints first with the hand-written rules and those of what index.html draws, in one part", () => {
    expect(
      stylesheetPart(whole, {
        hand: true,
        used: new Set(["x2fghij"]),
        animations: false,
      })
    ).toBe(
      [
        "@layer base{html{color:red}}",
        "@layer utilities;",
        "@font-face{font-family:Geist;src:url(geist.woff2)}",
        ".painted-field{color:#00f}",
        ".dark .painted-field{color:green}",
        "@media (prefers-reduced-motion:reduce){.calm{transition:none}}",
        ".x2fghij:not(#\\#){padding:0}",
      ].join("")
    );
  });

  it("refuses a rule written by hand after a generated one", () => {
    expect(() =>
      stylesheetPart(".x1abcde{margin:0}.painted-field{color:blue}", {
        hand: true,
      })
    ).toThrow("a rule written by hand follows a generated one");
  });

  it("keeps every generated rule in the whole", () => {
    expect(stylesheetPart(whole, {})).toBe(
      [
        "@layer base;",
        "@layer utilities{.flex{display:flex}.grid{display:grid}",
        "@media (width>=40rem){.sm\\:grid{display:grid}.sm\\:flex{display:flex}}}",
        "@keyframes xk1abcd{0%{opacity:0}}",
        '@property --x5abcde{syntax:"*";inherits:false}',
        ".x1abcde{margin:0}",
        // StyleX's rule for a part that follows its marked ancestor.
        ".x6uvwxy:where(.x-default-marker:hover *){color:red}",
        ".x2fghij:not(#\\#){padding:0}",
        ".x3klmno:hover{color:red}",
        "@media (prefers-reduced-motion:reduce){.x4pqrst{transition:none}}",
      ].join("")
    );
  });
});

// The modules each lean page can run, from a build's graph: index.html's
// main.tsx, the route tree main.tsx loads for the page and the page's own
// route, with what they import; never the other route tree, another
// route's page or a catalog.
describe("a lean page's modules", () => {
  const src = "/app/src";
  const imports: Record<string, { stat?: string[]; dyn?: string[] }> = {
    "/app/index.html": { stat: [`${src}/main.tsx`] },
    [`${src}/main.tsx`]: {
      stat: [`${src}/i18n.ts`],
      dyn: [`${src}/interview-routes.tsx`, `${src}/app-routes.tsx`],
    },
    [`${src}/i18n.ts`]: {
      dyn: [`${src}/locales/en/messages.po`, "\0lean-catalog:setup:en.lean"],
    },
    [`${src}/interview-routes.tsx`]: { stat: [`${src}/interview/route.tsx`] },
    // A route of its own tree, made in code: nothing split off it.
    [`${src}/interview/route.tsx`]: { stat: [`${src}/interview/talk.tsx`] },
    [`${src}/interview/talk.tsx`]: { dyn: [`${src}/interview/audio.ts`] },
    [`${src}/interview/audio.ts`]: {},
    [`${src}/app-routes.tsx`]: { stat: [`${src}/routeTree.gen.ts`] },
    [`${src}/routeTree.gen.ts`]: {
      stat: [`${src}/routes/setup.tsx`, `${src}/routes/inbox.tsx`],
    },
    [`${src}/routes/setup.tsx`]: {
      dyn: [`${src}/routes/setup.tsx?tsr-split=component`],
    },
    [`${src}/routes/setup.tsx?tsr-split=component`]: {},
    [`${src}/routes/inbox.tsx`]: {
      dyn: [`${src}/routes/inbox.tsx?tsr-split=component`],
    },
    [`${src}/routes/inbox.tsx?tsr-split=component`]: {},
  };
  const graph = {
    getModuleIds: () => Object.keys(imports),
    getModuleInfo: (id: string) => {
      const found = imports[id];
      return found === undefined
        ? undefined
        : {
            // As in the build, where the app's routes are an entry too.
            isEntry: id === "/app/index.html" || id === `${src}/app-routes.tsx`,
            importedIds: found.stat ?? [],
            dynamicallyImportedIds: found.dyn ?? [],
          };
    },
  };
  const own = (page: "interview" | "setup"): string[] =>
    [...leanModules(graph, src, page)]
      .filter((id) => id.startsWith(src))
      .map((id) => id.slice(src.length + 1))
      .toSorted();

  it("holds the interview's and nothing of the app's route tree", () => {
    expect(own("interview")).toStrictEqual([
      "i18n.ts",
      "interview-routes.tsx",
      "interview/audio.ts",
      "interview/route.tsx",
      "interview/talk.tsx",
      "main.tsx",
    ]);
  });

  it("holds the setup's, and no other route's page", () => {
    expect(own("setup")).toStrictEqual([
      "app-routes.tsx",
      "i18n.ts",
      "main.tsx",
      "routeTree.gen.ts",
      "routes/inbox.tsx",
      "routes/setup.tsx",
      "routes/setup.tsx?tsr-split=component",
    ]);
  });
});
