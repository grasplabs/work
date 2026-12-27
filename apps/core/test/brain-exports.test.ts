import {
  brainExportErrors,
  brainExportsPath,
  brainOwnExportPath,
  brainRestorePath,
  brainStoreErrors,
} from "@grasp-os/shared/brain-exports";
import { errorPayloadSchema } from "@grasp-os/shared/errors";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { z } from "zod";

import {
  addSource,
  erasePerson,
  eraseSource,
  readSourceVersionAs,
  removeSource,
  workBrain,
} from "../src/brain/index.ts";
import { chatSource, chatTurnSource, eraseChat } from "../src/brain/origins.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { ageOwnErasure } from "./brain-own-store.ts";
import { brainWorkedNow, ownAlarmRun } from "./brain-worked.ts";
import { answering } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { noProducers } from "./no-producers.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  routed,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
} from "./sign-in.ts";

// Exports of the new Brain over core's routes (src/brain/export-routes.ts,
// GRA-1755): who may start and read which, and what each holds. The
// Brain's own tests (packages/brain/test/exports.test.ts) hold the
// rest: history, erasure, restore. The threat model is on GRA-1755.

const idp = mockIdp();

/**
 * A request of core's own page, signed in on `cookie`; `site` and
 * `origin` as another browser or page sends them, null for none.
 */
