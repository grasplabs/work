/**
 * Core's package builder in its tests: the real builder, in Node
 * (test/package-builder-service.ts), behind `PACKAGE_BUILDER`, and what a
 * test sets of it through `PACKAGE_BUILDER_CONTROL`, for this runtime
 * alone. Each test file starts with it as it is (start-each-file.ts).
 */
import { onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { testBinding } from "./test-env.ts";

/** What a test may set of the builder: each kept until set again, `null` undoing it. */
export interface BuilderControls {
  /** The version it answers (`GET /version`), and its answers name. */
  version?: string;
  /** `GET /version` answered with this status, nothing readable: the gateway without one (503). */
  versionStatus?: number | null;
  /** Each build answered with this, instead of building: a refusal, or 503 or 429; a string body as it is. */
  build?: { status: number; body: unknown } | null;
  /** Each types request answered with this, instead of gathering them; a string body as it is. */
  typesAnswer?: { status: number; body: unknown } | null;
  /** The version its answers name, other than the one `GET /version` says: a deploy in between. */
  madeBy?: string | null;
  /** Each build held until this is set false again. */
  hold?: boolean;
  /** Each types request held until this is set false again. */
  holdTypes?: boolean;
  /** Each ask of its version held until this is set false again. */
  holdVersions?: boolean;
  /** Each answer the builder makes (200) cut this many bytes into its files, past its manifest's line, its stream failing there: the builder gone midway. */
  cutAt?: number | null;
  /** Each build answered with a page bundle of this many bytes in all: two halves and an entry importing both, which exports their `size`. */
  large?: { bytes: number } | null;
}

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

const control = (): Fetcher => {
  const binding = testBinding("PACKAGE_BUILDER_CONTROL");
  if (!isFetcher(binding)) {
    throw new TypeError("Expected the builder's controls");
  }
  return binding;
};

const controlUrl = "https://package-builder-control.test/";

/** The builder as it is: no control set, nothing counted, nothing held. */
export const resetBuilder = async (): Promise<void> => {
  await control().fetch(controlUrl, { method: "DELETE" });
};

/** Sets `controls` of the builder, until the test ends, however it ends. */
export const setBuilder = async (controls: BuilderControls): Promise<void> => {
  onTestFinished(resetBuilder);
  await control().fetch(controlUrl, {
    method: "POST",
    body: JSON.stringify(controls),
  });
};

/**
 * How many builds, types and versions the builder was asked for since it was reset,
 * and of them those that asked for entry `entry` (`entryBuilds`) and
 * those of an App depending on package `entry` (`entryTypes`), once it holds
 * `held` builds, `heldTypes` types requests and `heldVersions` asks of
 * its version, and was asked its version `asked` times; or until `signal`
 * gives up on it.
 */
export const builderAsked = async ({
  held = 0,
  heldTypes = 0,
  heldVersions = 0,
  asked = 0,
  entry = "",
  signal,
}: {
  held?: number;
  heldTypes?: number;
  heldVersions?: number;
  asked?: number;
  entry?: string;
  signal?: AbortSignal;
} = {}): Promise<{
  builds: number;
  types: number;
  versions: number;
  entryBuilds: number;
  entryTypes: number;
}> => {
  const answer = await control().fetch(
    `${controlUrl}?${new URLSearchParams({ held: String(held), heldTypes: String(heldTypes), heldVersions: String(heldVersions), asked: String(asked), entry }).toString()}`,
    { signal }
  );
  return z
    .object({
      builds: z.number(),
      types: z.number(),
      versions: z.number(),
      entryBuilds: z.number(),
      entryTypes: z.number(),
    })
    .parse(await answer.json());
};

/**
 * `run`, with each package build held until it lets them go: `reached`
 * once one is held, `release` to let it and the next go.
 */
export const withBuilderHeld = async <T>(
  run: (held: {
    reached: () => Promise<void>;
    release: () => Promise<void>;
  }) => Promise<T>
): Promise<T> => {
  await setBuilder({ hold: true });
  try {
    return await run({
      reached: async () => {
        await builderAsked({ held: 1 });
      },
      release: async () => {
        await setBuilder({ hold: false });
      },
    });
  } finally {
    await setBuilder({ hold: false });
  }
};
