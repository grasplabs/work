import { compilerVersion } from "@grasp-os/compiler";
import type { AppId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { draftOf, saveDraft } from "../src/app-drafted.ts";
import { GateStore } from "../src/app-gate.ts";
import type { GateAnswer } from "../src/app-gate.ts";
import { appPreview } from "../src/durable-objects.ts";
import { buildingApisIn, chatOf, says, setObjectEnv } from "./agent-chat.ts";
import { agentWriting } from "./draft-writers.ts";
import { mockIdp } from "./idp.ts";
import { notesApp, notesFiles } from "./preview-drafts.ts";
import { withSandbox } from "./sandbox-holds.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// The one gate every change of an App's draft passes (app-gate.ts), built
// once per change in the App's object: the write waits for it and answers
// what it found; the turn's check and publishing look it up. From its
// threat model: an edit refused or lost; a refused change shown; a change
// built twice, or checked again where it is only looked up; a verdict of
// one revision answered for another; a burst of writes building each; a
// restart mid-build losing the edit or its verdict.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** The notes App's desk page, saying `word` while its titles load. */
const deskSaying = (word: string): string =>
  (notesFiles("drafted").files["src/routes/index.tsx"] ?? "").replace(
    '"Loading"',
    `"${word}"`
  );

/** The desk page with a type error: a count that is text. */
const mistyped = deskSaying("Typed")
  .replace(
    "const titles = useQuery(api.notes.titles, {});",
    'const titles = useQuery(api.notes.titles, {});\n  const count: number = "three";'
  )
  .replace("<main>", "<main>{count}");

/** The desk page with a lint error alone: a comparison with `==`. */
const loose = deskSaying("Loose").replace(
  "titles === undefined",
  "titles == undefined"
);

/**
 * Every pages compile and type check from now on, as their lines say:
 * the gate's (a draft's preview) and a version's (production), and each
 * type check by its stage.
 */
const countingBuilds = () => {
  const info = vi.spyOn(console, "info");
  onTestFinished(() => {
    info.mockRestore();
  });
  const lines = () =>
    info.mock.calls.flatMap(([fields]: unknown[]) => {
      const parsed = z
        .object({ event: z.string() })
        .catchall(z.unknown())
        .safeParse(fields);
      return parsed.success ? [parsed.data] : [];
    });
  const mark = () => lines().length;
  return {
    mark,
    since: (from: number) => {
      const after = lines().slice(from);
      return {
        previewCompiles: after.filter(
          (line) =>
            line.event === "build.compile" &&
            line.kind === "page" &&
            line.profile === "preview"
        ).length,
        productionCompiles: after.filter(
          (line) =>
            line.event === "build.compile" &&
            line.kind === "page" &&
            line.profile === "production"
        ).length,
        pageChecks: after.filter(
          (line) => line.event === "build.type_check" && line.stage === "pages"
        ).length,
      };
    },
  };
};

/** `person`'s new chat with its building APIs, as its agent's code reaches them. */
const agentOf = async (person: Person) => {
  const chat = await chatOf(person.userId, says("Done."));
  const { build } = await buildingApisIn(chat);
  return build;
};

/** Writes the desk page as `text` into `app`'s draft as `person`'s own save, over its revision now. */
const personWrites = async (person: Person, app: AppId, text: string) => {
  const subject = { kind: "app" as const, id: app };
  const { revision } = await person.api.drafts.get(subject);
  return await person.api.drafts.write(subject, revision, {
    "src/routes/index.tsx": text,
  });
};

/** The line (`preview.prepare`) of every gate from now on, by the revision it built. */
const gateLines = () => {
  const info = vi.spyOn(console, "info");
  onTestFinished(() => {
    info.mockRestore();
  });
  return (revision: number) =>
    info.mock.calls.flatMap(([fields]: unknown[]) => {
      const parsed = z
        .object({ event: z.literal("preview.prepare"), revision: z.number() })
        .catchall(z.unknown())
        .safeParse(fields);
      return parsed.success && parsed.data.revision === revision
        ? [parsed.data]
        : [];
    });
};

/** How many records the gate of `app` keeps, and how many of them a toolchain called `toolchain` made. */
const recordsOf = async (app: AppId, toolchain: string) =>
  await runInDurableObject(appPreview(env, app), (_instance, state) => ({
    all: state.storage.sql
      .exec<{ rows: number }>("SELECT count(*) AS rows FROM build_records")
      .one().rows,
    of: state.storage.sql
      .exec<{ rows: number }>(
        "SELECT count(*) AS rows FROM build_records WHERE key LIKE ?",
        `${toolchain}/%`
      )
      .one().rows,
  }));

/** How many errors the pages build of `answer` names, when it has builds. */
const errorsOf = (answer: GateAnswer): number | undefined =>
  "builds" in answer
    ? answer.builds.pages.diagnostics.filter(
        ({ severity }) => severity === "error"
      ).length
    : undefined;

/**
 * The Loader's isolates with every call of `method` whose first argument
 * is `first` (any, unless given) answered by `answer` instead: in every
 * isolate of the test's runtime, the preview object's included.
 */
const loaderAnswering = (
  loader: Env["LOADER"],
  method: string,
  answer: (...args: unknown[]) => Promise<unknown>,
  first?: string
): Env["LOADER"] => {
  const answering = (worker: WorkerStub): WorkerStub =>
    new Proxy(worker, {
      get: (target, property): unknown =>
        property === "getEntrypoint"
          ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
              new Proxy(target.getEntrypoint(...args), {
                get: (entrypoint, called): unknown =>
                  called === method
                    ? async (...given: unknown[]): Promise<unknown> => {
                        if (first === undefined || given[0] === first) {
                          return await answer(...given);
                        }
                        const own: unknown = Reflect.get(entrypoint, called);
                        if (typeof own !== "function") {
                          throw new TypeError(`No method ${method}`);
                        }
                        return await Reflect.apply(own, entrypoint, given);
                      }
                    : Reflect.get(entrypoint, called),
              })
          : Reflect.get(target, property),
    });
  return {
    get: (name, code) => answering(loader.get(name, code)),
    load: (code) => answering(loader.load(code)),
  };
};

/** What the type checker answers of a check it couldn't finish (`rule: "check"`). */
const checkStopped = async (): Promise<unknown> =>
  await Promise.resolve({
    diagnostics: [
      {
        rule: "check",
        severity: "error",
        message: "The type check stopped before it finished.",
      },
    ],
    files: 1,
    memoryBytes: 0,
    cold: false,
  });

/** The server check's compile stopped as the runtime stops an isolate past its CPU time. */
const compileStopped = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("Worker exceeded CPU time limit.");
};

