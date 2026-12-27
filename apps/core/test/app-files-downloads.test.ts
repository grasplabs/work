import { fileLimits } from "@grasp-os/shared/app-file-limits";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import { pageLimits } from "@grasp-os/shared/page-limits";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import { signInConfig } from "../src/auth/config.ts";
import type { DataStore } from "../src/data-stores/data-store.ts";
import {
  finishClaimMs,
  purgeGraceMs,
  removalRetryMs,
  sweepPage as sweepPageSize,
} from "../src/data-stores/file-host.ts";
import { StoreHost } from "../src/data-stores/host.ts";
import { savedFilePolicy } from "../src/http/security-headers.ts";
import { withFiles } from "./app-definitions.ts";
import {
  contentOf,
  appsOf,
  answerOf,
  begunFile,
  blobOf,
  claimOf,
  codeOf,
  declaration,
  failingDeletes,
  files,
  gatedReads,
  lossyChunkAnswers,
  onStore,
  pageOf,
  png,
  rawChannel,
  refusal,
  savedFrom,
  sha256,
  statusOf,
  storedObjects,
  sweepIn,
  upload,
  utf8,
} from "./app-files.ts";
import { commitApp } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { countingRequests } from "./database-requests.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { fromOwnFrame, pathOf } from "./page-frames.ts";
import { person as actingPerson } from "./sealed-apps.ts";
import { testAppsOrigin } from "./sign-in-config.ts";
import { callAuth, openRpc, signedIn } from "./sign-in.ts";

// An App's files (spec 9.6, 10.7.5, 32.5) from the threat model (core's
// data-stores/file-host.ts and apps/pages/file-route.ts): a cancellation that
// lost to publication, a request stalled, a deletion with a record still
// holding the file, a cleanup gone stale, an upload that outlived its time, the
// rest of a download after its file was deleted, a person's and a store's
// budgets, and a chunk's write that settled late or not at all.

const idp = mockIdp();
const { openedApp, colleagueOf, releasedApp } = appsOf(idp);

/** Grasp's own address, which alone may frame what an App's address answers. */
const graspOrigin = signInConfig(env)?.origin ?? "";

