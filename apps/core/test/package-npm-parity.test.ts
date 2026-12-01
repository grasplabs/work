import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { createApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import parity from "./fixtures/npm-parity.json" with { type: "json" };
import { daysAgo, plain, publish } from "./npm.ts";
import { person } from "./sealed-apps.ts";
import { uniqueLetters } from "./sign-in.ts";

// Resolving as npm resolves, against npm's own answers: registry
// snapshots, each with the graph npm 11 (Arborist 10, `--force`, optional
// packages left out) resolved it to, recorded without the network. The
// real requests are trimmed to the versions any range in them picks; the
// random graphs are those an earlier resolver answered differently. npm
// may give copies of one version different links; the lock holds one set
// per version, one npm gave, and says so in a finding.

const rangesSchema = z.record(z.string(), z.string());

/** A registry snapshot, a request on it, and the graph npm resolved it to. */
const snapshotSchema = z.strictObject({
  id: z.string(),
  request: rangesSchema,
  registry: z.record(
    z.string(),
    z.strictObject({
      latest: z.string().nullable(),
      versions: z.record(
        z.string(),
        z.strictObject({
          dependencies: rangesSchema.optional(),
          peerDependencies: rangesSchema.optional(),
          optionalPeers: z.array(z.string()).optional(),
          optionalDependencies: rangesSchema.optional(),
          deprecated: z.literal(true).optional(),
          /** Published less than three days before resolving. */
          tooNew: z.literal(true).optional(),
        })
      ),
    })
  ),
  npm: z.strictObject({
    /** The version each of the App's own edges got. */
    direct: rangesSchema,
    /** Each `name@version` npm installs, with each set of links its copies got. */
    packages: z.record(z.string(), z.array(rangesSchema).min(1)),
  }),
});
type Snapshot = z.infer<typeof snapshotSchema>;

const { real, random } = z
  .strictObject({
    real: z.array(snapshotSchema),
    random: z.array(snapshotSchema),
  })
  .parse(parity);

/**
 * `snapshot` published under names of this run, its order kept: each
 * name's own part prefixed alike, so names sort as they did.
 */
const published = async ({ registry }: Snapshot) => {
  const tag = uniqueLetters();
  const ours = (name: string): string =>
    name.startsWith("@") ? name.replace("/", `/${tag}-`) : `${tag}-${name}`;
  const renamed = (ranges: Record<string, string> = {}) =>
    Object.fromEntries(
      Object.entries(ranges).map(([name, range]) => [ours(name), range])
    );
  await Promise.all(
    Object.entries(registry).flatMap(([name, { latest, versions }]) =>
      Object.entries(versions).map(async ([version, release]) => {
        await publish({
          ...plain(ours(name), version, {
            dependencies: renamed(release.dependencies),
            peerDependencies: renamed(release.peerDependencies),
            peerDependenciesMeta: Object.fromEntries(
              (release.optionalPeers ?? []).map((peer) => [
                ours(peer),
                { optional: true },
              ])
            ),
            optionalDependencies: renamed(release.optionalDependencies),
            ...(release.deprecated === true ? { deprecated: "Unkept." } : {}),
          }),
          ...(release.tooNew === true ? { publishedAt: daysAgo(1) } : {}),
          // Only the version `latest` names is published under it.
          tag: version === latest ? "latest" : "older",
        });
      })
    )
  );
  const theirs = (name: string): string => name.replace(`${tag}-`, "");
  return { theirs, renamed };
};

/** What `by` gets for each snapshot, as npm writes it. */
/** What `by` gets for each snapshot, named as the snapshot names it. */
const resolved = async (by: Acting, snapshots: readonly Snapshot[]) => {
  const { id: app } = await createApp(env, by, {
    name: `p-${uniqueLetters()}`,
  });
  const graphs: Record<string, unknown> = {};
  for (const snapshot of snapshots) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const { theirs, renamed } = await published(snapshot);
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const { lock, findings } = await resolveDependencies(env, by, {
      app,
      purpose: "Use what the snapshot asks for.",
      dependencies: Object.entries(renamed(snapshot.request)).map(
        ([name, range]) => ({ name, range })
      ),
    });
    const named = (links: Record<string, string>): Record<string, string> =>
      Object.fromEntries(
        Object.entries(links)
          .map(([name, version]): [string, string] => [theirs(name), version])
          .toSorted(([a], [b]) => Number(a > b) - Number(a < b))
      );
    graphs[snapshot.id] = {
      direct: named(lock.direct),
      packages: Object.fromEntries(
        Object.values(lock.packages).map(({ name, version, dependencies }) => [
          `${theirs(name)}@${version}`,
          named(dependencies),
        ])
      ),
      differing: findings
        .filter(({ kind }) => kind === "links")
        .map(({ package: { name, version } }) => `${theirs(name)}@${version}`)
        .toSorted(),
    };
  }
  return graphs;
};

/**
 * npm's answer as the lock can hold it: for each version the links of
 * the copy the lock has when npm gave it, else npm's first; and each
 * version npm linked differently in its copies named.
 */
const expected = (
  snapshots: readonly Snapshot[],
  graphs: Record<string, unknown>
) =>
  Object.fromEntries(
    snapshots.map(({ id, npm }) => {
      const ours = z
        .object({ packages: z.record(z.string(), rangesSchema) })
        .safeParse(graphs[id]);
      const packages = ours.success ? ours.data.packages : {};
      return [
        id,
        {
          direct: npm.direct,
          packages: Object.fromEntries(
            Object.entries(npm.packages).map(([key, [first, ...others]]) => [
              key,
              [first, ...others].find(
                (links) =>
                  JSON.stringify(links) === JSON.stringify(packages[key])
              ) ?? first,
            ])
          ),
          differing: Object.entries(npm.packages)
            .filter(([, sets]) => sets.length > 1)
            .map(([key]) => key)
            .toSorted(),
        },
      ];
    })
  );

describe("resolving as npm does", () => {
  it("resolves real requests to npm's graph: MUI with Emotion, CodeMirror, AG Grid, `*` and a prerelease range", async () => {
    const builder = await person("builder");

    const graphs = await resolved(builder, real);

    expect(graphs).toStrictEqual(expected(real, graphs));
  });

  it("resolves random graphs to npm's graph: peers beside the package that asks, a replaced copy's own dropped, a `latest` too new passed over, `*` and prerelease tags", async () => {
    const builder = await person("builder");

    const graphs = await resolved(builder, random);

    expect(graphs).toStrictEqual(expected(random, graphs));
  });
});