const request = async (
  cookie: string,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    site?: string | null;
    origin?: string | null;
  } = {}
): Promise<Response> => {
  const site = init.site === undefined ? "same-origin" : init.site;
  const origin = init.origin === undefined ? clientOrigin : init.origin;
  return await routed(path, {
    method: init.method ?? "GET",
    headers: {
      cookie,
      ...(site === null ? {} : { "sec-fetch-site": site }),
      ...(origin === null ? {} : { origin }),
      ...(init.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
};

/**
 * Another client's site under the same domain: the same site to a
 * browser, which sends it the session cookie and may send no
 * `Sec-Fetch-Site`.
 */
const siblingOrigin = "https://other-client.grasp.test";

/** The R2 calls the Brain's store makes, passed through. */
const r2Calls = ["get", "head", "put", "delete", "list"] as const;

/**
 * The shared Brain store's bucket failing every read and write of a
 * source's file (`sources/`), as R2 out of reach for them: what a skill's
 * write meets. Every other call goes through. Answers how to heal it.
 */
const failingSourceFiles = async (): Promise<() => Promise<void>> => {
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
  const bucket = env.BRAIN_OBJECTS;
  const swap = async (to: unknown): Promise<void> => {
    await runInDurableObject(store, (instance) => {
      const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
      if (typeof objectEnv !== "object" || objectEnv === null) {
        throw new TypeError("The store has no env");
      }
      Reflect.set(objectIn(instance), "env", {
        ...objectEnv,
        BRAIN_OBJECTS: to,
      });
    });
  };
  await swap(
    Object.fromEntries(
      r2Calls.map((name) => [
        name,
        async (...args: unknown[]): Promise<unknown> => {
          const [key] = args;
          if (typeof key === "string" && key.startsWith("sources/")) {
            await Promise.resolve();
            throw new Error("R2 out of reach");
          }
          const method: unknown = Reflect.get(bucket, name);
          if (typeof method !== "function") {
            throw new TypeError(`R2 has no ${name}`);
          }
          const result: unknown = await Reflect.apply(method, bucket, args);
          return result;
        },
      ])
    )
  );
  return async () => {
    await swap(bucket);
  };
};

/**
 * Store `storeName`'s sources left with no subject and its record of its
 * check as it opens gone, as a store whose subjects were never kept or
 * were lost opens, and the store started again: it fails its check
 * (brain open-check.ts). Answers how to put them back.
 */
const withoutSubjects = async (
  storeName: string
): Promise<() => Promise<void>> => {
  // A stub of its own each time: one a restart broke answers nothing.
  const store = () => inJurisdiction(env, env.BRAIN_STORE).getByName(storeName);
  // Started again, as a restart would; the kill ends the call it was made
  // in, and that error alone is dropped.
  const restart = async (): Promise<void> => {
    try {
      await runInDurableObject(store(), (_instance, state) => {
        state.abort("Restarted by the test");
      });
    } catch (error) {
      if (!String(error).includes("Restarted by the test")) {
        throw error;
      }
    }
  };
  const kept = await runInDurableObject(store(), (_instance, state) =>
    state.storage.transactionSync(() => {
      const rows = state.storage.sql
        .exec("SELECT * FROM source_subjects")
        .toArray();
      state.storage.sql.exec("DELETE FROM source_subjects");
      state.storage.kv.delete("brain.checked");
      return rows;
    })
  );
  await restart();
  return async () => {
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.transactionSync(() => {
        for (const row of kept) {
          const columns = Object.keys(row);
          state.storage.sql.exec(
            `INSERT INTO source_subjects (${columns.map((name) => `"${name}"`).join(", ")})
            VALUES (${columns.map(() => "?").join(", ")})`,
            ...Object.values(row)
          );
        }
      });
    });
    await restart();
  };
};

/** How core answered: its status and code. */
const answeredWith = async (
  response: Response
): Promise<{ status: number; code: string; message: string }> => {
  const { code, message } = errorPayloadSchema.parse(await response.json());
  return { status: response.status, code, message };
};

const startedSchema = z.object({ id: z.uuid() });

const statusSchema = z.object({
  state: z.string(),
  files: z.array(z.string()),
});

/** Starts an export of the company's Brain on `cookie`: its id. */
const start = async (cookie: string): Promise<string> => {
  const response = await request(cookie, brainExportsPath, { method: "POST" });
  const { id } = startedSchema.parse(await response.json());
  return id;
};

/** The query of the company's export `id`, as an admin asks it. */
const queryOfCompany = (id: string): string =>
  `${brainExportsPath}?${new URLSearchParams({ id }).toString()}`;

/** The query of export `id`, or of one of its files. */
const queryOf = (id: string, file?: string): string =>
  `${brainExportsPath}?${new URLSearchParams({
    id,
    ...(file === undefined ? {} : { file }),
  }).toString()}`;

/** What a download's headers say of how the browser takes it. */
const downloadHeaders = (response: Response) => ({
  attachment:
    response.headers.get("content-disposition")?.startsWith("attachment;") ??
    false,
  resourcePolicy: response.headers.get("cross-origin-resource-policy"),
});

/**
 * A file saved, never shown, that no page of another site reads, as every
 * file core sends (http/security-headers.ts).
 */
const asDownloaded = { attachment: true, resourcePolicy: "same-origin" };

/**
 * Ticks the shared store until export `id` is written, then reads every
 * file of it on `cookie`.
 */
const writtenFiles = async (cookie: string, id: string): Promise<string[]> => {
  await workBrain(env, new Date(), noProducers);
  const response = await request(cookie, queryOf(id));
  const status = statusSchema.parse(await response.json());
  expect(status.state).toBe("done");
  const bodies: string[] = [];
  for (const file of status.files) {
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    const downloaded = await request(cookie, queryOf(id, file));
    expect(downloadHeaders(downloaded)).toStrictEqual(asDownloaded);
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    bodies.push(await downloaded.text());
  }
  return bodies;
};

/**
 * Adds `text` to the shared store, for a team, until the test ends: then
 * erased, and the erasure carried through, so the shared store holds
 * nothing of it for the next test (a restore goes only into a store that
 * holds nothing but Grasp's own skills).
 */
const sharedSourceUntilDone = async (text: string): Promise<void> => {
  const source = { producer: "upload", id: crypto.randomUUID() } as const;
  const readers = { kind: "team", teamId: crypto.randomUUID() } as const;
  await addSource(env, { source, change: "1", text, readers });
  onTestFinished(async () => {
    await eraseSource(env, { source, readers, reason: "deleted" });
    await brainWorkedNow();
  });
};

describe(
  "exports of the Brain over core's routes",
  { timeout: 120_000 },
  () => {
    // Grasp's staff are admins here: they get what an admin gets.
    it("lets only an admin, Grasp staff among them, never a member, start the company's export or a restore, and only from core's own site (threat 1)", async () => {
      const admin = await signedInWithRole(idp, "admin");
      const member = await signedInWithRole(idp, "user");
      const staff = await signedIn(idp, "grasp-staff", staffPerson());
      const startCompany = { method: "POST" };
      const restore = {
        method: "POST",
        body: { exportId: crypto.randomUUID() },
      };

      const statuses = await Promise.all([
        request(member.session, brainExportsPath, startCompany),
        request("", brainExportsPath, startCompany),
        request(admin.session, brainExportsPath, {
          ...startCompany,
          site: "cross-site",
        }),
        // A browser that marks no request's site: by its `Origin` alone.
        request(admin.session, brainExportsPath, {
          ...startCompany,
          site: null,
          origin: siblingOrigin,
        }),
        request(admin.session, brainRestorePath, {
          ...restore,
          site: null,
          origin: null,
        }),
        request(member.session, brainRestorePath, restore),
        // Staff's restore of an export no one made, as the admin's below.
        request(staff, brainRestorePath, restore),
        request(
          member.session,
          `${brainRestorePath}?id=${crypto.randomUUID()}`
        ),
        // The admin's restore of an export no one made: refused, as a
        // conflict with what the Brain holds, not an error of core's.
        request(admin.session, brainRestorePath, restore),
      ]);

      expect(statuses.map(({ status }) => status)).toStrictEqual([
        403, 401, 403, 403, 403, 403, 409, 403, 409,
      ]);
    });

    it("refuses a restore's body larger than a restore sends, reading no further", async () => {
      const admin = await signedInWithRole(idp, "admin");
      // A body far larger than a restore's, a piece at a time as core
      // reads, and how much of it core read.
      const piece = new TextEncoder().encode(" ".repeat(1024));
      const read = { bytes: 0 };
      const body = new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            if (read.bytes >= 4096 * piece.byteLength) {
              controller.close();
              return;
            }
            read.bytes += piece.byteLength;
            controller.enqueue(piece);
          },
        },
        { highWaterMark: 0 }
      );
      const response = await routed(brainRestorePath, {
        method: "POST",
        headers: {
          cookie: admin.session,
          origin: clientOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body,
      });
      const payload = errorPayloadSchema.parse(await response.json());
      // A restore's body is at most 1 KiB: core reads that and one piece
      // more, to know it is larger, and no further.
      expect({
        status: response.status,
        code: payload.code,
        readPastLimit: read.bytes > 1024 + piece.byteLength,
      }).toStrictEqual({
        status: 413,
        code: "request.too_large",
        readPastLimit: false,
      });
    });

    // A restore goes only into a store that holds nothing but Grasp's own
    // skills: every other test erases what it adds to the shared store.
    it("starts no restore when Grasp's own skills could not be installed first, on record as failed, and starts it once they can be (threat 9)", async () => {
      const admin = await signedInWithRole(idp, "admin");
      const id = await start(admin.session);
      await writtenFiles(admin.session, id);
      // The store's bucket fails every source file: no skill can be read
      // or written.
      const heal = await failingSourceFiles();
      let refused: Response | undefined;
      let events: Awaited<ReturnType<typeof auditedDuring>> = [];
      try {
        events = await auditedDuring(async () => {
          refused = await request(admin.session, brainRestorePath, {
            method: "POST",
            body: { exportId: id },
          });
        });
      } finally {
        await heal();
      }
      const { code } = z
        .object({ code: z.string() })
        .parse(await refused?.json());
      const notStarted = await request(
        admin.session,
        `${brainRestorePath}?id=${id}`
      );
      // Once the skills can be installed, the same restore starts.
      const again = await request(admin.session, brainRestorePath, {
        method: "POST",
        body: { exportId: id },
      });
      const { state } = z
        .object({ state: z.string() })
        .parse(await again.json());
      // Done, so the store takes adds and exports again for what follows.
      await workBrain(env, new Date(), noProducers);
      await workBrain(env, new Date(), noProducers);
      // The restore installed the release's skills. Only the new document
      // belongs in the next export.
      await sharedSourceUntilDone("A company document");
      const files = await writtenFiles(
        admin.session,
        await start(admin.session)
      );
      expect(files.join("\n")).toContain("A company document");
      expect(files.join("\n")).not.toContain("skill:grasp:");
      expect({
        status: refused?.status,
        code,
        audited: events
          .filter(({ action }) => action.startsWith("brain.restore."))
          .map(({ action, detail }) => [action, detail?.outcome ?? null]),
        notStarted: notStarted.status,
        again: again.status,
        state,
      }).toStrictEqual({
        status: 503,
        code: "brain.restore_unprepared",
        audited: [
          ["brain.restore.asked", null],
          ["brain.restore.answered", "failed"],
        ],
        notStarted: 404,
        again: 200,
        state: "running",
      });
    });

    // The audit and withdrawal commit in D1 before the shared store
    // erases the passage. Even a saved download must honor that decision.
    it("refuses a saved company export part and omits the forgotten record from new exports while erasure is owed", async () => {
      const admin = await signedInApi(idp, "admin");
      const source = {
        type: "source",
        kind: "document",
        id: crypto.randomUUID(),
        title: "Mineral inventory",
        date: "2026-10-10",
      } as const;
      const statement = {
        type: "statement",
        kind: "rule",
        id: crypto.randomUUID(),
        sourceId: source.id,
        text: "Separate sphalerite.",
      } as const;
      await admin.api.brain.addRecords([source, statement]);
      try {
        const { session } = admin;
        const before = await start(session);
        await workBrain(env, new Date(), noProducers);
        const link = queryOf(before, "part-0000.jsonl");
        const original = await request(session, link);
        await expect(original.text()).resolves.toContain(statement.text);

        const { core } = await openRpc(session, {
          coreEnv: {
            ...env,
            BRAIN_STORE: answering(
              env.BRAIN_STORE,
              "eraseSource",
              async () => await Promise.reject(new Error("Store unavailable"))
            ),
          },
        });
        await core.authenticate().brain.forget({ statements: [statement.id] });
        const blocked = await request(session, link);
        expect(blocked.status).toBe(404);
        const after = await writtenFiles(session, await start(session));
        expect(after.join("\n")).toContain(source.title);
        expect(after.join("\n")).not.toContain(statement.text);
      } finally {
        await admin.api.brain.forget({ source: source.id });
        await brainWorkedNow();
      }
    });

    it("gives an admin the company's export, without anything one person alone may read, on record without its content (threats 4, 12)", async () => {
      const admin = await signedInWithRole(idp, "admin");
      const member = await signedInWithRole(idp, "user");
      const shared = `shared${crypto.randomUUID().replaceAll("-", "")}`;
      const theirs = `theirs${crypto.randomUUID().replaceAll("-", "")}`;
      await sharedSourceUntilDone(`The company's ${shared}`);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: "1",
        text: `An interview of ${theirs}`,
        readers: { kind: "owner", personId: member.userId },
      });

      let bodies: string[] = [];
      let id = "";
      const events = await auditedDuring(async () => {
        id = await start(admin.session);
        bodies = await writtenFiles(admin.session, id);
      });
      const all = bodies.join("\n");
      const exportEvents = events.filter(({ action }) =>
        action.startsWith("brain.export.")
      );

      expect({
        shared: all.includes(shared),
        theirs: all.includes(theirs),
        // On record, naming no content.
        actions: exportEvents.map(({ action }) => action),
        answeredWith: exportEvents.find(
          ({ action }) => action === "brain.export.answered"
        )?.detail,
        named: JSON.stringify(exportEvents).includes(shared),
      }).toStrictEqual({
        shared: true,
        theirs: false,
        actions: [
          "brain.export.asked",
          "brain.export.answered",
          ...bodies.map(() => "brain.export.downloaded"),
        ],
        answeredWith: { outcome: "started", exportId: id },
        named: false,
      });
    });

    it("answers an export started, and a shared add made, while a restore runs with a code of their own, and keeps a person's own add in their own store meanwhile", async () => {
      const admin = await signedInWithRole(idp, "admin");
      const store = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
      const restoring = crypto.randomUUID();
      // A restore under way, as the store records one.
      await runInDurableObject(store, (_instance, state) => {
        state.storage.sql.exec(
          `INSERT INTO restores (export, checked, part, restored, state, started_at)
          VALUES (?, 0, 0, 0, 'running', ?)`,
          restoring,
          Date.now()
        );
      });
      try {
        const started = await request(admin.session, brainExportsPath, {
          method: "POST",
        });
        const { code } = z
          .object({ code: z.string() })
          .parse(await started.json());
        let added: string | undefined;
        try {
          await addSource(env, {
            source: { producer: "upload", id: crypto.randomUUID() },
            change: "1",
            text: "words while it restores",
            readers: { kind: "team", teamId: crypto.randomUUID() },
          });
        } catch (error) {
          added = brainExportErrors.codeOf(error);
        }
        // What only one person may read goes to their own store, which no
        // restore touches: kept, never lost.
        const mine = { producer: "upload", id: crypto.randomUUID() } as const;
        const text = `mine while it restores ${crypto.randomUUID()}`;
        const { version } = await addSource(env, {
          source: mine,
          change: "1",
          text,
          readers: { kind: "owner", personId: admin.userId },
        });
        const read = await readSourceVersionAs(env, admin.userId, {
          source: mine,
          version,
        });
        expect({
          status: started.status,
          code,
          added,
          own: read?.text,
        }).toStrictEqual({
          status: 409,
          code: "brain.export_refused",
          added: "brain.restoring",
          own: text,
        });
      } finally {
        await runInDurableObject(store, (_instance, state) => {
          state.storage.sql.exec(
            "DELETE FROM restores WHERE export = ?",
            restoring
          );
        });
      }
    });

    it("answers every export and restore of a store that failed its check as it opened as needing Grasp's repair, alike when asked again, never as a restore under way", async () => {
      const admin = await signedInWithRole(idp, "admin");
      await sharedSourceUntilDone(`words kept ${crypto.randomUUID()}`);
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: "1",
        text: "words of mine alone",
        readers: { kind: "owner", personId: admin.userId },
      });
      const exportId = crypto.randomUUID();
      const healShared = await withoutSubjects("brain");
      const healOwn = await withoutSubjects(`person:${admin.userId}`);
      let events: Awaited<ReturnType<typeof auditedDuring>> = [];
      const answers: Response[] = [];
      try {
        events = await auditedDuring(async () => {
          for (const [path, init] of [
            [brainExportsPath, { method: "POST" }],
            // Asked again: answered alike.
            [brainExportsPath, { method: "POST" }],
            [queryOfCompany(exportId), {}],
            [brainRestorePath, { method: "POST", body: { exportId } }],
            [`${brainRestorePath}?id=${exportId}`, {}],
            [brainOwnExportPath, { method: "POST" }],
            [brainOwnExportPath, {}],
          ] as const) {
            // oxlint-disable-next-line no-await-in-loop -- one call at a time
            answers.push(await request(admin.session, path, init));
          }
        });
      } finally {
        await healOwn();
        await healShared();
      }
      const answered = await Promise.all(answers.map(answeredWith));

      const unsupported = {
        status: 409,
        code: "brain.store_unsupported",
        message: brainStoreErrors.create("brain.store_unsupported").message,
      };
      expect({
        answered,
        audited: events
          .filter(({ action }) => /^brain\.(?:export|restore)\./u.test(action))
          .map(({ action, detail }) => [action, detail?.outcome ?? null]),
      }).toStrictEqual({
        answered: answers.map(() => unsupported),
        audited: [
          ["brain.export.asked", null],
          ["brain.export.answered", "failed"],
          ["brain.export.asked", null],
          ["brain.export.answered", "failed"],
          ["brain.restore.asked", null],
          ["brain.restore.answered", "failed"],
          ["brain.export.asked", null],
          ["brain.export.answered", "failed"],
        ],
      });
    });

    // Grasp's staff are admins here: they start the company's export and
    // download it, as an admin does.
    it("lets Grasp's staff start the company's export and download it, as an admin", async () => {
      const staff = await signedIn(idp, "grasp-staff", staffPerson());
      const started = await request(staff, brainExportsPath, {
        method: "POST",
      });
      const { id } = startedSchema.parse(await started.json());
      const files = await writtenFiles(staff, id);

      expect({ status: started.status, files: files.length > 0 }).toStrictEqual(
        { status: 200, files: true }
      );
    });
  }
);

