import { isRetryableCode } from "@grasp-os/shared/functions";
import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { Role } from "@grasp-os/shared/roles";
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import type { Acting } from "../src/auth/identity.ts";
import { sweepReleases } from "../src/release-retention.ts";
import { sandboxCpuHeader } from "../src/sandbox-headers.ts";
import { loadRunVersion, loadWorkflowBuild } from "../src/workflow-builds.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { versionContract, workflowSource } from "../src/workflow-versions.ts";
import { lostAnswerDb, racingDb } from "./apps.ts";
import { recordedQueries } from "./query-plans.ts";
import { artifactKey } from "./sealed-apps.ts";
import { outcome, refusal, unique } from "./sign-in.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Compiling JSON workflows into SDK TypeScript and sealed JavaScript
// (workflow-builds.ts, @grasp-os/workflow-schema's generate.ts), from the
// threat model: definition text never becomes code, the code imports the
// SDK alone, the same program always has the same identity, a build is
// what its version names or nothing, and what the generator doesn't lower
// is said, never approximated.

/** A builder of the organization, as their session has them. */
const builder = async (role: Role = "builder"): Promise<Acting> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return { userId, role, teams: [], staff: false };
};

const objectSchema = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/**
 * A workflow/1 definition running `steps`, ending with `status`: a
 * plain parameter `greeting` and a sensitive one, `token`.
 */
const definitionOf = (status: unknown, steps: unknown[] = [idleStep]): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ who: { kind: "string" } }),
    returns: objectSchema({ status: { kind: "string" } }),
    result: { status },
    params: {
      greeting: {
        label: "Greeting",
        type: { kind: "string", default: "Hello" },
        sensitive: false,
      },
      token: { label: "Token", type: { kind: "string" } },
    },
    steps,
  });

/** A new workflow of `by`'s, published once from `definition`. */
const published = async (by: Acting, definition: string) => {
  const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
  const version = await publishDefinition(env, by, workflow.id, definition);
  return { workflow, version };
};

/** A step `finish` that ends at once, titled `title` if given. */
const finish = (title?: string) => ({
  id: "finish",
  ...(title === undefined ? {} : { title }),
  type: "raise",
  if: { $expr: 'args.who === ""' },
  error: { code: "test.nameless", message: "Failed." },
});

/** A publication refused for `code`, at the output's status. */
const refused = (code: string) => ({
  code: "workflow.definition_invalid",
  details: {
    problems: [{ code, pointer: "/result/status/$expr" }],
  },
});

const versionManifest = z.object({
  build: z.object({
    artifacts: z
      .array(
        z.object({ path: z.string(), sha256: z.string(), bytes: z.number() })
      )
      .optional(),
  }),
});

/** The artifacts version `version` of workflow `id` seals, as stored. */
const sealedArtifacts = async (id: string, version: number) => {
  const row = await env.DB.prepare(
    "SELECT manifest FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = ?"
  )
    .bind(id, version)
    .first<{ manifest: string }>();
  const { build } = versionManifest.parse(JSON.parse(row?.manifest ?? "{}"));
  return build.artifacts ?? [];
};

const generatedPath = ".grasp/workflow.ts";

/** The modules generated code imports. */
const importPattern = /from "(?<module>[^"]+)"/gu;

/** A version's executable identity; empty for one that isn't executable. */
const identityOf = (version: WorkflowResourceVersion): string =>
  version.build?.hash ?? "";

/** U+2028 and U+2029, which end a line in source but not in a string. */
const lineSeparators = String.fromCodePoint(0x20_28, 0x20_29);

/**
 * Core, with the compiler's isolate as it is when a build takes too long,
 * or its CPU runs out (`build`): the outside system here. Each target core
 * asks it to build goes to `targets`.
 */
const compilerThat = (build: () => Promise<never>, targets: string[]): Env => {
  const compiler = {
    getEntrypoint: () => ({
      build: async (target: string) => {
        targets.push(target);
        return await build();
      },
    }),
  };
  // SAFETY: only what the compiler's start reads of a Loader.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const loader = { get: () => compiler, load: () => compiler } as never;
  return { ...env, BUILD_WAIT_MS: "50", LOADER: loader };
};

/**
 * Core, with the type checker's isolate answering as `check` does: the
 * outside system here, as in `compilerThat`.
 */