describe("an App's gate", { timeout: 180_000 }, () => {
  it("builds a write once and checks it once, looked up by the agent's check and by publishing, which builds the version whole once", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const build = await agentOf(builder);
    // What the draft shows before it is written: built already.
    await appPreview(env, app).prepare();
    const builds = countingBuilds();

    let from = builds.mark();
    const { revision } = await build.files(app);
    const written = await build.write(
      app,
      { "src/routes/index.tsx": deskSaying("Gated") },
      { revision }
    );
    const write = builds.since(from);
    from = builds.mark();
    const checked = await build.check(app);
    const check = builds.since(from);
    from = builds.mark();
    await builder.api.drafts.publish(
      { kind: "app", id: app },
      written.revision
    );
    const publish = builds.since(from);

    expect({
      written: [written.outcome, written.errors],
      write,
      checked: checked.passed,
      check,
      publish,
    }).toStrictEqual({
      written: ["passed", 0],
      write: { previewCompiles: 1, productionCompiles: 0, pageChecks: 1 },
      checked: true,
      check: { previewCompiles: 0, productionCompiles: 0, pageChecks: 0 },
      // The seal's one full check of the version it builds whole.
      publish: { previewCompiles: 0, productionCompiles: 1, pageChecks: 1 },
    });
  });

  it("keeps an edit its gate refuses, answers every finding, and leaves the preview on its last build that passed, being fixed, and publishing refused", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const build = await agentOf(builder);
    const { revision: read } = await build.files(app);
    const good = await build.write(
      app,
      { "src/routes/index.tsx": deskSaying("Good") },
      { revision: read }
    );
    const opened = await builder.api.apps.preview.open(app);
    const refused = await build.write(
      app,
      { "src/routes/index.tsx": mistyped },
      { revision: good.revision }
    );
    const checkpoints = await builder.api.drafts.checkpoints({
      kind: "app",
      id: app,
    });
    const { files } = await build.files(app);
    const reopened = await builder.api.apps.preview.open(app);

    expect({
      outcome: refused.outcome,
      found: refused.diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ file, rule }) => `${file} ${rule}`),
      // The edit is the draft's, kept in its turn's checkpoint.
      kept: files["src/routes/index.tsx"]?.includes('"three"'),
      checkpoint: checkpoints.some(
        ({ revision }) => revision === refused.revision
      ),
      // The frame stays on the build that passed, said to be fixed.
      opened: opened.revision,
      reopened: [reopened.revision, reopened.fallback],
      update: await outcome(
        builder.api.apps.preview.update(app, refused.revision, {})
      ),
      publish: await outcome(
        builder.api.drafts.publish({ kind: "app", id: app }, refused.revision)
      ),
    }).toStrictEqual({
      outcome: "refused",
      found: ["src/routes/index.tsx TS2322"],
      kept: true,
      checkpoint: true,
      opened: good.revision,
      reopened: [good.revision, true],
      update: "page.build_failed",
      publish: "app.draft_failed",
    });
  });

  it("refuses a change with a lint error alone, its preview on the last build that passed", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const good = await personWrites(builder, app, deskSaying("Good"));
    await builder.api.apps.preview.open(app);
    const build = await agentOf(builder);
    const refused = await build.write(
      app,
      { "src/routes/index.tsx": loose },
      { revision: good.revision }
    );
    const reopened = await builder.api.apps.preview.open(app);

    expect({
      outcome: refused.outcome,
      rules: refused.diagnostics.map(({ rule }) => rule),
      shown: [reopened.revision, reopened.fallback],
    }).toStrictEqual({
      outcome: "refused",
      rules: ["eqeqeq"],
      shown: [good.revision, true],
    });
  });

  it("answers a write still building past the build wait as pending, and the next check finds its verdict", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const read = await draftOf(env, app);
    // A wait shorter than the build, in the App's object.
    const restore = await setObjectEnv(appPreview(env, app), {
      BUILD_WAIT_MS: "50",
    });
    const builds = countingBuilds();
    const from = builds.mark();
    const written = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        try {
          // A change of the server code, whose gate is held at its inspection.
          const writing = saveDraft(
            env,
            app,
            read.revision,
            {
              changes: {
                "server/notes.ts": `${notesFiles("released").files["server/notes.ts"] ?? ""}\n// slow\n`,
              },
            },
            await agentWriting(builder, chatId)
          );
          await sandbox.reached();
          return await writing;
        } finally {
          sandbox.release();
          await restore();
        }
      }
    );
    const build = await agentOf(builder);
    const checked = await build.check(app);

    expect({
      written: written.gate,
      checked: checked.passed,
      // The build the write started, carried on and looked up: built once.
      compiles: builds.since(from).previewCompiles,
    }).toStrictEqual({
      written: { revision: read.revision + 1, outcome: "pending" },
      checked: true,
      compiles: 1,
    });
  });

  it("refuses the second of two writes from one read, and folds writes that land during a build into one build of the newest, the passed-over writer told by whom", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await notesApp(owner);
    const other = await signedInApi(idp, "builder");
    await owner.api.apps.members.add(app, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    const { id: chatId } = await startedChat(owner, "Build");
    const read = await draftOf(env, app);
    const builds = countingBuilds();
    const { first, second, third, conflict, from } = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        const at = builds.mark();
        // A change of the server code, whose gate is held at its inspection.
        const held = saveDraft(
          env,
          app,
          read.revision,
          {
            changes: {
              "server/notes.ts": `${notesFiles("released").files["server/notes.ts"] ?? ""}\n// held\n`,
            },
          },
          await agentWriting(owner, chatId)
        );
        await sandbox.reached();
        // Two writes land while it builds, and one from the same read as
        // the second is refused.
        const middle = saveDraft(
          env,
          app,
          read.revision + 1,
          { changes: { "src/routes/index.tsx": deskSaying("Middle") } },
          await agentWriting(owner, chatId)
        );
        await vi.waitFor(async () => {
          const { revision } = await draftOf(env, app);
          expect(revision).toBe(read.revision + 2);
        });
        const refused = await outcome(
          saveDraft(
            env,
            app,
            read.revision + 1,
            { changes: { "src/routes/index.tsx": deskSaying("Late") } },
            await agentWriting(other, chatId)
          )
        );
        const last = saveDraft(
          env,
          app,
          read.revision + 2,
          { changes: { "src/routes/index.tsx": deskSaying("Last") } },
          await agentWriting(other, chatId)
        );
        await vi.waitFor(async () => {
          const { revision } = await draftOf(env, app);
          expect(revision).toBe(read.revision + 3);
        });
        sandbox.release();
        return {
          first: await held,
          second: await middle,
          third: await last,
          conflict: refused,
          from: at,
        };
      }
    );

    expect({
      conflict,
      first: first.gate.outcome,
      second: second.gate,
      third: third.gate.outcome,
      // The held build, and one of the newest revision: never the middle's.
      compiles: builds.since(from).previewCompiles,
    }).toStrictEqual({
      conflict: "draft.conflict",
      first: "passed",
      second: {
        revision: read.revision + 2,
        outcome: "superseded",
        by: { revision: read.revision + 3, personId: other.userId },
      },
      third: "passed",
      compiles: 2,
    });
  });

  it("keeps a write its object restarted under, and builds it as the write's wait is made again", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const read = await draftOf(env, app);
    const written = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        const writing = saveDraft(
          env,
          app,
          read.revision,
          {
            changes: {
              "server/notes.ts": `${notesFiles("released").files["server/notes.ts"] ?? ""}\n// restarted\n`,
            },
          },
          await agentWriting(builder, chatId)
        );
        await sandbox.reached();
        await runInDurableObject(appPreview(env, app), (_instance, state) => {
          state.abort("Restarted by the test");
        }).catch(() => {
          // Aborting fails the call that aborted: that is the restart.
        });
        sandbox.release();
        return await writing;
      }
    );
    const checkpoints = await builder.api.drafts.checkpoints({
      kind: "app",
      id: app,
    });

    expect({
      revision: written.revision,
      gate: written.gate.outcome,
      // Landed once, before its gate ran; its wait, made again, is
      // answered by the restarted object's build of it.
      landed: checkpoints.filter(
        ({ revision }) => revision === written.revision
      ).length,
    }).toStrictEqual({
      revision: read.revision + 1,
      gate: "passed",
      landed: 1,
    });
  });

  it("keeps its verdict across a restart, and builds again once the App's approved packages change", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const written = await personWrites(builder, app, deskSaying("Kept"));
    await runInDurableObject(appPreview(env, app), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const builds = countingBuilds();
    let from = builds.mark();
    const kept = await appPreview(env, app).checked(written.revision);
    const restarted = builds.since(from).pageChecks;
    from = builds.mark();
    await appPreview(env, app).prepare({ packages: true });
    const again = await appPreview(env, app).checked(written.revision);

    expect({
      kept: kept.outcome,
      restarted,
      again: again.outcome,
      rebuilt: builds.since(from).pageChecks,
    }).toStrictEqual({
      kept: "passed",
      restarted: 0,
      again: "passed",
      rebuilt: 1,
    });
  });

  it("compiles and lints a draft afresh after a release that changed the toolchain, and lets go of what the toolchain before made", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const writer = await agentWriting(builder, chatId);
    const read = await draftOf(env, app);
    const first = await saveDraft(
      env,
      app,
      read.revision,
      {
        // A module and a file to lint the next write leaves as they are.
        changes: {
          "src/routes/index.tsx": deskSaying("First"),
          "src/words.ts": 'export const words = ["first", "second"];\n',
        },
      },
      writer
    );
    // What the gate kept, as the toolchain of the release before made it.
    await runInDurableObject(appPreview(env, app), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE build_records SET key = replace(key, ?, 'before')",
        compilerVersion
      );
    });
    const lines = gateLines();
    const written = await saveDraft(
      env,
      app,
      first.revision,
      { changes: { "src/routes/index.tsx": deskSaying("Second") } },
      writer
    );
    const [line] = lines(written.revision);
    const before = await recordsOf(app, "before");
    const now = await recordsOf(app, compilerVersion);

    expect({
      read: {
        modules: line?.moduleRecordsRead,
        lints: line?.lintRecordsRead,
      },
      outcome: written.gate.outcome,
      before: before.of,
      now: now.of > 0,
    }).toStrictEqual({
      // None of the release before's: everything compiled and linted again.
      read: { modules: 0, lints: 0 },
      outcome: "passed",
      before: 0,
      now: true,
    });
  });

  it("checks each write's pages from the state the check before left, finding what a whole check finds, and keeps one state, which goes with the App", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const build = await agentOf(builder);
    const preview = appPreview(env, app);
    const lines = gateLines();
    const server = notesFiles("drafted").files["server/notes.ts"] ?? "";
    const desk = deskSaying("Incremental");
    const steps: [string, Record<string, string | null>][] = [
      ["a page's body", { "src/routes/index.tsx": desk }],
      ["a type error in it", { "src/routes/index.tsx": mistyped }],
      ["the page fixed", { "src/routes/index.tsx": desk }],
      // The references' types change with it: titles may be null.
      [
        "a function's returns",
        {
          "server/notes.ts": server.replace(
            "returns: v.array(v.string()),",
            "returns: v.array(v.string()).nullable(),"
          ),
        },
      ],
      ["the returns back", { "server/notes.ts": server }],
      [
        "a file added, and imported",
        {
          "src/lib/label.ts":
            "export const label = (word: string): string => word.trim();\n",
          "src/routes/index.tsx": `import { label } from "../lib/label";\n${desk.replace('"Incremental"', 'label("Incremental")')}`,
        },
      ],
      ["the file removed", { "src/lib/label.ts": null }],
      ["its import removed", { "src/routes/index.tsx": desk }],
    ];
    /** The pages check of the draft at `revision` as the gate kept it, and how it ran. */
    const checkedNow = async (revision: number) => {
      const answer = await preview.checked(revision);
      return {
        diagnostics: "builds" in answer ? answer.builds.pages.diagnostics : [],
        ran: lines(revision).at(-1)?.pagesTypeCheck,
      };
    };
    /** Each state the object keeps, by check: how many, and of what. */
    const states = async () =>
      await runInDurableObject(preview, (_instance, state) =>
        state.storage.sql
          .exec<{ check: string; toolchain: string; bytes: number }>(
            "SELECT `check`, toolchain, length(state) AS bytes FROM check_states"
          )
          .toArray()
          .map(({ check, toolchain, bytes }) => ({
            check,
            ours: toolchain === compilerVersion,
            kept: bytes > 0,
          }))
      );
    /** The draft at `revision` checked whole: its state and verdict let go of, and built again. */
    const checkedWhole = async (revision: number) => {
      await runInDurableObject(preview, (_instance, state) => {
        state.storage.sql.exec("DELETE FROM check_states");
      });
      await preview.prepare({ packages: true });
      return await checkedNow(revision);
    };

    const found: unknown[] = [];
    let { revision } = await build.files(app);
    for (const [step, files] of steps) {
      // oxlint-disable-next-line no-await-in-loop -- each write over the one before
      ({ revision } = await build.write(app, files, { revision }));
      // oxlint-disable-next-line no-await-in-loop -- one gate at a time
      const incremental = await checkedNow(revision);
      // oxlint-disable-next-line no-await-in-loop -- one gate at a time
      const whole = await checkedWhole(revision);
      found.push({
        step,
        ran: [incremental.ran, whole.ran],
        same:
          JSON.stringify(incremental.diagnostics) ===
          JSON.stringify(whole.diagnostics),
        errors: incremental.diagnostics.filter(
          ({ severity }) => severity === "error"
        ).length,
      });
    }
    const afterWrites = await states();
    // A state another toolchain left, and one tsc can't read: each a
    // whole check, and replaced by this one's.
    await runInDurableObject(preview, (_instance, state) => {
      state.storage.sql.exec("UPDATE check_states SET toolchain = 'before'");
    });
    ({ revision } = await build.write(
      app,
      { "src/routes/index.tsx": deskSaying("Toolchain") },
      { revision }
    ));
    const { ran: toolchainRan } = await checkedNow(revision);
    const afterToolchain = [toolchainRan, await states()];
    await runInDurableObject(preview, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE check_states SET state = ?",
        new TextEncoder().encode("{ not a state").buffer
      );
    });
    ({ revision } = await build.write(
      app,
      { "src/routes/index.tsx": mistyped },
      { revision }
    ));
    const unreadable = await checkedNow(revision);
    const wholeOfIt = await checkedWhole(revision);
    await preview.discard();

    expect({
      found,
      afterWrites,
      afterToolchain,
      unreadable: [
        unreadable.ran,
        JSON.stringify(unreadable.diagnostics) ===
          JSON.stringify(wholeOfIt.diagnostics),
      ],
      erased: await states(),
    }).toStrictEqual({
      found: steps.map(([step]) => ({
        step,
        ran: ["incremental", "full"],
        same: true,
        errors:
          {
            "a type error in it": 1,
            "a function's returns": 1,
            "the file removed": 1,
          }[step] ?? 0,
      })),
      afterWrites: [{ check: "pages", ours: true, kept: true }],
      afterToolchain: ["full", [{ check: "pages", ours: true, kept: true }]],
      // No state at all to the checker: what it holds doesn't stand for
      // the check (the compiler's type-check.ts `buildInfoOf`).
      unreadable: ["full", true],
      erased: [],
    });
  });

  it.each([
    [
      "peaked near the ceiling, where a whole check may go over: whole, and the next writes whole, one check each",
      { nearCeiling: true as const },
      { asked: ["from state", "whole", "whole"], states: [0] },
    ],
    [
      "stopped: whole, and the next write starts whole",
      {
        diagnostics: [
          {
            rule: "check",
            severity: "error",
            message: "The type check stopped before it finished.",
          },
        ],
      },
      { asked: ["from state", "whole", "no state"], states: [] },
    ],
  ] as const)(
    "checks a write's pages again whole when its check from a state %s",
    async (_case, fromState, expected) => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { id: chatId } = await startedChat(builder, "Build");
      const writer = await agentWriting(builder, chatId);
      const read = await draftOf(env, app);
      let { revision } = await saveDraft(
        env,
        app,
        read.revision,
        { changes: { "src/routes/index.tsx": deskSaying("Kept") } },
        writer
      );
      const asked: string[] = [];
      // A check from a state answers as the case says; any other passes.
      const answering = async (request: unknown): Promise<unknown> => {
        const incremental =
          typeof request === "object" &&
          request !== null &&
          "incremental" in request &&
          typeof request.incremental === "object" &&
          request.incremental !== null
            ? request.incremental
            : undefined;
        const from = incremental !== undefined && "state" in incremental;
        const how = incremental === undefined ? "whole" : "no state";
        asked.push(from ? "from state" : how);
        return await Promise.resolve({
          diagnostics: [],
          files: 1,
          memoryBytes: 0,
          cold: false,
          ...(from ? { fromState: true, ...fromState } : {}),
        });
      };
      const { LOADER: loader } = env;
      env.LOADER = loaderAnswering(loader, "check", answering);
      const outcomes: string[] = [];
      try {
        for (const word of ["Near", "Again"]) {
          // oxlint-disable-next-line no-await-in-loop -- each write over the one before
          const written = await saveDraft(
            env,
            app,
            revision,
            { changes: { "src/routes/index.tsx": deskSaying(word) } },
            writer
          );
          ({ revision } = written);
          outcomes.push(written.gate.outcome);
        }
      } finally {
        env.LOADER = loader;
      }
      const states = await runInDurableObject(
        appPreview(env, app),
        (_instance, state) =>
          state.storage.sql
            .exec<{ bytes: number }>(
              "SELECT length(state) AS bytes FROM check_states"
            )
            .toArray()
            .map(({ bytes }) => bytes)
      );

      expect({ asked, outcomes, states }).toStrictEqual({
        ...expected,
        outcomes: ["passed", "passed"],
      });
    }
  );

  it("checks a write's pages again whole when a check without a state ran into the ceiling, keeping no state", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const writer = await agentWriting(builder, chatId);
    await runInDurableObject(appPreview(env, app), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM check_states");
    });
    const read = await draftOf(env, app);
    const asked: string[] = [];
    // Its state is what takes the check over: whole, it fits.
    const atCeiling = async (request: unknown): Promise<unknown> => {
      const incremental =
        typeof request === "object" &&
        request !== null &&
        "incremental" in request;
      asked.push(incremental ? "no state" : "whole");
      return await Promise.resolve({
        diagnostics: incremental
          ? [
              {
                rule: "limits",
                severity: "error",
                message:
                  "The type check needs more memory than one check may use.",
              },
            ]
          : [],
        files: 1,
        memoryBytes: 0,
        cold: false,
      });
    };
    const { LOADER: loader } = env;
    env.LOADER = loaderAnswering(loader, "check", atCeiling);
    let written: Awaited<ReturnType<typeof saveDraft>>;
    try {
      written = await saveDraft(
        env,
        app,
        read.revision,
        { changes: { "src/routes/index.tsx": deskSaying("Heavy") } },
        writer
      );
    } finally {
      env.LOADER = loader;
    }
    const states = await runInDurableObject(
      appPreview(env, app),
      (_instance, state) =>
        state.storage.sql
          .exec<{ rows: number }>("SELECT count(*) AS rows FROM check_states")
          .one().rows
    );

    expect({
      asked,
      outcome: written.gate.outcome,
      errors: errorsOf(written.gate),
      states,
    }).toStrictEqual({
      asked: ["no state", "whole"],
      outcome: "passed",
      errors: 0,
      states: 0,
    });
  });

  it("keeps no type check state past its limit, so the next check is whole rather than every write failing", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const kept = await runInDurableObject(
      appPreview(env, app),
      (_instance, state) => {
        const states = new GateStore(state).checkState("pages", 0);
        states.keep("options", new Uint8Array(2 * 1024 * 1024));
        const large = states.read("options");
        states.keep("options", new Uint8Array(1024));
        return [large?.length, states.read("options")?.length];
      }
    );

    expect(kept).toStrictEqual([undefined, 1024]);
  });

  it("answers and keeps at most 500 findings of each build, the write and a later lookup alike", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const read = await draftOf(env, app);
    const written = await saveDraft(
      env,
      app,
      read.revision,
      {
        changes: {
          "src/wrong.ts": Array.from(
            { length: 520 },
            (_, index) => `export const wrong${index}: number = "${index}";\n`
          ).join(""),
        },
      },
      await agentWriting(builder, chatId)
    );
    const kept = await appPreview(env, app).checked(written.revision);

    expect({
      outcome: kept.outcome,
      answered: errorsOf(written.gate),
      kept: errorsOf(kept),
    }).toStrictEqual({ outcome: "refused", answered: 500, kept: 500 });
  });

  it("refuses a draft whose server code throws as it registers each time it is asked, keeping no verdict of it: the sandbox's deadline or the platform may have stopped it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const read = await draftOf(env, app);
    const written = await saveDraft(
      env,
      app,
      read.revision,
      {
        changes: {
          "server/notes.ts": `${notesFiles("released").files["server/notes.ts"] ?? ""}\nthrow new Error("Not registered.");\n`,
        },
      },
      await agentWriting(builder, chatId)
    );
    const builds = countingBuilds();
    const from = builds.mark();
    const again = await appPreview(env, app).checked(written.revision);

    expect({
      written: written.gate.outcome,
      again: again.outcome,
      rebuilt: builds.since(from).pageChecks,
    }).toStrictEqual({ written: "refused", again: "refused", rebuilt: 1 });
  });

  it.each([
    [
      "a server check whose compile stopped at a bound",
      {
        "src/routes/index.tsx": deskSaying("Stopped"),
        "server/notes.ts": `${notesFiles("released").files["server/notes.ts"] ?? ""}\n// stopped\n`,
      },
      (loader: Env["LOADER"]) =>
        loaderAnswering(loader, "build", compileStopped, "app"),
      { kept: false, unfinished: "server" },
    ],
    [
      "a type check that couldn't finish beside a lint error",
      { "src/routes/index.tsx": loose },
      (loader: Env["LOADER"]) => loaderAnswering(loader, "check", checkStopped),
      { kept: false, unfinished: "pages" },
    ],
    [
      "a lint error alone, which is a conclusion",
      { "src/routes/index.tsx": loose },
      (loader: Env["LOADER"]) => loader,
      { kept: true, unfinished: undefined },
    ],
  ] as const)(
    "keeps a verdict only when every build in it finished: %s",
    async (_case, changes, swapped, expected) => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { id: chatId } = await startedChat(builder, "Build");
      const read = await draftOf(env, app);
      const { LOADER: loader } = env;
      env.LOADER = swapped(loader);
      let written: Awaited<ReturnType<typeof saveDraft>>;
      try {
        written = await saveDraft(
          env,
          app,
          read.revision,
          { changes: { ...changes } },
          await agentWriting(builder, chatId)
        );
      } finally {
        env.LOADER = loader;
      }
      const builds = countingBuilds();
      const from = builds.mark();
      await appPreview(env, app).checked(written.revision);
      const { gate } = written;
      const unfinished =
        "builds" in gate
          ? (["pages", "server", "lint"] as const).find(
              (kind) =>
                gate.builds[kind].status === "error" &&
                gate.builds[kind].diagnostics.length > 0
            )
          : undefined;

      expect({
        // Answered with what it found, unfinished part and all.
        unfinished,
        kept: builds.since(from).pageChecks === 0,
      }).toStrictEqual(expected);
    }
  );

  it("answers a gate whose builds couldn't run as unchecked, keeps no verdict, and builds again at the next check", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { id: chatId } = await startedChat(builder, "Build");
    const read = await draftOf(env, app);
    const { LOADER: loader } = env;
    env.LOADER = {
      get: (name, code) => {
        if (name?.startsWith("ultracite:") === true) {
          throw new Error("The lint can't start");
        }
        return loader.get(name, code);
      },
      load: (code) => loader.load(code),
    };
    let written: Awaited<ReturnType<typeof saveDraft>>;
    try {
      written = await saveDraft(
        env,
        app,
        read.revision,
        { changes: { "src/routes/index.tsx": deskSaying("Unlinted") } },
        await agentWriting(builder, chatId)
      );
    } finally {
      env.LOADER = loader;
    }
    const builds = countingBuilds();
    const from = builds.mark();
    const build = await agentOf(builder);
    const checked = await build.check(app);

    expect({
      written: written.gate.outcome,
      checked: [checked.passed, checked.lint.status],
      // No verdict was kept: the check built it again.
      rebuilt: builds.since(from).pageChecks,
    }).toStrictEqual({
      written: "unchecked",
      checked: [true, "ok"],
      rebuilt: 1,
    });
  });
});