const ownStatusSchema = z.object({
  export: z
    .object({ id: z.uuid(), state: z.string(), files: z.array(z.string()) })
    .nullable(),
});

/** What `cookie`'s person's own export shows them now. */
const ownStatusOf = async (cookie: string) => {
  const response = await request(cookie, brainOwnExportPath);
  const { export: shown } = ownStatusSchema.parse(await response.json());
  return shown;
};

/** The query of a file of a person's own export. */
const ownFileOf = (id: string, file: string): string =>
  `${brainOwnExportPath}?${new URLSearchParams({ id, file }).toString()}`;

/**
 * Starts `cookie`'s person's own export, and lets their store's own alarm
 * (core's subclass, its host core's) write it: at most 10 alarms. Its id.
 */
const ownExported = async (cookie: string, personId: string) => {
  const started = await request(cookie, brainOwnExportPath, {
    method: "POST",
  });
  const { id } = startedSchema.parse(await started.json());
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
    `person:${personId}`
  );
  for (let alarms = 0; alarms < 10; alarms += 1) {
    // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
    const shown = await ownStatusOf(cookie);
    if (shown?.state !== "writing") {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
    await ownAlarmRun(store);
  }
  return id;
};

/** The SHA-256 of `text`, in hex: how a person's own part of the bucket is named. */
const sha256 = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The keys of `personId`'s own exports' files, as the bucket lists them. */
const ownExportKeys = async (personId: string): Promise<string[]> => {
  const listed = await env.BRAIN_OBJECTS.list({
    prefix: `people/${await sha256(personId)}/exports/`,
  });
  return listed.objects.map(({ key }) => key);
};