describe("an App's files", { timeout: 120_000 }, () => {
  it("saves a file through the address core signs for the person's page: core's attachment, framed by Grasp alone, for as long as the address holds", async () => {
    const { page } = await openedApp();
    const bytes = png(64);
    const id = await upload(page.channel, blobOf(bytes, "image/png"));
    const address = await page.save("files", id);

    const saved = await savedFrom(page.own, address);
    const again = await savedFrom(page.own, address);

    expect({
      at: new URL(address).origin,
      status: saved.status,
      disposition: saved.headers.get("content-disposition")?.split(";")[0],
      sniffed: saved.headers.get("x-content-type-options"),
      policy: saved.headers.get("content-security-policy"),
      bytes: new Uint8Array(await saved.arrayBuffer()),
      again: [again.status, await again.bytes()],
    }).toStrictEqual({
      at: page.own.address,
      status: 200,
      disposition: "attachment",
      sniffed: "nosniff",
      policy: savedFilePolicy(graspOrigin),
      bytes,
      again: [200, bytes],
    });
  });

  it("saves nothing through an address followed for another file, by another person, at another App's address, without the cookie, by the App's own frame, as a fetch, as a tab, or past its time", async () => {
    const { builder, app, client, api, page } = await openedApp();
    const colleague = await colleagueOf(builder, app);
    // The same person, at the address of another App of theirs.
    const another = await releasedApp(builder);
    const elsewhere = await pageOf(builder, another.app);
    const id = await upload(page.channel, blobOf(png(64), "image/png"));
    const other = await upload(page.channel, blobOf(png(65), "image/png"));
    // The colleague reads the file too, through a note: an address of
    // their own saves it, so only the address they were handed is wrong.
    const note = await client.mutation(api.create, { title: "Shared" });
    await client.mutation(api.attachFile, { id: note, file: { id } });
    const colleagueOwn = await savedFrom(
      colleague.page.own,
      await colleague.page.save("files", id)
    );
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    try {
      const address = await page.save("files", id);
      const outcomes = {
        otherFile: await savedFrom(page.own, address.replace(id, other)),
        otherPerson: await savedFrom(colleague.page.own, address),
        otherAddress: await savedFrom(elsewhere.own, address),
        noCookie: await savedFrom(page.own, address, { cookie: null }),
        // The App's own frame, reading it, or following it itself.
        ownFetch: await fromOwnFrame(page.own, pathOf(address)),
        ownNavigation: await savedFrom(page.own, address, {
          "sec-fetch-site": "same-origin",
        }),
        // Another site's script, with the cookie.
        fetch: await savedFrom(page.own, address, {
          "sec-fetch-mode": "cors",
          "sec-fetch-dest": "empty",
        }),
      };
      const asTab = await savedFrom(page.own, address, {
        "sec-fetch-dest": "document",
      });
      // Past the time the address itself says it holds until.
      vi.setSystemTime(Number(new URL(address).searchParams.get("until")) + 1);
      const pastItsTime = await savedFrom(page.own, address);
      const statuses = Object.fromEntries(
        await Promise.all(
          Object.entries(outcomes).map(
            async ([why, response]): Promise<[string, [number, string]]> => [
              why,
              [response.status, await response.text()],
            ]
          )
        )
      );
      await colleagueOwn.body?.cancel();
      await asTab.body?.cancel();

      expect({
        colleagueOwn: colleagueOwn.status,
        ...statuses,
        asTab: [
          asTab.status,
          asTab.headers.get("location")?.endsWith(`/apps/${app}`),
        ],
        pastItsTime: pastItsTime.status,
      }).toStrictEqual({
        colleagueOwn: 200,
        // What a host no App has answers: a document, which the page's
        // hidden frame loads, so the page tells the person.
        otherFile: [404, "Not found"],
        otherPerson: [404, "Not found"],
        otherAddress: [404, "Not found"],
        noCookie: [404, "Not found"],
        ownFetch: [403, expect.any(String)],
        ownNavigation: [403, expect.any(String)],
        fetch: [403, expect.any(String)],
        asTab: [303, true],
        pastItsTime: 404,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves through an address the page asked for after its person signed in again elsewhere, though the frame's cookie is still of the session before", async () => {
    const { builder, app, page } = await openedApp();
    const bytes = png(64);
    const id = await upload(page.channel, blobOf(bytes, "image/png"));
    // The page's connection now runs on the person's new session; the
    // frame keeps the cookie it entered with.
    const again = await signedIn(idp, "microsoft", builder.person);
    const { core } = await openRpc(again);
    const api = core.authenticate();
    const { artifact, version } = await api.pages.open(app);
    const address = await api.pages.saveFile(
      app,
      { artifact, version },
      "files",
      id
    );

    const saved = await savedFrom(page.own, address);

    expect({
      status: saved.status,
      bytes: new Uint8Array(await saved.arrayBuffer()),
    }).toStrictEqual({ status: 200, bytes });
  });

  it("refuses an address core didn't sign before counting or reading anything, as a host with no App answers, logging nothing, the person's requests of the App untouched", async () => {
    // The bucket fills again with time (`pageLimits.requests`): the clock
    // stopped, what is admitted is exact.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const logged = vi.spyOn(console, "info");
    try {
      const { page } = await openedApp();
      const id = await upload(page.channel, blobOf(png(64), "image/png"));
      const address = new URL(await page.save("files", id));
      const unsigned = new URL(address);
      unsigned.searchParams.set("mac", "A".repeat(43));
      const bare = new URL(address);
      bare.search = "";
      // The same request at an address no App has.
      const noApp = {
        ...page.own,
        address: testAppsOrigin.replace("*", "abcdefghijklmnop"),
      };
      const answered = async (
        frame: typeof page.own,
        at: URL
      ): Promise<{ answer: [number, string]; read: string[] }> => {
        const { db, asked } = countingRequests();
        const response = await savedFrom(
          frame,
          at.href,
          {},
          { ...env, DB: db }
        );
        return {
          answer: [response.status, await response.text()],
          read: [...asked],
        };
      };
      const elsewhere = await answered(noApp, bare);
      const outcomes = {
        unsigned: await answered(page.own, unsigned),
        bare: await answered(page.own, bare),
      };
      // As many more as the person may ask of the App at once.
      for (let sent = 0; sent < pageLimits.requests.burst; sent += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after another, as a frame sends them
        const response = await savedFrom(page.own, unsigned.href);
        // oxlint-disable-next-line no-await-in-loop -- one after another
        await response.body?.cancel();
      }
      const signed = await savedFrom(page.own, address.href);
      await signed.body?.cancel();
      const refusedSaves = logged.mock.calls.filter(
        ([fields]: unknown[]) =>
          typeof fields === "object" &&
          fields !== null &&
          Reflect.get(fields, "event") === "app_host.save_refused"
      );

      expect({
        ...outcomes,
        signed: signed.status,
        refusedSaves,
      }).toStrictEqual({
        unsigned: elsewhere,
        bare: elsewhere,
        signed: 200,
        refusedSaves: [],
      });
      expect(elsewhere.answer).toStrictEqual([404, "Not found"]);
    } finally {
      logged.mockRestore();
      vi.useRealTimers();
    }
  });

  it("signs no address for a file the person can't read, nor for a name that isn't core's", async () => {
    const { builder, app, page } = await openedApp();
    const colleague = await colleagueOf(builder, app);
    const id = await upload(page.channel, blobOf(png(64), "image/png"));

    const refused = {
      notTheirs: await codeOf(colleague.page.save("files", id)),
      undeclared: await codeOf(page.save("photos", id)),
      traversal: await codeOf(page.save("../files", id)),
      query: await codeOf(page.save("files", `${id}?until=1`)),
      path: await codeOf(page.save("files", `${id}/../../renew`)),
    };

    expect(refused).toStrictEqual({
      notTheirs: "file.not_found",
      undeclared: "file.operation_denied",
      traversal: "file.invalid",
      query: "file.invalid",
      path: "file.invalid",
    });
  });

  it("delivers none of a download's remaining bytes once its file is deleted", async () => {
    const { page } = await openedApp();
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    const response = await contentOf(page, "files", id);
    const reader = response.body?.getReader();
    const first: ReadableStreamReadResult<Uint8Array> | undefined =
      await reader?.read();
    expect(first?.value?.byteLength).toBe(fileLimits.chunkBytes);
    await page.channel.delete("files", id);
    await expect(reader?.read()).rejects.toThrow("That file isn't available.");
  });

  it("delivers none of a download's remaining bytes once its reader may no longer read it", async () => {
    const { builder, app, client, api, page } = await openedApp();
    const colleague = await colleagueOf(builder, app);
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    const note = await client.mutation(api.create, { title: "Shared" });
    await client.mutation(api.attachFile, {
      id: note,
      file: { id },
    });
    const response = await contentOf(colleague.page, "files", id);
    const reader = response.body?.getReader();
    await reader?.read();
    // Detached: the colleague reads it through no record any more.
    await client.mutation(api.detachFile, {
      id: note,
      file: { id },
    });
    await expect(reader?.read()).rejects.toThrow("That file isn't available.");
  });

  it("delivers none of a download's remaining bytes once its reader signed out", async () => {
    const { builder, page } = await openedApp();
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    const response = await contentOf(page, "files", id);
    const reader = response.body?.getReader();
    await reader?.read();
    await callAuth("/sign-out", builder.session, {});
    await expect(reader?.read()).rejects.toThrow("Sign in to continue.");
  });

  it("delivers none of a download's remaining bytes once another release of its App is current", async () => {
    const { builder, app, page } = await openedApp();
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    const response = await contentOf(page, "files", id);
    const reader = response.body?.getReader();
    await reader?.read();
    // The same files under a second version.
    const { version } = await commitApp(
      builder.api,
      app,
      withFiles(files, {
        "server/notes.ts": `${files.files["server/notes.ts"] ?? ""}\n// The second.\n`,
      })
    );
    await makeLive(env, await builder.api.whoami(), app, version);
    await expect(reader?.read()).rejects.toThrow(
      "That reference belongs to another version"
    );
  });

  it("delivers none of a download's remaining bytes once its release is revoked, and starts none after", async () => {
    const { app, page } = await openedApp();
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    const response = await contentOf(page, "files", id);
    const reader = response.body?.getReader();
    await reader?.read();
    await revokeRelease(
      env,
      await actingPerson("admin"),
      { app: appIdSchema.parse(app), version: 1 },
      "Leaks data"
    );
    await expect(reader?.read()).rejects.toThrow(
      "An admin turned off this version of the App."
    );
    await expect(codeOf(page.channel.describe("files", id))).resolves.toBe(
      "page.revoked"
    );
  });

  it("ends a download that takes longer than a download may", async () => {
    const { page } = await openedApp();
    const id = await upload(
      page.channel,
      blobOf(png(2 * fileLimits.chunkBytes), "image/png")
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const response = await contentOf(page, "files", id);
      const reader = response.body?.getReader();
      await reader?.read();
      vi.setSystemTime(Date.now() + fileLimits.downloadMs + 1);
      await expect(reader?.read()).rejects.toThrow(
        "That file isn't available."
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a file under its checked type's extension, never one a browser would run", async () => {
    const { page } = await openedApp();
    const disposition = async (
      name: string,
      type: string,
      bytes: Uint8Array<ArrayBuffer>
    ) => {
      const id = await upload(page.channel, blobOf(bytes, type), name);
      const response = await contentOf(page, "files", id);
      await response.body?.cancel();
      return {
        disposition: response.headers.get("content-disposition"),
        type: response.headers.get("content-type"),
        policy: response.headers.get("content-security-policy"),
        resourcePolicy: response.headers.get("cross-origin-resource-policy"),
      };
    };
    await expect(
      disposition(
        "Q3-report.html",
        "text/plain",
        utf8("<script>alert(1)</script>")
      )
    ).resolves.toStrictEqual({
      disposition: `attachment; filename="Q3-report.html.txt"; filename*=UTF-8''Q3-report.html.txt`,
      type: "text/plain; charset=utf-8",
      policy: savedFilePolicy(graspOrigin),
      resourcePolicy: "same-origin",
    });
    await expect(
      disposition("it's (final).png", "image/png", png())
    ).resolves.toMatchObject({
      disposition: `attachment; filename="it's (final).png"; filename*=UTF-8''it%27s%20%28final%29.png`,
    });
    // A name with a bidi override or another invisible character is no
    // file's name at all.
    const raw = rawChannel(page);
    const refused = await Promise.all(
      [
        `invoice${String.fromCodePoint(0x20_2e)}txt.exe`,
        `zero${String.fromCodePoint(0x20_0b)}width.png`,
        `c1${String.fromCodePoint(0x85)}.png`,
      ].map(
        async (name) =>
          await answerOf(await raw.begin({ ...declaration(), name }))
      )
    );
    expect(refused).toStrictEqual([
      "file.invalid",
      "file.invalid",
      "file.invalid",
    ]);
  });

  it("holds a person to their unattached files and bytes, and a store to its bytes", async () => {
    const { release } = await openedApp();
    const codes: unknown[] = [];
    await onStore(release, (host, storeId) => {
      const start = (principal: string, size = 64): string =>
        host.files.begin(storeId, principal, "files", {
          ...declaration(),
          size,
        }).file;
      const published = (principal: string, size?: number): void => {
        const file = start(principal, size);
        host.files.publish(
          storeId,
          { userId: principal, staff: false },
          "files",
          file,
          true,
          crypto.randomUUID()
        );
      };
      // As if a record held every file published so far: what the test
      // arranges, since holding is a commit's to do.
      const holdAll = () => {
        host.ctx.storage.sql.exec(
          "UPDATE sdk_files SET expires_at = NULL WHERE state = 'published'"
        );
      };
      const big = fileLimits.bytes;
      for (let file = 0; file < fileLimits.unattachedPerPerson; file += 1) {
        published("one");
      }
      codes.push(
        refusal(() => {
          published("one");
        })
      );
      // One short of the limit, uploads started at once: an open upload
      // holds its slot, so only one may start, and none publish past it.
      for (let file = 1; file < fileLimits.unattachedPerPerson; file += 1) {
        published("three");
      }
      const started = Array.from({ length: fileLimits.openUploads }, () =>
        refusal(() => {
          start("three");
        })
      );
      codes.push(started.filter((code) => code === "admitted").length);
      holdAll();
      const perPerson = Math.floor(fileLimits.personBytes / big);
      for (let file = 0; file < perPerson - 1; file += 1) {
        published("two", big);
        holdAll();
      }
      codes.push(
        refusal(() => {
          published("two", big);
        }),
        refusal(() => {
          published("two", big);
        })
      );
      // The store as a whole, across people each within their own bytes.
      let refused: unknown = "admitted";
      const people =
        Math.ceil(fileLimits.storeBytes / fileLimits.personBytes) + 1;
      for (
        let person = 0;
        person < people && refused === "admitted";
        person += 1
      ) {
        for (
          let file = 0;
          file < perPerson - 1 && refused === "admitted";
          file += 1
        ) {
          refused = refusal(() => {
            published(`many-${person}`, big);
          });
          holdAll();
        }
      }
      codes.push(refused);
    });
    expect(codes).toStrictEqual([
      "file.unattached_limit",
      1,
      "admitted",
      "file.quota_exceeded",
      "file.quota_exceeded",
    ]);
  });

  it("gives chunks a budget of their own, a refused one counting too", async () => {
    const { page } = await openedApp();
    const raw = rawChannel(page);
    const file = crypto.randomUUID();
    // Twice the burst at once: each charged before anything else, so the
    // budget runs out whatever each costs after.
    const statuses = await Promise.all(
      Array.from(
        { length: 2 * fileLimits.chunkRequests.burst },
        async () => await statusOf(raw.put(file, 0, png(10), "0".repeat(64)))
      )
    );
    const limited = statuses.filter((status) => status === 429).length;
    expect(limited).toBeGreaterThan(0);
    expect(limited).toBeLessThanOrEqual(fileLimits.chunkRequests.burst);
  });

  it("keeps a chunk once recorded: a late write removes only its own object", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    // A write admitted, whose bytes are still on their way.
    const admitted: { key: string | null } = { key: null };
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        admitted.key = await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
      }
    );
    // Meanwhile the chunk is sent again, recorded, and the file published.
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    await expect(answerOf(await raw.finish(file))).resolves.toMatchObject({
      state: "published",
    });
    // The late write lands, other bytes: not recorded, its object removed.
    const other = png(100).fill(7, 8);
    await env.FILES.put(admitted.key ?? "", other);
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        const recorded = instance.chunkStored(
          storeId,
          builder.userId,
          file,
          0,
          other.length,
          await sha256(other),
          admitted.key ?? ""
        );
        if (recorded !== "recorded") {
          await env.FILES.delete(admitted.key ?? "");
        }
      }
    );
    // And one sent after publication is refused outright.
    await expect(
      statusOf(raw.put(file, 0, other, await sha256(other)))
    ).resolves.toBe(409);
    const content = await contentOf(page, "files", file);
    const objects = await storedObjects(release);
    expect({
      bytes: await content.bytes(),
      objects: objects.length,
    }).toStrictEqual({
      bytes,
      objects: 1,
    });
  });

  it("records one of two writes of a chunk sent at once, and publishes only what it recorded", async () => {
    const { release, page } = await openedApp();
    const raw = rawChannel(page);
    const mine = png(100);
    const theirs = png(100).fill(9, 8);
    const file = await begunFile(
      await raw.begin({
        ...declaration(),
        size: 100,
        sha256: await sha256(mine),
      })
    );
    const [mineSha256, theirsSha256] = await Promise.all([
      sha256(mine),
      sha256(theirs),
    ]);
    await Promise.all([
      raw.put(file, 0, mine, mineSha256),
      raw.put(file, 0, theirs, theirsSha256),
    ]);
    await expect(answerOf(await raw.status(file))).resolves.toMatchObject({
      received: [0],
    });
    await expect(storedObjects(release)).resolves.toHaveLength(1);
    const finished = await answerOf(await raw.finish(file));
    if (finished === "file.content_mismatch") {
      // The other write was recorded: rejected, never published.
      return;
    }
    const content = await contentOf(page, "files", file);
    await expect(content.bytes()).resolves.toStrictEqual(mine);
  });

  it("keeps a chunk sent again while its first write still ran, whichever is recorded first", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    // The first write's request timed out at the page but ran on in core:
    // while the chunk sent again is being stored, the first records it.
    let firstRecorded: string | undefined;
    const recordFirst = async (): Promise<void> => {
      await runInDurableObject(
        env.DATA_STORES.getByName(storeId),
        async (instance: DataStore) => {
          const key = await instance.admitChunk(
            storeId,
            builder.userId,
            "files",
            file,
            0,
            bytes.length
          );
          await env.FILES.put(key ?? "", bytes);
          firstRecorded = instance.chunkStored(
            storeId,
            builder.userId,
            file,
            0,
            bytes.length,
            sha,
            key ?? ""
          );
        }
      );
    };
    const racing = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "put") {
          return async (...args: Parameters<R2Bucket["put"]>) => {
            await recordFirst();
            return await target.put(...args);
          };
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const again = await raw.put(file, 0, bytes, sha, { ...env, FILES: racing });
    // The chunk sent again is kept, not cancelled: its own object removed,
    // the first write's the chunk's, and the upload goes on.
    expect({
      status: again.status,
      answer: await again.json(),
      firstRecorded,
    }).toStrictEqual({
      status: 200,
      answer: { kept: true },
      firstRecorded: "recorded",
    });
    await expect(storedObjects(release)).resolves.toHaveLength(1);
    await expect(answerOf(await raw.finish(file))).resolves.toMatchObject({
      state: "published",
    });
  });

  it("keeps a chunk whose recording committed though its answer was lost", async () => {
    const { release, page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    // The store records the chunk; its answer never reaches the route.
    const stores = new Proxy(env.DATA_STORES, {
      get: (target, property) => {
        if (property === "getByName") {
          return (name: string) => lossyChunkAnswers(target.getByName(name));
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const sent = await raw.put(file, 0, bytes, sha, {
      ...env,
      DATA_STORES: stores,
    });
    // Kept: the store recorded this write's object, which stays.
    expect({ status: sent.status, answer: await sent.json() }).toStrictEqual({
      status: 200,
      answer: { kept: true },
    });
    await expect(storedObjects(release)).resolves.toHaveLength(1);
    await expect(answerOf(await raw.finish(file))).resolves.toMatchObject({
      state: "published",
    });
    const content = await contentOf(page, "files", file);
    await expect(content.bytes()).resolves.toStrictEqual(bytes);
  });

  it("removes a write's object once it had time to settle, when neither its recording nor the check after answered", async () => {
    const { release, page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    // Neither the recording nor the check after reaches the store: the
    // route can't tell whether the chunk is recorded, so its object stays.
    const unreachable = new Proxy(env.DATA_STORES, {
      get: (target, property) => {
        if (property === "getByName") {
          return (name: string) =>
            new Proxy(target.getByName(name), {
              get: (stub, method) => {
                const value: unknown = Reflect.get(stub, method);
                if (typeof value !== "function") {
                  return value;
                }
                if (method === "chunkStored" || method === "chunkKey") {
                  return async () => {
                    await Promise.resolve();
                    throw new Error("The connection was reset.");
                  };
                }
                // A stub's methods are called on it, never bound.
                return async (...args: unknown[]) => {
                  const answer: unknown = await Reflect.apply(
                    value,
                    stub,
                    args
                  );
                  return answer;
                };
              },
            });
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const lost = await raw.put(file, 0, bytes, sha, {
      ...env,
      DATA_STORES: unreachable,
    });
    await lost.body?.cancel();
    // Sent again, recorded, and published: the first write's object stays.
    const sent = await raw.put(file, 0, bytes, sha);
    await sent.body?.cancel();
    await expect(answerOf(await raw.finish(file))).resolves.toMatchObject({
      state: "published",
    });
    const before = await storedObjects(release);

    await sweepIn(release, purgeGraceMs + 1);

    const after = await storedObjects(release);
    expect({ before: before.length, after: after.length }).toStrictEqual({
      before: 2,
      after: 1,
    });
    const content = await contentOf(page, "files", file);
    await expect(content.bytes()).resolves.toStrictEqual(bytes);
  });

  it("removes a losing write's object once it had time to settle, though its writer never did", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const admitted: { key: string | null } = { key: null };
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        admitted.key = await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
      }
    );
    // Another write of the chunk is recorded first; this one's bytes land
    // after, and it loses, but its writer never removes them.
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    await env.FILES.put(admitted.key ?? "", bytes);
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      (instance: DataStore) => {
        instance.chunkStored(
          storeId,
          builder.userId,
          file,
          0,
          bytes.length,
          sha,
          admitted.key ?? ""
        );
      }
    );
    const before = await storedObjects(release);
    await sweepIn(release, purgeGraceMs + 1);
    const after = await storedObjects(release);
    expect({ before: before.length, after: after.length }).toStrictEqual({
      before: 2,
      after: 1,
    });
  });

  it("removes every byte of an upload under way when its App's data is reset, a chunk landing after included", async () => {
    const { app, release, page, builder, admin } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const admitted: { key: string | null } = { key: null };
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        admitted.key = await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
      }
    );

    await admin.api.apps.resetData(app, "Notes");
    // The chunk's bytes land only now, and its writer never removes them.
    await env.FILES.put(admitted.key ?? "", bytes);
    const recorded = await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      (instance: DataStore) =>
        instance.chunkStored(
          storeId,
          builder.userId,
          file,
          0,
          bytes.length,
          sha,
          admitted.key ?? ""
        )
    );
    await sweepIn(release, purgeGraceMs + 1);
    const events = await allEvents();

    expect({
      recorded,
      left: await storedObjects(release),
      deleted: events.find(
        ({ action, target }) =>
          action === "store.reset" && target?.id === storeId
      )?.detail.files,
    }).toStrictEqual({ recorded: "ended", left: [], deleted: 1 });
  });

  it("removes again a write's object that lands after the alarm removed it", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const admitted: { key: string | null } = { key: null };
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        admitted.key = await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
      }
    );
    await sweepIn(release, purgeGraceMs + 1);
    // Its put lands only now, and its writer never removes it.
    await env.FILES.put(admitted.key ?? "", bytes);
    await sweepIn(release, purgeGraceMs + 2);
    await expect(storedObjects(release)).resolves.toStrictEqual([]);
  });

  it("tries again at the alarm's next try to remove a write's object whose removal failed", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const admitted: { key: string | null } = { key: null };
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore) => {
        admitted.key = await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
      }
    );
    // Its put lands, and its writer never records it.
    await env.FILES.put(admitted.key ?? "", bytes);
    const due: {
      failed?: unknown;
      next: number | null;
      alarm: number | null;
      now: number;
    } = { next: null, alarm: null, now: 0 };
    // The write's lifetime, and leeway for the test's own time.
    const writeLifetime = 60 * 60_000;
    const retrySlackMs = 5000;
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (_instance, state) => {
        const host = new StoreHost(state, { ...env, FILES: failingDeletes });
        try {
          await host.files.sweep(storeId, Date.now() + purgeGraceMs + 1);
        } catch (error) {
          due.failed = error;
        }
        due.next = host.files.nextDue();
        // The store's activity sets the alarm again (a commit, a chunk):
        // the failed removal stays a retry's wait away all the same.
        await state.storage.deleteAlarm();
        await host.schedule();
        due.alarm = await state.storage.getAlarm();
        due.now = Date.now();
      }
    );
    const kept = await storedObjects(release);
    // Past the retry's wait, R2 working again.
    await sweepIn(release, purgeGraceMs + removalRetryMs + 2);
    expect({
      failed: due.failed instanceof Error,
      // Due again a retry's wait after it was tried: never only once the
      // write could no longer land.
      dueSoon: (due.next ?? Number.POSITIVE_INFINITY) < due.now + writeLifetime,
      // Nor at every alarm the store's activity brings forward.
      alarmWaits: (due.alarm ?? 0) - due.now >= removalRetryMs - retrySlackMs,
      kept: kept.length,
      after: await storedObjects(release),
    }).toStrictEqual({
      failed: true,
      dueSoon: true,
      alarmWaits: true,
      kept: 1,
      after: [],
    });
  });

  it("tries a failed removal again only after the retry's wait, however often the alarm comes", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const tried = { deletes: 0 };
    const counted = new Proxy(env.FILES, {
      get: (target, property) => {
        if (property === "delete") {
          return async () => {
            tried.deletes += 1;
            await Promise.resolve();
            throw new Error("R2 is unavailable.");
          };
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    const seen: number[] = [];
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (instance: DataStore, state) => {
        await instance.admitChunk(
          storeId,
          builder.userId,
          "files",
          file,
          0,
          bytes.length
        );
        const host = new StoreHost(state, { ...env, FILES: counted });
        const at = Date.now() + purgeGraceMs + 1;
        // The first sweep tries and fails; one a second later, as a busy
        // store's alarm comes, tries nothing; one past the wait tries again.
        for (const offset of [0, 1000, removalRetryMs + 1]) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- one sweep after another
            await host.files.sweep(storeId, at + offset);
          } catch {
            // Its removal failed, as arranged.
          }
          seen.push(tried.deletes);
        }
      }
    );
    expect(seen).toStrictEqual([1, 1, 2]);
  });

  it("tries again a failed removal behind a full page of writes removed already and kept for late puts", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const admit = async (): Promise<string> => {
      const admitted: { key: string | null } = { key: null };
      await runInDurableObject(
        env.DATA_STORES.getByName(storeId),
        async (instance: DataStore) => {
          admitted.key = await instance.admitChunk(
            storeId,
            builder.userId,
            "files",
            file,
            0,
            bytes.length
          );
        }
      );
      return admitted.key ?? "";
    };
    // More writes than a page, never recorded, removed by the alarm and
    // kept, as removed writes are, until a write could no longer land.
    for (let write = 0; write <= sweepPageSize; write += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time
      await admit();
    }
    await sweepIn(release, purgeGraceMs + 1);
    // A later write whose object lands, and whose removal fails.
    const late = await admit();
    await env.FILES.put(late, bytes);
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (_instance, state) => {
        const host = new StoreHost(state, { ...env, FILES: failingDeletes });
        try {
          await host.files.sweep(storeId, Date.now() + purgeGraceMs + 2);
        } catch {
          // Its removal failed, as arranged.
        }
      }
    );
    const kept = await storedObjects(release);
    await sweepIn(release, purgeGraceMs + removalRetryMs + 3);
    expect({ kept, after: await storedObjects(release) }).toStrictEqual({
      kept: [late],
      after: [],
    });
  });

  it("ends only its own finish claim, never one another finish took once its own expired", async () => {
    const { release, page, builder } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    const storeId = storeIdSchema.parse(release.store?.storeId);
    const seen: { stale?: unknown; afterOwn?: unknown } = {};
    await runInDurableObject(
      env.DATA_STORES.getByName(storeId),
      async (_instance, state) => {
        const host = new StoreHost(state, env);
        const first = claimOf(
          await host.files.publishable(storeId, builder.userId, "files", file)
        );
        // The first check runs past its claim: the next finish claims it.
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          vi.setSystemTime(Date.now() + finishClaimMs + 1);
          const second = claimOf(
            await host.files.publishable(storeId, builder.userId, "files", file)
          );
          const third = host.files.publishable(
            storeId,
            builder.userId,
            "files",
            file
          );
          const waiting = async () =>
            await Promise.race([
              third.then(() => "answered"),
              scheduler.wait(100).then(() => "waiting"),
            ]);
          // The first check, late, ends its own claim: not the second's.
          host.files.abandonFinish(file, first);
          seen.stale = await waiting();
          host.files.abandonFinish(file, second);
          seen.afterOwn = await waiting();
        } finally {
          vi.useRealTimers();
        }
      }
    );
    expect(seen).toStrictEqual({ stale: "waiting", afterOwn: "answered" });
  });

  it("checks an upload's bytes once however many finishes arrive at once, answering each with the file", async () => {
    const { page } = await openedApp();
    const raw = rawChannel(page);
    const bytes = png(100);
    const sha = await sha256(bytes);
    const file = await begunFile(
      await raw.begin({ ...declaration(), size: bytes.length, sha256: sha })
    );
    await expect(statusOf(raw.put(file, 0, bytes, sha))).resolves.toBe(200);
    const { promise: open, resolve: letThrough } =
      Promise.withResolvers<null>();
    const { seen, reading } = gatedReads(open);
    const gated = { ...env, FILES: reading };
    const first = raw.finish(file, gated);
    await vi.waitFor(() => {
      expect(seen.reads).toBe(1);
    });
    const second = raw.finish(file, gated);
    // The second has reached the store, where it waits for the first.
    await scheduler.wait(250);
    letThrough(null);
    const [firstFinished, secondFinished] = await Promise.all([first, second]);
    const answers = await Promise.all([
      answerOf(firstFinished),
      answerOf(secondFinished),
    ]);
    expect({
      reads: seen.reads,
      answers: answers.map((answer) =>
        typeof answer === "object" && answer !== null && "state" in answer
          ? answer.state
          : answer
      ),
    }).toStrictEqual({ reads: 1, answers: ["published", "published"] });
  });
});
