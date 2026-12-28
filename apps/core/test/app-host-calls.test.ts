import { appFilesPath } from "@grasp-os/shared/app-file-limits";
import { requestErrors } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageLimits } from "@grasp-os/shared/page-limits";
import {
  appFunctionPath,
  pageErrors,
  pageProblemsPath,
  pageRenewPath,
  pageSignedOutPath,
} from "@grasp-os/shared/pages";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { apiOf } from "./notes-client-app.ts";
import {
  clientFor,
  eventually,
  memberOf,
  mockSessionIdp,
  openedApp,
  reading,
  requestOf,
  shown,
} from "./page-client.ts";
import {
  cookieOf,
  closedWith,
  enteredFrame,
  fromOwnFrame,
  frameSocket,
  reported,
} from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { livePushes, notesApp, notesFiles } from "./preview-drafts.ts";
import {
  chatWithDraft,
  outcome as callOutcome,
  requestFor,
} from "./previews.ts";
import { person as sealedPerson } from "./sealed-apps.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  callAuth,
  openRpc,
  outcome,
  refusalCode,
  signedIn,
  signedInApi,
} from "./sign-in.ts";

// What an App's frame asks of its App at the App's own address
// (apps/pages/address-route.ts, apps/pages/frame-rpc.ts), from the threat
// model of moving it there off Grasp's page: its calls and live queries over
// its socket, its streams, files and problems as requests of its own. The
// ways it can fail:
//
// - Someone other than the person the address's cookie names calling:
//   no cookie, another App's address's cookie, a person no longer let
//   in, a session gone.
// - Another site's page, another App's frame or Grasp's own page opening
//   the socket with the browser's cookie.
// - A frame picking what its calls run on: a mark made up, another
//   address's, another tab's; a draft's address reaching the App's real
//   data, or the published address its draft.
// - A frame of one App reaching another App's functions.
// - A release revoked while its frame runs: every call and push stops.
// - A session ending under a running frame: the frame renews its cookie
//   for the same person alone, and nobody else's key renews it.

const idp = mockSessionIdp();

/** Whether a socket was refused before it opened, and its status. */
const refusedUpgrade = async (
  opening: Promise<unknown>
): Promise<string | undefined> => {
  try {
    await opening;
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** The status and code a request of the frame's own was answered with. */
const answered = async (
  response: Response
): Promise<{ status: number; code?: unknown }> => {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Not core's refusal: a status alone.
  }
  const code: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, "code")
      : undefined;
  return code === undefined
    ? { status: response.status }
    : { status: response.status, code };
};

/** What a call answered: its value, or the code it failed or was refused with. */
const answerOf = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    return callOutcome(await call);
  } catch (error) {
    return refusalCode(error);
  }
};

/** A live query's call of the Notes App's list, as its client follows it. */
const listRequest = (opened: Awaited<ReturnType<typeof openedApp>>) =>
  requestOf(apiOf(opened.release).list, { pagination: {} });

/**
 * The sockets `userId`'s object holds for them now, a tab's connections
 * and a frame's apart (rpc/person-connections.ts).
 */
const heldSockets = async (userId: string) =>
  await runInDurableObject(
    workspace(env, personalWorkspaceId(userId)),
    (_instance, state) => ({
      connection: state.getWebSockets("connection").length,
      frame: state.getWebSockets("frame").length,
    })
  );