describe(
  "a person's own export over core's route",
  { timeout: 120_000 },
  () => {
    // GRA-1839 threats 1, 2, 9: theirs alone to start, follow and
    // download, on record on them, by ids only.
    it("lets a person export and download what only they may read, and nobody else, an admin and staff among them, reach it", async () => {
      const member = await signedInWithRole(idp, "user");
      const admin = await signedInWithRole(idp, "admin");
      const staff = await signedIn(idp, "grasp-staff", staffPerson());
      const marker = `own${crypto.randomUUID().replaceAll("-", "")}`;
      const company = `company${crypto.randomUUID().replaceAll("-", "")}`;
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: "1",
        text: `My own ${marker}`,
        readers: { kind: "owner", personId: member.userId },
      });
      await sharedSourceUntilDone(`The company's ${company}`);

      let id = "";
      let bodies: string[] = [];
      const events = await auditedDuring(async () => {
        id = await ownExported(member.session, member.userId);
        const status = await ownStatusOf(member.session);
        bodies = [];
        for (const file of status?.files ?? []) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          const downloaded = await request(member.session, ownFileOf(id, file));
          expect(downloadHeaders(downloaded)).toStrictEqual(asDownloaded);
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          bodies.push(await downloaded.text());
        }
      });
      const all = bodies.join("\n");
      const exportEvents = events.filter(({ action }) =>
        action.startsWith("brain.export.")
      );

      // Anyone else: their own (none), or not found, alike.
      const others = await Promise.all([
        request(admin.session, ownFileOf(id, "manifest.json")),
        request(admin.session, ownFileOf(crypto.randomUUID(), "manifest.json")),
        request(admin.session, queryOfCompany(id)),
        request(staff, brainOwnExportPath),
        request(staff, ownFileOf(id, "manifest.json")),
        request("", ownFileOf(id, "manifest.json")),
        request(member.session, ownFileOf(id, "manifest.json"), {
          site: "cross-site",
        }),
        request(member.session, brainOwnExportPath, {
          method: "POST",
          site: "cross-site",
        }),
        request(member.session, brainOwnExportPath, {
          method: "POST",
          site: null,
          origin: siblingOrigin,
        }),
      ]);

      expect({
        marker: all.includes(marker),
        company: all.includes(company),
        adminSees: await ownStatusOf(admin.session),
        others: others.map(({ status }) => status),
        actions: exportEvents.map(({ action }) => action),
        on: [...new Set(exportEvents.map(({ target }) => target?.id))],
        answeredWith: exportEvents.find(
          ({ action }) => action === "brain.export.answered"
        )?.detail,
        named: JSON.stringify(exportEvents).includes(marker),
      }).toStrictEqual({
        marker: true,
        company: false,
        adminSees: null,
        // Staff as an admin: their own export (none), and not found.
        others: [404, 404, 404, 200, 404, 401, 403, 403, 403],
        actions: [
          "brain.export.asked",
          "brain.export.answered",
          ...bodies.map(() => "brain.export.downloaded"),
        ],
        on: [member.userId],
        answeredWith: { scope: "own", outcome: "started", exportId: id },
        named: false,
      });
    });

    it("refuses saved links to a personal export after a source it holds is removed", async () => {
      const member = await signedInWithRole(idp, "user");
      const upload = {
        source: { producer: "upload", id: crypto.randomUUID() },
        readers: { kind: "owner", personId: member.userId },
      } as const;
      await addSource(env, { ...upload, change: "1", text: "My upload" });
      const id = await ownExported(member.session, member.userId);
      const before = await ownStatusOf(member.session);
      expect(before?.files).toContain("part-0000.jsonl");
      await removeSource(env, upload);
      await expect(ownStatusOf(member.session)).resolves.toStrictEqual({
        id,
        state: "expired",
        files: [],
      });
      const responses = await Promise.all(
        (before?.files ?? []).map(
          async (file) => await request(member.session, ownFileOf(id, file))
        )
      );
      expect(responses.map(({ status }) => status)).toStrictEqual([404, 404]);
    });

    // #2221: deleting a chat erases its turns by the chat's key alone. An
    // export holding a turn is stale then, and serves nothing.
    it("makes a person's own export holding a chat's turns stale once the chat is deleted", async () => {
      const member = await signedInWithRole(idp, "user");
      const chatId = crypto.randomUUID();
      for (const answerId of [1, 2]) {
        // oxlint-disable-next-line no-await-in-loop -- one turn at a time
        await addSource(env, {
          source: chatTurnSource(member.userId, chatId, answerId),
          change: "answer",
          text: `A question of mine, turn ${answerId}`,
          readers: { kind: "owner", personId: member.userId },
          group: chatSource(member.userId, chatId),
        });
      }
      const id = await ownExported(member.session, member.userId);
      const before = await ownStatusOf(member.session);
      await eraseChat(env, member.userId, chatId);
      const after = await ownStatusOf(member.session);
      const served = await request(
        member.session,
        ownFileOf(id, "manifest.json")
      );
      expect({
        before: before?.state,
        after: [after?.id === id, after?.state],
        served: served.status,
      }).toStrictEqual({
        before: "done",
        after: [true, "erased"],
        served: 404,
      });
    });

    // A person is told their latest attempt failed: the status is their most
    // recent export, whatever its state, never an older finished one.
    it("shows a person their latest export when it failed, not an older one that finished", async () => {
      const member = await signedInWithRole(idp, "user");
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: "1",
        text: "Mine alone",
        readers: { kind: "owner", personId: member.userId },
      });
      const first = await ownExported(member.session, member.userId);
      // The next one finds the file it is to read gone: it fails.
      const started = await request(member.session, brainOwnExportPath, {
        method: "POST",
      });
      const { id: second } = startedSchema.parse(await started.json());
      const sources = await env.BRAIN_OBJECTS.list({
        prefix: `people/${await sha256(member.userId)}/sources/`,
      });
      await env.BRAIN_OBJECTS.delete(sources.objects.map(({ key }) => key));
      const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
        `person:${member.userId}`
      );
      for (let alarms = 0; alarms < 10; alarms += 1) {
        // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
        const shown = await ownStatusOf(member.session);
        if (shown?.state !== "writing") {
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- an alarm at a time
        await ownAlarmRun(store);
      }
      const shown = await ownStatusOf(member.session);
      expect({
        older: first !== second,
        shown: [shown?.id === second, shown?.state, shown?.files],
      }).toStrictEqual({
        older: true,
        shown: [true, "failed", []],
      });
    });

    // GRA-1839 threat 6 and the acceptance criterion: by listing the bucket.
    it("leaves no file of a person's own export in the bucket once they are erased", async () => {
      const member = await signedInWithRole(idp, "user");
      await addSource(env, {
        source: { producer: "upload", id: crypto.randomUUID() },
        change: "1",
        text: "Mine alone",
        readers: { kind: "owner", personId: member.userId },
      });
      await ownExported(member.session, member.userId);
      const before = await ownExportKeys(member.userId);
      const erase = async () =>
        await erasePerson(env, {
          personId: member.userId,
          reason: "person_erased",
        });
      const first = await erase();
      await ageOwnErasure(member.userId);
      const done = await erase();
      expect({
        before: before.length > 0,
        answered: [first, done],
        after: await ownExportKeys(member.userId),
      }).toStrictEqual({
        before: true,
        answered: ["still_deleting", "erased"],
        after: [],
      });
    });
  }
);
