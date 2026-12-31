/**
 * How App code is linted and formatted, wherever it is: Ultracite's oxlint
 * presets as the repo extends them (`core`, `react`, `tanstack` and
 * `vitest`), with the pages' own rules on pages and their components
 * (src/page-rules.ts), and its oxfmt config, as Grasp's isolate runs them (src/ultracite.ts, with
 * oxlint and oxfmt compiled to WebAssembly) and as an exported App's own
 * oxlint and oxfmt read them (scripts/package-definition/package-definition-lib.ts). Worked
 * out once, when the compiler is built, into `#ultracite-config`: the
 * isolate only reads it.
 */
import oxfmt from "ultracite/oxfmt";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";
import tanstack from "ultracite/oxlint/tanstack";
import vitest from "ultracite/oxlint/vitest";

import { pageRules } from "./src/page-rules.ts";

/**
 * Ultracite's oxlint presets App code is held to, by name, in the order
 * the repo's config extends them: a later preset's level wins (`tanstack`
 * turns `sort-keys` off: TanStack's option objects, as App pages' routes,
 * are in the order their types are inferred in). An exported App's
 * oxlint extends the same.
 */
export const ultracitePresets = { core, react, tanstack, vitest } as const;

/**
 * The presets' rules App code isn't held to, in Grasp or an export: they
 * read the App's other files (the module graph oxlint builds from disk),
 * and the isolate lints a file at a time with no file system, so they
 * would find in an export what Grasp never does. Until oxc.wasm is handed
 * the App's other files.
 */
export const leftOut = [
  "import/default",
  "import/namespace",
  "import/no-cycle",
  "import/no-named-as-default",
  "import/no-named-as-default-member",
  "import/no-self-import",
  "oxc/no-barrel-file",
] as const;

type Levels = Readonly<Record<string, unknown>>;

/** An `.oxlintrc.json` with no `extends`, as the isolate's oxlint reads it. */
interface LintConfig {
  plugins: string[];
  env: Levels;
  rules: Levels;
  overrides: { files: string[]; plugins?: string[]; rules: Levels }[];
}

/** `levels` as one, a later one's over an earlier one's. */
const merged = (levels: (Levels | undefined)[]): Levels =>
  Object.fromEntries(levels.flatMap((each) => Object.entries(each ?? {})));

/**
 * Where the pages' own rules apply: a page and every other file of the
 * App's front end (`src/`), by its path from `root`.
 */
export const pageOverride = (root = "") => ({
  files: [`${root}src/**/*.ts`, `${root}src/**/*.tsx`],
  rules: pageRules,
});

const standaloneExpect = "vitest/no-standalone-expect";

/** The `vitest` preset's override: its rules, on its test files. */
const vitestOverride = () => {
  const override = vitest.overrides?.find(({ rules }) =>
    Object.hasOwn(rules ?? {}, standaloneExpect)
  );
  if (override === undefined) {
    throw new Error(`Ultracite's vitest preset has no ${standaloneExpect}`);
  }
  return override;
};

/**
 * The SDK's test blocks, by name: the functions an App test gives
 * `appTest` (@grasp-os/sdk/app/testing) are where its `expect`s belong, as a
 * function given vitest's `it` is.
 */
const sdkTestBlocks = ["appTest"] as const;

/**
 * Ultracite's `vitest/no-standalone-expect` on the `vitest` preset's test
 * files, at the preset's level, told the SDK's test blocks are test blocks
 * (the rule's `additionalTestBlockFunctions`): an App test written as the
 * docs show passes, an `expect` outside any block still doesn't. After the
 * presets' overrides, as an override's rules replace an earlier one's.
 */
export const sdkTestOverride = () => {
  const { files, rules } = vitestOverride();
  return {
    files: [...files],
    plugins: ["vitest"],
    rules: {
      [standaloneExpect]: [
        rules?.[standaloneExpect],
        { additionalTestBlockFunctions: [...sdkTestBlocks] },
      ],
    },
  };
};

/**
 * The presets as one config, merged as oxlint merges what a config
 * extends: plugins added, a later level over an earlier one, overrides in
 * order, then the SDK's test blocks (`sdkTestOverride`) and the pages'
 * own rules (`pageOverride`); less `leftOut`, and
 * the presets' `ignorePatterns`, which pick files (Grasp picks what it
 * lints itself: apps/drafts/check-builds.ts `lintedFiles`). Only the overrides
 * for TypeScript: Astro's pages have their own.
 */
const ultraciteLint = (): LintConfig => {
  const presets = Object.values(ultracitePresets);
  return {
    plugins: [...new Set(presets.flatMap((preset) => preset.plugins ?? []))],
    env: merged(presets.map((preset) => preset.env)),
    rules: merged([
      ...presets.map((preset) => preset.rules),
      Object.fromEntries(leftOut.map((rule) => [rule, "off"])),
    ]),
    overrides: [
      ...presets
        .flatMap((preset) => preset.overrides ?? [])
        .filter(({ files }) => files.some((glob) => glob.includes("ts")))
        .map(({ files, plugins, rules }) => ({
          files: [...files],
          ...(plugins === undefined ? {} : { plugins: [...plugins] }),
          rules: { ...rules },
        })),
      sdkTestOverride(),
      pageOverride(),
    ],
  };
};

/**
 * Ultracite's oxfmt config as App code is formatted with, less what has
 * no part in it or needs oxfmt's JavaScript host, which the isolate's
 * oxfmt doesn't have: the files it picks (`ignorePatterns`), package.json
 * and Markdown (`sortPackageJson`, `proseWrap`), Tailwind's class sorter
 * (`sortTailwindcss`, Prettier's plugin), and a template's CSS, GraphQL or
 * HTML (`embeddedLanguageFormatting`), which stays as written.
 */
export const ultraciteFormat = (): Record<string, unknown> => {
  const {
    ignorePatterns: _files,
    sortPackageJson: _packageJson,
    proseWrap: _markdown,
    sortTailwindcss: _tailwind,
    ...format
  } = oxfmt;
  return { ...format, embeddedLanguageFormatting: "off" };
};

/** What `#ultracite-config` holds: both, as the isolate configures oxc with them. */
export interface UltraciteConfig {
  lint: LintConfig;
  format: Record<string, unknown>;
}

export const ultraciteConfig = (): UltraciteConfig => ({
  lint: ultraciteLint(),
  format: ultraciteFormat(),
});