const checkerThat = (check: () => Promise<unknown>): Env => {
  const checker = { getEntrypoint: () => ({ check }) };
  // SAFETY: only what the type checker's start reads of a Loader.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const loader = { get: () => checker, load: () => checker } as never;
  return { ...env, BUILD_WAIT_MS: "50", LOADER: loader };
};

/**
 * What workflow `id`'s versions' seals reference, by SHA-256, and how many
 * references made since `since` no version's row names: a publication that
 * didn't land gave its own back.
 */
const referencesOf = async (
  id: string,
  since: number
): Promise<{ reserved: string[]; stray: number | undefined }> => {
  const named = await env.DB.prepare(
    "SELECT DISTINCT refs.sha256 AS sha256 FROM sdk_artifact_refs AS refs JOIN workflow_resource_versions AS versions ON versions.seal_id = refs.seal WHERE versions.workflow_resource_id = ? ORDER BY refs.sha256"
  )
    .bind(id)
    .all<{ sha256: string }>();
  const stray = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM sdk_artifact_refs AS refs WHERE refs.created_at >= ? AND NOT EXISTS (SELECT 1 FROM workflow_resource_versions AS versions WHERE versions.seal_id = refs.seal)"
  )
    .bind(since)
    .first<{ n: number }>();
  return {
    reserved: named.results.map(({ sha256 }) => sha256),
    stray: stray?.n,
  };
};

const lateDefinition = () => definitionOf(`late ${unique()}`);

// A read the type check takes, unique so no earlier check answers it.
const expressionDefinition = (name: string) =>
  definitionOf({ $expr: `args.who + '${name}'` });

