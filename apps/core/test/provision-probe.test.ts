import { modelFileKey, shippedModel } from "@grasp-os/embed/model-files";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import { requestIdHeader } from "@grasp-os/shared/http";
import { onboardingSummaryPurpose } from "@grasp-os/shared/onboarding-summary";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import {
  connectVersionPath,
  connectVersionPurpose,
  provisionProbePath,
  provisionProbePurpose,
  provisionProbeSchema,
} from "@grasp-os/shared/provision-probe";
import { releaseManifestSchema } from "@grasp-os/shared/release";
import type { WorkerEntry } from "@grasp-os/shared/release";
import { routerSecretHeader } from "@grasp-os/shared/router";
import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { privateBindings } from "../../../apps/deployer/src/hosting/probe.ts";
import { putTestModel } from "../../../packages/embed/test/test-models.ts";
import golden from "../../../scripts/release/testdata/golden-manifest.json" with { type: "json" };
import { clock } from "../src/clock-start.ts";
import worker from "../src/index.ts";
import { heldClockTasks } from "./brain-held.ts";
import { connectVersionMetadata } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { clockTasks } from "./maintenance.ts";
import { setBuilder } from "./package-builder.ts";
import { coreOrigin, signedInWithRole } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// The admin's provisioning probe (src/provision-probe.ts). The ways it
// can fail, tried here:
//
// - Anyone but the admin asking: through the router (its secret, and no
//   signature or a wrong one), with another client's key, with a key for
//   another purpose, with a request signed long ago, without the router
//   secret, or with another client's.
// - The endpoint telling it exists: a refused request answered otherwise
//   than one to a path core has no route for.
// - A refused request making core do anything: its clock armed.
// - The answer leaking a secret, a resource's id or an error's words, or
//   naming any of the members it counts.
// - A binding or clock that doesn't answer passing as one that does.
// - A private binding the release gives core or connect that the probe
//   doesn't answer for, which fails every deploy of that release.
// - A database that doesn't answer passing as one on the release's last
//   migration.
// - A deployment whose model files bucket lacks a file of the model core
//   runs passing, to fail at its first question instead (each way the
//   bucket can fail to hold one, `holdsModelFiles`, is tried in
//   embedder.test.ts).

const idp = mockIdp();

/** The client the admin deployed this core as. */
const clientId = "acme";

/** Core's env as the admin deploys it. */
const deployed: Env = { ...env, CLIENT_ID: clientId };

/** The last migration of core's own database, as its release lists them. */
const lastCoreMigration = (): string | undefined =>
  z
    .array(z.object({ name: z.string() }))
    .parse(testBinding("CORE_MIGRATIONS"))
    .at(-1)?.name;

/**
 * The release's Worker `name`, as the real wrangler.jsonc of core and
 * connect make it (scripts/release/manifest-lib.test.ts holds the golden
 * manifest to them): every binding the deployer gives it.
 */
const releasedWorker = (name: "core" | "connect"): WorkerEntry => {
  const released = releaseManifestSchema.parse(golden).workers[name];
  if (released === undefined) {
    throw new Error(`The release has no ${name}`);
  }
  return released;
};

/** `body`'s signature as the admin makes it, with the key `secret` gives for `purpose`. */
const signatureOf = async (
  body: string,
  secret = env.BETTER_AUTH_SECRET,
  purpose = provisionProbePurpose
): Promise<string> => {
  const key = await hkdfHmacKey(secret, purpose, ["sign"]);
  return toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
};

const bodyAt = (sentAt = new Date().toISOString()) =>
  JSON.stringify({ sentAt });

interface Sent {
  path?: string;
  body?: string;
  signature?: string;
  method?: string;
  routerSecret?: string | null;
  coreEnv?: Env;
}

/**
 * Sends a request to core as the router would, by default the admin's
 * probe, and waits for everything it left running.
 */