describe(
  "an App's frame calling its App at the App's own address",
  { timeout: 120_000 },
  () => {
    it("calls and follows its App as the person its address's cookie names, each frame its own", async () => {
      const opened = await openedApp();
      const api = apiOf(opened.release);
      const { client: builder } = clientFor(opened.frame);
      const { client: member } = await memberOf(opened);
      const live = reading(member, api.list, { pagination: {} });

      await builder.mutation(api.create, { title: "The builder's" });
      await member.mutation(api.create, { title: "The member's" });

      // The notes are each one's own (`owner`): who calls is the cookie's.
      await eventually(() => {
        expect(shown(live.now())).toStrictEqual(["The member's"]);
      });
      const builderList = await builder.query(api.list, { pagination: {} });
      expect(builderList.items.map(({ title }) => title)).toStrictEqual([
        "The builder's",
      ]);
      live.stop();
    });

    it("opens a socket only for its own address's document, never another site's page, another App's frame or Grasp's own page", async () => {
      const opened = await openedApp();
      const other = await openedApp();

      const fromGrasp = await refusedUpgrade(
        frameSocket(opened.frame, { origin: clientOrigin })
      );
      const fromOtherApp = await refusedUpgrade(
        frameSocket(opened.frame, { origin: other.frame.address })
      );
      const fromElsewhere = await refusedUpgrade(
        frameSocket(opened.frame, { origin: "https://attacker.example" })
      );
      const own = await refusedUpgrade(frameSocket(opened.frame));

      expect({ fromGrasp, fromOtherApp, fromElsewhere, own }).toStrictEqual({
        fromGrasp: "Expected a WebSocket, got 403",
        fromOtherApp: "Expected a WebSocket, got 403",
        fromElsewhere: "Expected a WebSocket, got 403",
        own: undefined,
      });
    });

    it("closes a socket at once without its address's cookie, with another App's address's, or for someone no longer let in", async () => {
      const opened = await openedApp();
      const other = await openedApp();
      const { member, them, frame: memberFrame } = await memberOf(opened);

      const noCookie = await closedWith(opened.frame, { cookie: "" });
      const otherCookie = await closedWith(opened.frame, {
        cookie: other.frame.cookie,
      });
      await opened.builder.api.apps.members.remove(opened.app, them);
      const unshared = await closedWith(memberFrame);
      // Nor does the page open the App for them any more.
      const reopened = await outcome(member.api.pages.open(opened.app));

      expect({ noCookie, otherCookie, unshared, reopened }).toStrictEqual({
        // The session gone: the runtime renews its cookie, then connects
        // again (`renew` below), which no other address's cookie does.
        noCookie: 4401,
        otherCookie: 4401,
        // Not theirs here: the runtime stops, and the page says why.
        unshared: 4403,
        reopened: "app.not_found",
      });
    });

    it("decides a call on the build core marked at this address alone: none, a made-up mark or another App's is code core didn't serve, and another tab's gives nothing more", async () => {
      const opened = await openedApp();
      const other = await openedApp();
      const { frame: memberFrame } = await memberOf(opened);
      const list = listRequest(opened);
      const listed = async (
        frame: AppFrame,
        build: string | null
      ): Promise<string> => {
        const { api } = await frameSocket(frame, { build });
        return await outcome(api.call(list));
      };

      const outcomes = {
        own: await listed(opened.frame, opened.frame.build ?? null),
        none: await listed(opened.frame, null),
        madeUp: await listed(opened.frame, "1.made-up"),
        otherApp: await listed(opened.frame, other.frame.build ?? null),
        // Another tab's mark of the same App, replayed by the member's frame:
        // it is the member's call, on the build they run as well.
        otherTab: await listed(memberFrame, opened.frame.build ?? null),
      };

      expect(outcomes).toStrictEqual({
        own: "ok",
        none: "page.unreviewed",
        madeUp: "page.unreviewed",
        otherApp: "page.unreviewed",
        otherTab: "ok",
      });
    });

    it("keeps a draft's address and the published one apart: each runs only its own kind of build, and the draft's frame writes only the draft's store", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      // The draft has a query the App's release doesn't.
      const { revision } = await chatWithDraft(builder, app, {
        "server/notes.ts": `${notesFiles("drafted").files["server/notes.ts"] ?? ""}
export const drafted = query({ args: {}, returns: v.string(), handler: () => "the draft's" });
`,
      });
      const at = { app, revision };
      const preview = await enteredFrame(
        await builder.api.apps.preview.open(app)
      );
      const published = await enteredFrame(await builder.api.pages.open(app));
      const draftCreate = await requestFor(at, "notes.create", {
        title: "Drafted",
      });
      const draftTitles = await requestFor(at, "notes.titles");
      const releasedTitles = await requestFor(
        { ...at, revision: { appVersion: 1 } },
        "notes.titles"
      );

      // A draft's address with no draft's build, or a release's: nothing.
      const draftNone = await closedWith(preview, { build: null });
      const draftReleased = await closedWith(preview, {
        build: published.build ?? null,
      });
      // The published address with a draft's build: code core didn't serve
      // there, which never runs the draft.
      const { api: publishedWithDraft } = await frameSocket(published, {
        build: preview.build ?? null,
      });
      const crossed = await answerOf(
        publishedWithDraft.call(await requestFor(at, "notes.drafted"))
      );
      // Each on its own address, with its own build.
      const { api: draft } = await frameSocket(preview);
      const created = callOutcome(await draft.call(draftCreate));
      const { api: real } = await frameSocket(published);

      expect({
        draftNone,
        draftReleased,
        crossed,
        created: typeof created,
        draft: callOutcome(await draft.call(draftTitles)),
        real: callOutcome(await real.call(releasedTitles)),
      }).toStrictEqual({
        draftNone: 4409,
        draftReleased: 4409,
        crossed: "page.unreviewed",
        created: "string",
        draft: ["Drafted"],
        real: [],
      });
    });

    it("answers a stream, a file or a problem only to its own address's request with its cookie, and never another App's path", async () => {
      const opened = await openedApp();
      const other = await openedApp();
      const body = {
        method: "POST",
        body: JSON.stringify({}),
      } as const;
      const json = { "content-type": "application/json" };
      const start = `${appFunctionPath}/stream`;

      const statuses = {
        noCookie: await answered(
          await fromOwnFrame(opened.frame, start, body, { ...json, cookie: "" })
        ),
        otherCookie: await answered(
          await fromOwnFrame(opened.frame, start, body, {
            ...json,
            cookie: other.frame.cookie,
          })
        ),
        crossSite: await answered(
          await fromOwnFrame(opened.frame, start, body, {
            ...json,
            "sec-fetch-site": "cross-site",
          })
        ),
        // The way a page's relay named an App: no route at an App's address.
        otherAppPath: await answered(
          await fromOwnFrame(
            opened.frame,
            `${appFunctionPath}/${other.app}/stream`,
            body,
            json
          )
        ),
        fileNoCookie: await answered(
          await fromOwnFrame(
            opened.frame,
            "/_grasp/files/notes/files/abc",
            {},
            { cookie: "" }
          )
        ),
        problemNoCookie: await answered(
          await fromOwnFrame(opened.frame, pageProblemsPath, body, {
            ...json,
            cookie: "",
          })
        ),
      };

      expect(statuses).toStrictEqual({
        noCookie: { status: 401, code: "auth.unauthenticated" },
        otherCookie: { status: 401, code: "auth.unauthenticated" },
        crossSite: { status: 403 },
        otherAppPath: { status: 404 },
        fileNoCookie: { status: 401, code: "auth.unauthenticated" },
        problemNoCookie: { status: 401, code: "auth.unauthenticated" },
      });
    });

    it("stops every call and push of a frame once its release is revoked", async () => {
      const opened = await openedApp();
      const { api } = await frameSocket(opened.frame);
      const live = livePushes();
      await api.watchQuery(listRequest(opened), live.push);
      await live.until((latest) => {
        expect(latest?.result).toMatchObject({ ok: true });
      });

      await revokeRelease(
        env,
        await sealedPerson("admin"),
        { app: appIdSchema.parse(opened.app), version: 1 },
        "Leaks data"
      );

      await live.until((latest) => {
        expect(latest?.result).toMatchObject({
          ok: false,
          error: { code: "page.revoked" },
        });
      });
      await expect(outcome(api.call(listRequest(opened)))).resolves.toBe(
        "page.revoked"
      );
    });

    it("renews a frame's cookie once its session ended, for the same person alone, with a key their page hands once", async () => {
      const opened = await openedApp();
      const { member } = await memberOf(opened);
      const { socket, closed } = await frameSocket(opened.frame);
      // The builder signs out: the frame's socket ends with the session.
      await callAuth("/sign-out", opened.cookie, {});
      const ended = await closed;
      socket.close();
      const signedOut = await closedWith(opened.frame);
      // Signed in again, on Grasp's page: a new session of the same person.
      const session = await signedIn(idp, "microsoft", opened.builder.person);
      const { core } = await openRpc(session);
      const { pages } = core.authenticate();
      const renew = async (key: string, cookie = opened.frame.cookie) =>
        await fromOwnFrame(
          opened.frame,
          pageRenewPath,
          { method: "POST", body: JSON.stringify({ key }) },
          { "content-type": "application/json", cookie }
        );
      // Someone else's key, for this address: never the builder's cookie.
      const theirs = await renew(
        await member.api.pages.renew(opened.frame.address)
      );
      // The builder's key without the frame's own cookie, or with another
      // person's frame's cookie at this address: nothing for either.
      const memberFrame = await enteredFrame(
        await member.api.pages.open(opened.app)
      );
      const withoutCookie = await renew(
        await pages.renew(opened.frame.address),
        ""
      );
      const anotherPerson = await renew(
        await pages.renew(opened.frame.address),
        memberFrame.cookie
      );
      const key = await pages.renew(opened.frame.address);
      const renewed = await renew(key);
      const again = await renew(key);
      const frame = { ...opened.frame, cookie: cookieOf(renewed) };
      const { api } = await frameSocket(frame);

      expect({
        ended,
        signedOut,
        theirs: theirs.status,
        withoutCookie: withoutCookie.status,
        anotherPerson: [
          anotherPerson.status,
          anotherPerson.headers.get("set-cookie"),
        ],
        renewed: renewed.status,
        wiped: renewed.headers.get("clear-site-data"),
        again: again.status,
        call: await outcome(api.call(listRequest(opened))),
      }).toStrictEqual({
        ended: 4401,
        signedOut: 4401,
        theirs: 403,
        withoutCookie: 403,
        anotherPerson: [403, null],
        renewed: 200,
        // What the address kept stays: the same person goes on.
        wiped: null,
        again: 403,
        call: "ok",
      });
    });

    it("holds a frame's sockets apart from the person's own connections to Grasp, each kind making room only among its own", async () => {
      const opened = await openedApp();
      const before = await heldSockets(opened.userId);
      const frames = await Promise.all(
        Array.from({ length: 5 }, async () => await frameSocket(opened.frame))
      );

      // Each holds its socket to the person's object, as a tab's does.
      await vi.waitFor(async () => {
        await expect(heldSockets(opened.userId)).resolves.toStrictEqual({
          connection: before.connection,
          frame: frames.length,
        });
      });
    });

    it("ends a frame's socket over a message longer than its port to the page takes, as one of Grasp's own may be", async () => {
      const opened = await openedApp();
      const { api, closed, reason } = await frameSocket(opened.frame);

      await answerOf(api.call("x".repeat(pageLimits.rpc.maxMessageSize + 1)));

      expect({ closed: await closed, reason: await reason }).toStrictEqual({
        closed: 3000,
        reason: requestErrors.create("request.too_expensive").message,
      });
    });

    it("counts each socket a frame opens and each renewal of its cookie against the person's requests of the App's pages", async () => {
      // The bucket fills again with time (`pageLimits.requests`), so the
      // clock is stopped: what is admitted is then exact.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      try {
        const opened = await openedApp();
        const { api } = await frameSocket(opened.frame);
        const list = listRequest(opened);
        for (let spent = 0; spent <= pageLimits.requests.burst; spent += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one request after another, as a page sends them
          if ((await answerOf(api.call(list))) === "page.rate_limited") {
            break;
          }
        }
        const fresh = await frameSocket(opened.frame);
        await answerOf(fresh.api.call(list));
        const socket =
          fresh.socket.readyState === WebSocket.OPEN
            ? "open"
            : { code: await fresh.closed, reason: await fresh.reason };
        const key = await outcome(opened.pages.renew(opened.frame.address));
        const renewed = await answered(
          await fromOwnFrame(
            opened.frame,
            pageRenewPath,
            { method: "POST", body: JSON.stringify({ key: "k".repeat(43) }) },
            { "content-type": "application/json" }
          )
        );

        expect({ socket, key, renewed }).toStrictEqual({
          socket: {
            code: 4429,
            reason: pageErrors.create("page.rate_limited").message,
          },
          key: "page.rate_limited",
          renewed: { status: 429 },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("counts a frame's request, and each of its page's for it, before reading whether its person may use the App: past their requests, someone the App was unshared from is told to wait, as anyone is", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      try {
        const opened = await openedApp();
        const { member, them, frame } = await memberOf(opened);
        const { api } = await frameSocket(frame);
        const list = listRequest(opened);
        for (let spent = 0; spent <= pageLimits.requests.burst; spent += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one request after another, as a page sends them
          if ((await answerOf(api.call(list))) === "page.rate_limited") {
            break;
          }
        }
        await opened.builder.api.apps.members.remove(opened.app, them);
        const json = { "content-type": "application/json" };
        // Any build: nothing of it is read past the count.
        const build = { artifact: "a".repeat(64), version: 1 };

        expect({
          socket: await closedWith(frame),
          stream: await answered(
            await fromOwnFrame(
              frame,
              `${appFunctionPath}/stream`,
              { method: "POST", body: "{}" },
              json
            )
          ),
          file: await answered(
            await fromOwnFrame(frame, `${appFilesPath}/notes/files/f1`)
          ),
          // What their page asks for the frame, over their connection.
          page: await Promise.all([
            outcome(member.api.pages.open(opened.app)),
            outcome(
              member.api.pages.saveFile(opened.app, build, "notes", "f1")
            ),
            outcome(member.api.pages.renew(frame.address)),
          ]),
          // The address's page that forgets at sign-out, sent there.
          forget: await answered(
            await fromOwnFrame(
              frame,
              pageSignedOutPath,
              {},
              { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" }
            )
          ),
        }).toStrictEqual({
          socket: 4429,
          stream: { status: 429, code: "page.rate_limited" },
          file: { status: 429, code: "page.rate_limited" },
          page: Array.from({ length: 3 }, () => "page.rate_limited"),
          forget: { status: 429 },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("counts a page's checks of its frame's build apart from the person's requests of the App: past them the page is told to wait, and still opens the App", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      try {
        const opened = await openedApp();
        const { artifact, version } = await opened.pages.open(opened.app);
        const checks: unknown[] = [];
        // Far more than a page asks, one after another.
        for (let asked = 0; asked < 200; asked += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one ask after another, as a page sends them
          const checked = await outcome(
            opened.pages.delivery(opened.app, { artifact, version })
          );
          checks.push(checked);
          if (checked === "page.rate_limited") {
            break;
          }
        }
        const again = await opened.pages.open(opened.app);

        expect({
          first: checks[0],
          last: checks.at(-1),
          opens: again.app,
        }).toStrictEqual({
          first: "ok",
          last: "page.rate_limited",
          opens: opened.app,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("counts a draft preview's problems as a running App's, and keeps none of a release that was revoked", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      await chatWithDraft(builder, app, notesFiles("drafted").files);
      const preview = await enteredFrame(
        await builder.api.apps.preview.open(app)
      );
      const problem = { kind: "error", message: "Broke." };
      const draftReports: string[] = [];
      for (
        let report = 0;
        report <= pageLimits.callerReports.burst;
        report += 1
      ) {
        // oxlint-disable-next-line no-await-in-loop -- one report after another, as a page sends them
        draftReports.push(await reported(preview, problem));
      }
      const opened = await openedApp();
      await revokeRelease(
        env,
        await sealedPerson("admin"),
        { app: appIdSchema.parse(opened.app), version: 1 },
        "Leaks data"
      );
      const revoked = await reported(opened.frame, problem);
      const kept = await opened.pages.errors(opened.app);

      expect({
        draftRefused: draftReports.at(-1),
        revoked,
        kept: kept.entries.length,
      }).toStrictEqual({
        draftRefused: "page.rate_limited",
        revoked: "page.revoked",
        kept: 0,
      });
    });
  }
);