describe("JSON workflow builds", () => {
  it("seals SDK TypeScript that runs each step in the definition's order, and exports it", async () => {
    const by = await builder();
    const { workflow, version } = await published(
      by,
      definitionOf({ $expr: "params.greeting" }, [
        { id: "pause", type: "wait", for: "1 hour" },
        {
          id: "late",
          type: "raise",
          if: { $expr: 'args.who === ""' },
          error: { code: "test.nameless", message: "Failed." },
        },
      ])
    );
    expect(identityOf(version)).toMatch(/^[0-9a-f]{64}$/u);
    const { files } = await workflowSource(env, by, workflow.id, 1);
    const source = files[generatedPath] ?? "";
    // Real statements, one per step, in order: not the definition handed
    // to an interpreter.
    const places = ['{ step: "pause" }', 'new AppError("test.nameless"'].map(
      (statement) => source.indexOf(statement)
    );
    expect({
      inOrder: places.every(
        (place, index) => place > 0 && place > (places[index - 1] ?? 0)
      ),
      // The workflow SDK alone.
      imports: [
        ...new Set(
          [...source.matchAll(importPattern)].map(
            (match) => match.groups?.module
          )
        ),
      ],
    }).toStrictEqual({
      inOrder: true,
      imports: ["@grasp-os/sdk/workflow"],
    });
    // What runs is sealed with it: the compiled module and the SDK too.
    // The definition is kept once, in its version's row: never again
    // beside its build.
    const artifacts = await sealedArtifacts(workflow.id, 1);
    const paths = artifacts.map(({ path }) => path);
    expect(paths).toStrictEqual(
      expect.arrayContaining([generatedPath, "tasks.json"])
    );
    expect(
      paths.filter(
        (path) => path.startsWith("source/") || path === "source-map.json"
      )
    ).toStrictEqual([]);
  });

  it("writes the definition's text into the code only as literals", async () => {
    const by = await builder();
    const hostile = [
      '"); globalThis.escaped = true; ("',
      `\`\${globalThis}\` */ // \\ ${lineSeparators} </script>`,
      "{ $expr: looks like an expression, but isn't one }x",
    ];
    const { workflow, version } = await published(
      by,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        returns: objectSchema({
          status: { kind: "string" },
          [hostile[0] ?? ""]: { kind: "array", item: { kind: "string" } },
        }),
        result: { status: "done", [hostile[0] ?? ""]: hostile },
        steps: [idleStep],
      })
    );
    const { files } = await workflowSource(env, by, workflow.id, 1);
    const source = files[generatedPath] ?? "";
    expect({
      // It type-checked and compiled: nothing in it broke out of a literal.
      executable: version.build?.hash !== undefined,
      // As JSON, with U+2028 and U+2029 escaped too: raw, they would end
      // a line, as TypeScript and V8 count lines.
      literals: hostile.every((text) =>
        source.includes(
          JSON.stringify(text)
            .replaceAll("\u2028", "\\u2028")
            .replaceAll("\u2029", "\\u2029")
        )
      ),
    }).toStrictEqual({ executable: true, literals: true });
  });

  it("gives definitions that lower to the same program one executable identity", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const publish = async (steps: unknown[]) =>
      await publishDefinition(
        env,
        by,
        workflow.id,
        definitionOf({ $expr: "params.greeting" }, steps)
      );
    const first = await publish([finish()]);
    // A title changes no program.
    const relabelled = await publish([finish("Finish up")]);
    const changed = await publish([
      { ...finish(), if: { $expr: 'args.who === "nobody"' } },
    ]);
    expect(identityOf(first)).not.toBe("");
    expect(identityOf(relabelled)).toBe(identityOf(first));
    expect(identityOf(changed)).not.toBe(identityOf(first));
    // Each is still its own version, its manifest its own.
    expect(relabelled.manifestHash).not.toBe(first.manifestHash);
  });

  it("loads the pinned executable and output together and rechecks both pins on resume", async () => {
    const { workflow, version } = await published(
      await builder(),
      definitionOf("done")
    );
    const pin = {
      workflow: workflowResourceIdSchema.parse(workflow.id),
      version: 1,
      manifest: version.manifestHash,
    };
    const hash = identityOf(version);
    const contract = await versionContract(env, workflow.id, pin.version);
    const queries = await recordedQueries(async () => {
      const loaded = await loadRunVersion(env, pin, hash);
      expect(loaded.build.hash).toBe(hash);
      expect(JSON.parse(loaded.output)).toStrictEqual(contract?.returns);
    });
    expect(
      queries.filter(({ query }) =>
        query.includes("workflow_resource_versions")
      )
    ).toHaveLength(1);
    await expect(
      outcome(loadRunVersion(env, { ...pin, manifest: "different" }, hash))
    ).resolves.toBe("workflow.version_corrupt");
    await expect(outcome(loadRunVersion(env, pin, "different"))).resolves.toBe(
      "workflow.version_corrupt"
    );
  });

  it("refuses a build whose sealed bytes changed in storage", async () => {
    const by = await builder();
    const { workflow } = await published(by, definitionOf("done"));
    const artifacts = await sealedArtifacts(workflow.id, 1);
    const generated = artifacts.find(({ path }) => path === generatedPath);
    await env.FILES.put(
      await artifactKey(generated?.sha256 ?? ""),
      "export default null;"
    );
    await expect(
      outcome(workflowSource(env, by, workflow.id, 1))
    ).resolves.toBe("workflow.version_corrupt");
  });

  it("answers the next load of a build whose first load was cancelled mid-read", async () => {
    const by = await builder();
    const { workflow } = await published(by, definitionOf("done"));
    // R2 that never answers a read: as the first load's request was
    // cancelled while it read, which workerd never settles.
    const reading = Promise.withResolvers<boolean>();
    const stuck = new Proxy(env.FILES, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (property === "get") {
          return async (): Promise<never> => {
            reading.resolve(true);
            return await Promise.withResolvers<never>().promise;
          };
        }
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    const bounded = { ...env, WORKFLOW_BUILD_READ_MS: "50" };
    // Never awaited: it never answers.
    const cancelled = loadWorkflowBuild(
      { ...bounded, FILES: stuck },
      workflow.id,
      1
    );
    await reading.promise;

    const next = await Promise.race([
      loadWorkflowBuild(bounded, workflow.id, 1),
      scheduler.wait(5000).then(() => "still waiting" as const),
    ]);

    const artifacts = await sealedArtifacts(workflow.id, 1);
    const generated = artifacts.find(({ path }) => path === generatedPath);
    const sealed = await env.FILES.get(
      await artifactKey(generated?.sha256 ?? "")
    );
    expect(next === "still waiting" ? next : next.source).toBe(
      await sealed?.text()
    );
    await expect(
      Promise.race([cancelled, Promise.resolve("never answers")])
    ).resolves.toBe("never answers");
  });

  it("verifies a build anew after a load of it failed, keeping no failure", async () => {
    const by = await builder();
    const { workflow, version } = await published(by, definitionOf("done"));
    const artifacts = await sealedArtifacts(workflow.id, 1);
    const generated = artifacts.find(({ path }) => path === generatedPath);
    const key = await artifactKey(generated?.sha256 ?? "");
    const stored = await env.FILES.get(key);
    const text = (await stored?.text()) ?? "";
    await env.FILES.delete(key);
    const failed = await outcome(loadWorkflowBuild(env, workflow.id, 1));
    await env.FILES.put(key, text);

    const loaded = await loadWorkflowBuild(env, workflow.id, 1);

    expect({
      failed,
      hash: loaded.hash,
      source: loaded.source,
      modules: Object.keys(loaded.modules).length > 0,
      tasks: loaded.tasks.length,
    }).toStrictEqual({
      failed: "workflow.version_corrupt",
      hash: identityOf(version),
      source: text,
      modules: true,
      tasks: 1,
    });
  });

  it("keeps a version whose publishing batch committed though its answer was lost, through a sweep", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const lost = await outcome(
      publishDefinition(
        {
          ...env,
          DB: lostAnswerDb(/^insert into "workflow_resource_versions"/iu),
        },
        by,
        workflow.id,
        definitionOf("kept")
      )
    );
    await sweepReleases(env, new Date());
    const loaded = await outcome(loadWorkflowBuild(env, workflow.id, 1));
    expect({ lost: lost === "ok", loaded }).toStrictEqual({
      lost: false,
      loaded: "ok",
    });
  });

  it("keeps a version's build through the release retention sweep", async () => {
    const by = await builder();
    const { workflow } = await published(by, definitionOf("done"));
    const year = 365 * 86_400_000;
    // Well past every grace: an artifact nothing references would go.
    await sweepReleases(env, new Date(Date.now() + year));
    await sweepReleases(env, new Date(Date.now() + 2 * year));
    const artifacts = await sealedArtifacts(workflow.id, 1);
    const heads = await Promise.all(
      artifacts.map(
        async ({ sha256 }) => await env.FILES.head(await artifactKey(sha256))
      )
    );
    expect(heads.every((head) => head !== null)).toBeTruthy();
    const { files } = await workflowSource(env, by, workflow.id, 1);
    expect(files[generatedPath]).toContain("@grasp-os/sdk/workflow");
  });

  it("refuses an expression that reads a sensitive parameter, or all of them", async () => {
    const by = await builder();
    const problemsOf = async (status: string) => {
      const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
      const error = await refusal(
        publishDefinition(env, by, workflow.id, definitionOf({ $expr: status }))
      );
      return z
        .object({
          code: z.string(),
          details: z.object({
            problems: z.array(
              z.object({ code: z.string(), pointer: z.string() })
            ),
          }),
        })
        .parse(error);
    };
    await expect(problemsOf("params.token")).resolves.toMatchObject(
      refused("workflow.sensitive")
    );
    await expect(problemsOf('params["to" + "ken"]')).resolves.toMatchObject(
      refused("expression.computed-key")
    );
    // Text that only looks like a read reads nothing.
    const quoted = await createWorkflowResource(env, by, `w-${unique()}`);
    await expect(
      publishDefinition(env, by, quoted.id, definitionOf("params.token"))
    ).resolves.toMatchObject({ version: 1 });
  });

  it("refuses a publication whose build outlasts the build wait, or dies, as one to try again", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const hungTargets: string[] = [];
    const diedTargets: string[] = [];
    const hung = compilerThat(
      async () =>
        // oxlint-disable-next-line promise/avoid-new -- a build that never answers
        await new Promise<never>(() => {
          // Never answers.
        }),
      hungTargets
    );
    const died = compilerThat(async () => {
      await Promise.resolve();
      throw new Error("Worker exceeded CPU time limit.");
    }, diedTargets);
    const late = await outcome(
      publishDefinition(hung, by, workflow.id, lateDefinition())
    );
    const killed = await outcome(
      publishDefinition(died, by, workflow.id, lateDefinition())
    );
    const saved = await publishDefinition(
      env,
      by,
      workflow.id,
      lateDefinition()
    );
    expect({
      late,
      killed,
      // Each reached the compiler, as a JSON workflow's build.
      targets: [...new Set([...hungTargets, ...diedTargets])],
      bothReached: hungTargets.length > 0 && diedTargets.length > 0,
      retryable: isRetryableCode("workflow.build_slow"),
      published: saved.version,
    }).toStrictEqual({
      late: "workflow.build_slow",
      killed: "workflow.build_slow",
      targets: ["generated-workflow"],
      bothReached: true,
      retryable: true,
      published: 1,
    });
  });

  it("refuses a publication whose expression check outlasts the build wait, dies or crashes, as one to try again, and keeps none of it", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const hung = checkerThat(
      async () =>
        // oxlint-disable-next-line promise/avoid-new -- a check that never answers
        await new Promise<never>(() => {
          // Never answers.
        })
    );
    const died = checkerThat(async () => {
      await Promise.resolve();
      throw new Error("Worker exceeded CPU time limit.");
    });
    // tsrs failing to run: the check as a whole refused (type-check.ts).
    const crashed = checkerThat(
      async () =>
        await Promise.resolve({
          diagnostics: [
            { rule: "check", severity: "error", message: "tsrs crashed." },
          ],
          files: 0,
          memoryBytes: 0,
          cold: false,
        })
    );
    const [lateName, killedName, crashedName] = [unique(), unique(), unique()];
    const late = await outcome(
      publishDefinition(hung, by, workflow.id, expressionDefinition(lateName))
    );
    const killed = await outcome(
      publishDefinition(died, by, workflow.id, expressionDefinition(killedName))
    );
    const crash = await outcome(
      publishDefinition(
        crashed,
        by,
        workflow.id,
        expressionDefinition(crashedName)
      )
    );
    // The same expressions, checked again: nothing of the crash was kept.
    const saved = await publishDefinition(
      env,
      by,
      workflow.id,
      expressionDefinition(crashedName)
    );
    expect({ late, killed, crash, published: saved.version }).toStrictEqual({
      late: "workflow.build_slow",
      killed: "workflow.build_slow",
      crash: "workflow.build_slow",
      published: 1,
    });
  });

  it("never caches a build the sandbox host stopped: one to try again, never a failed build", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const request = definitionOf(`stopped ${unique()}`);
    // A sandbox host whose supervisor stops every call at its CPU bound.
    const stopping: Fetcher = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const sent = new Request(input, init);
        const { pathname } = new URL(sent.url);
        if (pathname === "/session") {
          const [client, server] = Object.values(new WebSocketPair());
          server?.accept();
          setTimeout(() => {
            server?.close(1011, "Stopped");
          }, 10);
          return await Promise.resolve(
            new Response(null, {
              status: 101,
              webSocket: client ?? null,
              headers: {
                [sandboxCpuHeader]: sent.headers.get(sandboxCpuHeader) ?? "",
              },
            })
          );
        }
        if (pathname.startsWith("/verdict/")) {
          return Response.json({
            verdict: "cpu",
            message: "It ran out of CPU time.",
          });
        }
        return new Response(null, { status: 404 });
      },
      connect: () => {
        throw new Error("No sockets here");
      },
    };
    const stopped = await outcome(
      publishDefinition(
        { ...env, SANDBOX_HOST: stopping },
        by,
        workflow.id,
        request
      )
    );
    // The same module, built again: nothing of the stop was kept.
    const saved = await publishDefinition(env, by, workflow.id, request);
    expect({
      stopped,
      executable: saved.build?.hash !== undefined,
    }).toStrictEqual({
      stopped: "workflow.build_slow",
      executable: true,
    });
  });

  it("gives back what a publication that lost its race referenced, but what the winner names", async () => {
    const since = Date.now();
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const raced: Env = {
      ...env,
      DB: racingDb(async () => {
        await publishDefinition(env, by, workflow.id, definitionOf("winner"));
      }, /insert into "workflow_resource_versions"/iu),
    };
    const lost = await outcome(
      publishDefinition(raced, by, workflow.id, definitionOf("loser"))
    );
    const named = await sealedArtifacts(workflow.id, 1);
    expect({
      lost,
      ...(await referencesOf(workflow.id, since)),
    }).toStrictEqual({
      lost: "draft.conflict",
      reserved: [...new Set(named.map(({ sha256 }) => sha256))].toSorted(),
      stray: 0,
    });
  });

  it("gives back only its own references when its upload fails as another publication of the version goes on", async () => {
    const since = Date.now();
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    // Sealed artifacts fail to store for this publication alone.
    const failingFiles = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "put") {
          return async (...args: Parameters<R2Bucket["put"]>) => {
            if (args[0].startsWith("artifacts/")) {
              throw new Error("The bucket is unavailable");
            }
            return await target.put(...args);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (...rest: unknown[]): unknown => Reflect.apply(value, target, rest)
          : value;
      },
    });
    const failure: { code: unknown } = { code: undefined };
    // The other publication of version 1 fails, and cleans up, just before
    // this one's row is written.
    const raced: Env = {
      ...env,
      DB: racingDb(async () => {
        failure.code = await outcome(
          publishDefinition(
            { ...env, FILES: failingFiles },
            by,
            workflow.id,
            definitionOf("failing")
          )
        );
      }, /insert into "workflow_resource_versions"/iu),
    };
    const saved = await outcome(
      publishDefinition(raced, by, workflow.id, definitionOf("healthy"))
    );
    const named = await sealedArtifacts(workflow.id, 1);
    expect({
      failed: failure.code,
      saved,
      ...(await referencesOf(workflow.id, since)),
    }).toStrictEqual({
      failed: "Error: The bucket is unavailable",
      saved: "ok",
      reserved: [...new Set(named.map(({ sha256 }) => sha256))].toSorted(),
      stray: 0,
    });
  });

  it("gives nothing back until every upload of a build has settled, one failing first", async () => {
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const uploads = { failed: false, running: 0, most: 0 };
    // The first sealed artifact fails at once; the others take a while.
    const files = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "put") {
          return async (...args: Parameters<R2Bucket["put"]>) => {
            if (!args[0].startsWith("artifacts/")) {
              return await target.put(...args);
            }
            if (!uploads.failed) {
              uploads.failed = true;
              throw new Error("The bucket is unavailable");
            }
            uploads.running += 1;
            uploads.most = Math.max(uploads.most, uploads.running);
            await scheduler.wait(300);
            const put = await target.put(...args);
            uploads.running -= 1;
            return put;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (...rest: unknown[]): unknown => Reflect.apply(value, target, rest)
          : value;
      },
    });
    const failed = await outcome(
      publishDefinition(
        { ...env, FILES: files },
        by,
        workflow.id,
        definitionOf("first")
      )
    );
    const runningAtEnd = uploads.running;
    expect({
      failed,
      othersRan: uploads.most > 0,
      runningAtEnd,
    }).toStrictEqual({
      failed: "Error: The bucket is unavailable",
      othersRan: true,
      runningAtEnd: 0,
    });
  });

  it("gives back what a publication referenced when storing its bytes fails, so only a saved version's stay referenced", async () => {
    const since = Date.now();
    const by = await builder();
    const workflow = await createWorkflowResource(env, by, `w-${unique()}`);
    const failingFiles = new Proxy(env.FILES, {
      get: (target, property) => {
        // A sealed artifact's bytes alone fail to store; the build cache
        // stores as ever.
        if (property === "put") {
          return async (...args: Parameters<R2Bucket["put"]>) => {
            if (args[0].startsWith("artifacts/")) {
              throw new Error("The bucket is unavailable");
            }
            return await target.put(...args);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (...rest: unknown[]): unknown => Reflect.apply(value, target, rest)
          : value;
      },
    });
    const failed = await outcome(
      publishDefinition(
        { ...env, FILES: failingFiles },
        by,
        workflow.id,
        definitionOf("first")
      )
    );
    // The number goes to another publication, of other content.
    await publishDefinition(env, by, workflow.id, definitionOf("second"));
    const named = await sealedArtifacts(workflow.id, 1);
    expect({
      failed: failed === "ok",
      ...(await referencesOf(workflow.id, since)),
    }).toStrictEqual({
      failed: false,
      reserved: [...new Set(named.map(({ sha256 }) => sha256))].toSorted(),
      stray: 0,
    });
  });
});