const send = async ({
  path = provisionProbePath,
  body = bodyAt(),
  signature,
  method = "POST",
  routerSecret = env.ROUTER_SECRET,
  coreEnv = deployed,
}: Sent = {}): Promise<Response> => {
  const headers = new Headers({ "content-type": "application/json" });
  if (routerSecret !== null) {
    headers.set(routerSecretHeader, routerSecret);
  }
  if (signature !== undefined) {
    headers.set(platformUpdateSignatureHeader, signature);
  }
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`${coreOrigin}${path}`, {
      method,
      headers,
      ...(method === "POST" ? { body } : {}),
    }),
    coreEnv,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return response;
};

/** The admin's probe, signed. */
const probe = async (coreEnv = deployed): Promise<Response> => {
  const body = bodyAt();
  return await send({ body, signature: await signatureOf(body), coreEnv });
};

/** A response as a caller can tell it apart: everything but its request id, wherever it is. */
const seen = async (response: Response) => {
  const requestId = response.headers.get(requestIdHeader) ?? "";
  const headers = new Headers(response.headers);
  headers.delete(requestIdHeader);
  const body = await response.text();
  return {
    status: response.status,
    headers: [...headers],
    body: body.replaceAll(requestId, "<request>"),
  };
};

/** `binding` gone: whatever is asked of it fails with `reason`. */
const down = <T extends object>(binding: T, reason: string): T =>
  new Proxy(binding, {
    get: () => {
      throw new Error(reason);
    },
  });

/**
 * `loader`, counting the isolates it starts: the Loader asks for an
 * isolate's code only when it starts one, and `load` always does.
 */
const countingStarts = (
  loader: WorkerLoader
): { loader: WorkerLoader; started: () => number } => {
  let starts = 0;
  return {
    loader: {
      get: (name, getCode) =>
        loader.get(name, async () => {
          starts += 1;
          return await getCode();
        }),
      load: (code) => {
        starts += 1;
        return loader.load(code);
      },
    },
    started: () => starts,
  };
};

/** Clears core's clock's alarm, as anything that lost it would. */
const disarm = async (): Promise<void> => {
  await runInDurableObject(clock(env), async (_, state) => {
    await state.storage.deleteAlarm();
  });
};

const alarmOf = async (): Promise<number | null> =>
  await runInDurableObject(
    clock(env),
    async (_, state) => await state.storage.getAlarm()
  );

describe("the console's provisioning probe", () => {
  it("answers the console with core's identity, its bindings and its clocks, armed", async () => {
    // The isolate's own clock starter runs on its first request; then the
    // alarm is lost.
    await send({ path: "/health", method: "GET" });
    await disarm();

    const response = await probe();
    const text = await response.text();
    const { clocks, ...answer } = provisionProbeSchema.parse(JSON.parse(text));

    expect({
      status: response.status,
      cache: response.headers.get("cache-control"),
      answer,
      core: clocks.core,
      connect: clocks.connect?.armed,
      alarmArmed: (await alarmOf()) !== null,
    }).toStrictEqual({
      status: 200,
      cache: "no-store",
      answer: {
        version: env.CF_VERSION_METADATA.id,
        // Connect's, as connect named it over its binding.
        connectVersion: connectVersionMetadata.id,
        clientId,
        // Its deploy named no release.
        release: null,
        // Its database, migrated as the release lists it.
        schema: { DB: lastCoreMigration() },
        // Its deploy asked for no closed start.
        startsClosed: false,
        // Nobody signed in yet.
        people: 0,
        bindings: {
          DB: true,
          FILES: true,
          AUDIT_ARCHIVE: true,
          BRAIN_OBJECTS: true,
          // It answers and holds every file of the model core runs.
          MODEL_FILES: true,
          // The sandbox App code runs in, with a fresh isolate's answer.
          LOADER: true,
          // The package builder, by its version.
          PACKAGE_BUILDER: true,
          CONNECT: true,
          // Every Durable Object namespace, in core's jurisdiction.
          WORKSPACES: true,
          APPS: true,
          APP_PREVIEWS: true,
          AGENT_OFFICES: true,
          DRAFT_WATCHES: true,
          CONNECTOR_DRAFTS: true,
          AUDIT_LOG: true,
          BUILTINS: true,
          CLOCK: true,
          WORKFLOW_CLOCKS: true,
          ONBOARDING: true,
          DATA_STORES: true,
          WORKFLOW_RUNS: true,
          ACTION_INVOCATIONS: true,
          CHAT_STATE: true,
          CHAT_SESSIONS: true,
          CHANNEL_CONVERSATIONS: true,
          BRAIN_STORE: true,
          EMBEDDER: true,
          // Connect's own, as connect answered for them.
          "connect.DB": true,
          "connect.LOADER": true,
          "connect.SYNC_INDEX": true,
          "connect.CALL_WRITES": true,
          "connect.CLOCK": true,
        },
      },
      // The tasks of the clock this Worker runs: core's test Worker's,
      // which holds the Brain's work (core-worker.ts).
      core: {
        armed: true,
        tasks: clockTasks
          .filter(({ name }) => !heldClockTasks.has(name))
          .map(({ name }) => name),
      },
      connect: true,
      alarmArmed: true,
    });
    // Connect's clock, through its binding: its own tasks.
    expect(clocks.connect?.tasks).toContain("oauth.flows");
    for (const secret of [
      env.ROUTER_SECRET,
      env.BETTER_AUTH_SECRET,
      env.CAPABILITY_SIGNING_KEY,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("answers anyone else as core answers a path it has no route for, and does nothing for them", async () => {
    await send({ path: "/health", method: "GET" });
    await disarm();
    const fresh = bodyAt();
    const old = bodyAt(new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const otherClient = "another-client-auth-secret-of-32-chars-or-more";
    const refused: Sent[] = [
      // Through the router, as anyone's request comes.
      { body: fresh },
      { body: fresh, signature: "0".repeat(64) },
      // Another client's console signature.
      { body: fresh, signature: await signatureOf(fresh, otherClient) },
      // The onboarding summary's, which the admin signs with this
      // client's key for another purpose.
      {
        body: fresh,
        signature: await signatureOf(
          fresh,
          env.BETTER_AUTH_SECRET,
          onboardingSummaryPurpose
        ),
      },
      // Caught on its way and sent again later.
      { body: old, signature: await signatureOf(old) },
      { body: "{}", signature: await signatureOf("{}") },
      { method: "GET", signature: await signatureOf(fresh) },
    ];

    const answers = await Promise.all(
      refused.map(async (request) => [
        await seen(await send(request)),
        await seen(await send({ ...request, path: "/platform/nothing" })),
      ])
    );

    for (const [probed, unknown] of answers) {
      expect(probed).toStrictEqual(unknown);
    }
    await expect(alarmOf()).resolves.toBeNull();
  });

  it("refuses a signed probe without the router secret, or with another client's, as it refuses any path", async () => {
    const body = bodyAt();
    const signature = await signatureOf(body);
    const answers = await Promise.all(
      [null, "another-clients-router-secret"].map(async (routerSecret) => [
        await seen(await send({ body, signature, routerSecret })),
        await seen(
          await send({
            body,
            signature,
            routerSecret,
            path: "/platform/nothing",
          })
        ),
      ])
    );

    for (const [probed, unknown] of answers) {
      expect(probed).toMatchObject({ status: 403 });
      expect(probed).toStrictEqual(unknown);
    }
  });

  it("answers for every private binding the release gives core and connect, as the deployer asks", async () => {
    const asked = privateBindings(
      releasedWorker("core"),
      releasedWorker("connect")
    ).map(({ name }) => name);

    const response = await probe();
    const { bindings } = provisionProbeSchema.parse(await response.json());

    // The one the release added without an answer, which failed its deploys.
    expect(asked).toContain("PACKAGE_BUILDER");
    expect(asked.filter((name) => bindings[name] !== true)).toStrictEqual([]);
  });

  it("says which binding and clock didn't answer, without why", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The builder refusing the binding, as the gateway refuses one whose
    // props name no organization.
    await setBuilder({ versionStatus: 403 });
    const failing: Env = {
      ...deployed,
      FILES: down(env.FILES, "bucket 4f1c0a77d2 is gone"),
      CONNECT: down(env.CONNECT, "connect isn't deployed"),
      DB: down(env.DB, "database 7d20e5c1b4 is gone"),
      APPS: down(env.APPS, "namespace 9b3e7d10aa isn't bound"),
      // Neither sandbox runs App code: the host this test pool binds, nor
      // the Loader.
      ...(env.SANDBOX_HOST === undefined
        ? {}
        : { SANDBOX_HOST: down(env.SANDBOX_HOST, "pool 51c2e9 is full") }),
      LOADER: down(env.LOADER, "pool 51c2e9 is full"),
    };

    const response = await probe(failing);
    warnings.mockRestore();
    const text = await response.text();
    const answer = provisionProbeSchema.parse(JSON.parse(text));

    // No count where its database didn't answer: not a 0.
    expect("people" in answer).toBeFalsy();
    expect(answer).toMatchObject({
      schema: { DB: null },
      bindings: {
        DB: false,
        FILES: false,
        CONNECT: false,
        APPS: false,
        WORKSPACES: true,
        LOADER: false,
        PACKAGE_BUILDER: false,
        "connect.CLOCK": false,
      },
      clocks: { core: { armed: true }, connect: null },
    });
    // None of why any of them failed.
    expect(
      ["4f1c0a77d2", "9b3e7d10aa", "7d20e5c1b4", "51c2e9", "deployed"].filter(
        (word) => text.includes(word)
      )
    ).toStrictEqual([]);
  });

  it("starts a fresh sandbox isolate for every probe, as only a cold start proves it loads code", async () => {
    const { loader, started } = countingStarts(env.LOADER);
    const coreEnv: Env = { ...deployed, LOADER: loader };

    // One after the other, so the second could reach the first's isolate.
    const first = await probe(coreEnv);
    const second = await probe(coreEnv);
    const answers = await Promise.all(
      [first, second].map(
        async (response) =>
          provisionProbeSchema.parse(await response.json()).bindings.LOADER
      )
    );

    expect({ answers, started: started() }).toStrictEqual({
      answers: [true, true],
      started: 2,
    });
  });

  it("says the model files bucket failed while it lacks a file of the model core runs", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Its files put back once the test ends, as each file starts with
    // them (start-each-file.ts): no other test of the probe finds one
    // missing.
    onTestFinished(async () => {
      await putTestModel(env.MODEL_FILES, shippedModel);
    });
    await env.MODEL_FILES.delete(modelFileKey(shippedModel.tokens));

    const response = await probe();
    warnings.mockRestore();

    expect(
      provisionProbeSchema.parse(await response.json()).bindings
    ).toMatchObject({ MODEL_FILES: false, FILES: true });
  });

  it("says when it runs as no client the console deployed", async () => {
    const response = await probe(env);
    expect(provisionProbeSchema.parse(await response.json())).toMatchObject({
      clientId: null,
    });
  });

  it("names the release its deploy says it runs", async () => {
    const response = await probe({
      ...deployed,
      PLATFORM_CHANGE: JSON.stringify({
        by: "rollout",
        what: "release",
        release: "26.11.27.1",
        at: "2026-11-27T09:00:00.000Z",
      }),
    });
    expect(provisionProbeSchema.parse(await response.json())).toMatchObject({
      release: "26.11.27.1",
    });
  });

  it("counts the members who may use it, not a suspended one, and names none of them", async () => {
    const members = await Promise.all(
      [1, 2, 3].map(async () => await signedInWithRole(idp, "user"))
    );
    // Members of the organization no more once it ends, so no other test
    // of the probe counts them.
    onTestFinished(async () => {
      await env.DB.prepare(
        `DELETE FROM members WHERE user_id IN (${members.map(() => "?").join(", ")})`
      )
        .bind(...members.map(({ userId }) => userId))
        .run();
    });
    const [suspended] = members;
    await env.DB.prepare(
      "UPDATE users SET banned = 1, ban_reason = 'directory', banned_at = ? WHERE id = ?"
    )
      .bind(Date.now(), suspended?.userId ?? "")
      .run();

    const response = await probe();
    const text = await response.text();

    expect({
      people: provisionProbeSchema.parse(JSON.parse(text)).people,
      named: members.filter(({ userId }) => text.includes(userId)),
    }).toStrictEqual({ people: 2, named: [] });
  });

  it("says it starts closed where its deploy says since when", async () => {
    const response = await probe({
      ...deployed,
      ONBOARDING_CLOSED_FROM: "2026-11-01T09:00:00.000Z",
    });
    expect(provisionProbeSchema.parse(await response.json())).toMatchObject({
      startsClosed: true,
    });
  });
});

/** Connect as core's binding reaches it, with `version` answering as given. */
const connectWhose = (version: () => Promise<string | null>) =>
  new Proxy(env.CONNECT, {
    get: (target, property): unknown =>
      property === "version" ? version : Reflect.get(target, property),
  });

/** The admin's request, signed with this purpose's key, to core with `coreEnv`. */
const asked = async (coreEnv = deployed): Promise<Response> => {
  const body = bodyAt();
  return await send({
    path: connectVersionPath,
    body,
    signature: await signatureOf(
      body,
      env.BETTER_AUTH_SECRET,
      connectVersionPurpose
    ),
    coreEnv,
  });
};

// The admin's request for connect's version (connectVersionResponse), on
// the probe's model: only the admin's, signed for this purpose, answers;
// anyone else, the router's secret alone included, is answered as a path
// core has no route for.
describe("the admin's request for connect's version", () => {
  it("names the version connect answers as, as connect names it, never cached", async () => {
    const response = await asked();
    expect({
      status: response.status,
      cache: response.headers.get("cache-control"),
      body: await response.json(),
    }).toStrictEqual({
      status: 200,
      cache: "no-store",
      body: { ok: true, version: connectVersionMetadata.id },
    });
  });

  it("answers the public, and anything the admin didn't sign for it, as a path core has no route for", async () => {
    const fresh = bodyAt();
    const old = bodyAt(new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const refused: Sent[] = [
      // Through the router, as anyone's request comes: its secret alone.
      { body: fresh },
      { method: "GET" },
      { body: fresh, signature: "0".repeat(64) },
      // The probe's signature: this client's key for another purpose.
      { body: fresh, signature: await signatureOf(fresh) },
      // Caught on its way and sent again later.
      {
        body: old,
        signature: await signatureOf(
          old,
          env.BETTER_AUTH_SECRET,
          connectVersionPurpose
        ),
      },
    ];

    const answers = await Promise.all(
      refused.map(async (request) => [
        await seen(await send({ ...request, path: connectVersionPath })),
        await seen(await send({ ...request, path: "/platform/nothing" })),
      ])
    );

    for (const [askedFor, unknown] of answers) {
      expect(askedFor).toStrictEqual(unknown);
    }
  });

  it("names no version for a connect that doesn't answer, or has none", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const responses = await Promise.all(
      [
        connectWhose(
          async () => await Promise.reject(new Error("connect unavailable"))
        ),
        connectWhose(async () => await Promise.resolve(null)),
      ].map(async (connect) => await asked({ ...deployed, CONNECT: connect }))
    );
    warnings.mockRestore();
    await expect(
      Promise.all(
        responses.map(async (response) => ({
          status: response.status,
          body: await response.json(),
        }))
      )
    ).resolves.toStrictEqual([
      { status: 503, body: { ok: false } },
      { status: 503, body: { ok: false } },
    ]);
  });
});
