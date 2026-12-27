import { permissionErrors } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ZodError, z } from "zod";

import { callAppFunction } from "../src/apps/functions/functions.ts";
import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import {
  approveBinding,
  listBindings,
  revokeBinding,
} from "../src/bindings/approvals.ts";
import { reviewAppBindings } from "../src/bindings/resource-bindings.ts";
import { appMembers, bindingApprovals } from "../src/db/core/schema.ts";
import {
  active,
  answer,
  approveModel,
  auditedFor,
  call,
  chooseModel,
  codeOfError,
  deskApp,
  modelFiles,
  nextVersion,
  outcomeOf,
  providerEnv,
  requestFor,
  sealedApp,
  sentText,
  subjectOf,
  writerApproval,
} from "./resource-bindings-harness.ts";
import { failure, person } from "./sealed-apps.ts";
import { adminCallSecret } from "./test-env.ts";

/** "unreadable" where `work` fails as a stored row doesn't parse, or its error. */
const unreadable = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    await work();
    return "read";
  } catch (error) {
    return error instanceof ZodError ? "unreadable" : error;
  }
};

// An App's declared resources reach real providers only through bindings
// an admin approved, and the live grant each names, through core's
// function host (spec 12, 32.3). Each request resolves its binding again,
// so revoking it, changing the declaration or losing the target stops the
// next one; the model gateway is the real one, with only the model
// provider behind connect faked.

describe("resource bindings", { timeout: 120_000 }, () => {
  beforeEach(chooseModel);

  it("refuse a model an action declares until an admin binds it", async () => {
    const sealed = await sealedApp(modelFiles());
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("A short draft."),
    ]);
    const unbound = await call(withProvider, sealed, "assist.draft", {
      prompt: "Hi",
    });
    const sentUnbound = provider.requests.length;
    await approveModel(sealed);
    const bound = await call(withProvider, sealed, "assist.draft", {
      prompt: "Hi",
    });
    expect({
      unbound: outcomeOf(unbound),
      sentUnbound,
      bound: outcomeOf(bound),
    }).toStrictEqual({
      unbound: { failed: "permission.unavailable" },
      sentUnbound: 0,
      bound: "A short draft.",
    });
  });

  it("call a bound model through the gateway, accounted", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("A short draft."),
    ]);
    await call(withProvider, sealed, "assist.draft", { prompt: "Hi" });
    const [sent] = provider.requests;
    // The declared token bound, the instructions as the system prompt.
    expect(sent?.body).toMatchObject({
      max_tokens: 300,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
    });
    // Recorded and settled by the ledger, for the App.
    const [called] = await auditedFor("model.call", sealed.app);
    expect(called).toMatchObject({
      actor: { type: "app", appId: sealed.app },
      detail: { purpose: "app.resource" },
    });
  });

  it("bind a model only when it can give each request's share of the declared bound", async () => {
    // Mistral Large answers at most a quarter of its 262,144-token window,
    // 65,536 tokens. A request for text asks for the whole bound at once;
    // one for a value for half of it each time, as it may ask again.
    const tooLong = await sealedApp(modelFiles(65_537));
    const admin = await person("admin");
    const refused = await failure(
      async () =>
        await approveBinding(env, admin, subjectOf(tooLong), writerApproval)
    );
    const sealed = await sealedApp(modelFiles(65_536));
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer('{"tags": ["launch"]}'),
    ]);
    const tagged = await call(withProvider, sealed, "assist.tag", {
      text: "Notes",
    });
    const bindings = await listBindings(env, admin, subjectOf(tooLong));
    expect({
      refused,
      bound: bindings.length,
      tagged: outcomeOf(tagged),
      sent: provider.requests.map(({ body }) => body),
    }).toStrictEqual({
      refused: "binding.model_too_small",
      bound: 0,
      tagged: { tags: ["launch"] },
      sent: [expect.objectContaining({ max_tokens: 32_768 })],
    });
  });

  it("send an App's request the whole bound a model can answer", async () => {
    const sealed = await sealedApp(modelFiles(65_536));
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("A long draft."),
    ]);
    const drafted = await call(withProvider, sealed, "assist.draft", {
      prompt: "Hi",
    });
    expect({
      drafted: outcomeOf(drafted),
      sent: provider.requests.map(({ body }) => body),
    }).toStrictEqual({
      drafted: "A long draft.",
      sent: [expect.objectContaining({ max_tokens: 65_536 })],
    });
  });

  it("enforce the value a request asks for, asking again once", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer('{"tags": ["  padded  "]}'),
      answer('{"tags": ["launch", "plans"]}'),
      answer("not json"),
      answer('{"tags": [""]}'),
    ]);
    const fitted = await call(withProvider, sealed, "assist.tag", {
      text: "Notes",
    });
    const neverFitted = await call(withProvider, sealed, "assist.tag", {
      text: "Notes",
    });
    expect({
      fitted: outcomeOf(fitted),
      neverFitted: outcomeOf(neverFitted),
    }).toStrictEqual({
      fitted: { tags: ["launch", "plans"] },
      // Two answers that never fit: the contract the provider broke.
      neverFitted: { failed: "contract.invalid_permission_result" },
    });
    // The declared 300 tokens bound the App's request as a whole: each of
    // its two attempts may take half.
    const ceilings = provider.requests
      .slice(0, 2)
      .map(
        ({ body }) =>
          z.object({ max_tokens: z.number() }).parse(body).max_tokens
      );
    expect(ceilings).toStrictEqual([150, 150]);
    // The model was told the descriptor's JSON Schema, and why its first
    // answer didn't fit: not in its exact form.
    expect([sentText(provider, 0), sentText(provider, 1)]).toStrictEqual([
      expect.stringContaining(String.raw`\"maxItems\":5`),
      expect.stringContaining("exact form"),
    ]);
  });

  it("stop a binding revoked between two requests of one call", async () => {
    const sealed = await sealedApp(modelFiles());
    const binding = await approveModel(sealed);
    const gate = Promise.withResolvers<unknown>();
    const { provider, providerEnv: withProvider } = await providerEnv([
      { ...answer("first"), pause: { at: 2, until: gate.promise } },
      answer("never sent"),
    ]);
    const running = call(withProvider, sealed, "assist.twice", {});
    while (provider.requests.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- until the first request is out
      await scheduler.wait(10);
    }
    await revokeBinding(
      env,
      await person("admin"),
      subjectOf(sealed),
      binding.id
    );
    gate.resolve(null);
    const result = await running;
    expect({
      outcome: outcomeOf(result),
      sent: provider.requests.length,
    }).toStrictEqual({ outcome: "first|permission.unavailable", sent: 1 });
  });

  it("serve only the declaration an admin approved", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    // The next version asks for longer answers: the binding no longer
    // matches what was reviewed.
    const widened = await nextVersion(sealed, modelFiles(5000), 2);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("Longer."),
    ]);
    const before = await call(withProvider, widened, "assist.draft", {
      prompt: "Hi",
    });
    const sentBefore = provider.requests.length;
    await approveModel(widened, 2);
    const after = await call(withProvider, widened, "assist.draft", {
      prompt: "Hi",
    });
    expect({
      before: outcomeOf(before),
      sentBefore,
      after: outcomeOf(after),
    }).toStrictEqual({
      before: { failed: "permission.unavailable" },
      sentBefore: 0,
      after: "Longer.",
    });
  });

  it("stop a model the organization no longer chooses", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv(
      [answer("Hidden.")],
      ["openai/gpt-5.4"]
    );
    const result = await call(withProvider, sealed, "assist.draft", {
      prompt: "Hi",
    });
    expect({
      outcome: outcomeOf(result),
      sent: provider.requests.length,
    }).toStrictEqual({
      outcome: { failed: "permission.unavailable" },
      sent: 0,
    });
  });

  it("are approved by admins only, never builders", async () => {
    const sealed = await sealedApp(modelFiles());
    await expect(
      failure(
        async () =>
          await approveBinding(
            env,
            sealed.owner,
            subjectOf(sealed),
            writerApproval
          )
      )
    ).resolves.toBe("role.forbidden");
  });

  it("bind only what the reviewed version declares, to what may serve it", async () => {
    const sealed = await sealedApp(modelFiles());
    const admin = await person("admin");
    const refusal = async (change: object) =>
      await failure(
        async () =>
          await approveBinding(env, admin, subjectOf(sealed), {
            ...writerApproval,
            ...change,
          })
      );
    expect({
      undeclared: await refusal({ alias: "mailer" }),
      otherKind: await refusal({
        target: { kind: "brain", permissionId: crypto.randomUUID() },
      }),
      notAllowed: await refusal({
        target: { kind: "model", model: "openai/gpt-5.4" },
      }),
      notCurrent: await refusal({ reviewed: { version: 2 } }),
    }).toStrictEqual({
      undeclared: "binding.undeclared",
      otherKind: "binding.invalid",
      notAllowed: "binding.invalid",
      notCurrent: "binding.conflict",
    });
  });

  it("replace a declaration's approval when approved again, audited", async () => {
    const sealed = await sealedApp(modelFiles());
    const admin = await person("admin");
    const first = await approveBinding(
      env,
      admin,
      subjectOf(sealed),
      writerApproval
    );
    const second = await approveBinding(
      env,
      admin,
      subjectOf(sealed),
      writerApproval
    );
    const listed = await listBindings(env, sealed.owner, subjectOf(sealed));
    const replaced = await drizzle(env.DB)
      .select({ status: bindingApprovals.status })
      .from(bindingApprovals)
      .where(eq(bindingApprovals.id, first.id))
      .get();
    expect({ listed: listed.map(({ id }) => id), replaced }).toStrictEqual({
      listed: [second.id],
      replaced: { status: "revoked" },
    });
    const approved = await auditedFor(
      "app.resource_binding.approved",
      sealed.app
    );
    const revoked = await auditedFor(
      "app.resource_binding.revoked",
      sealed.app
    );
    expect({
      approved: approved.map(({ detail }) => detail?.approval),
      revoked: revoked.map(({ detail }) => detail),
    }).toStrictEqual({
      approved: [first.id, second.id],
      revoked: [
        expect.objectContaining({ approval: first.id, replacedBy: second.id }),
      ],
    });
  });

  it("fail loudly on an approval whose target doesn't parse, in its lists and its requests", async () => {
    const sealed = await sealedApp(modelFiles());
    const admin = await person("admin");
    await approveModel(sealed);
    // Damaged as it is stored: no approval writes a target of no kind.
    await drizzle(env.DB)
      .update(bindingApprovals)
      .set({ target: JSON.stringify({ kind: "app", appId: "crm" }) })
      .where(active(sealed.app));
    const { providerEnv: withProvider } = await providerEnv([
      answer("Never sent."),
    ]);
    expect({
      listed: await unreadable(
        async () => await listBindings(env, admin, subjectOf(sealed))
      ),
      reviewed: await unreadable(
        async () => await reviewAppBindings(env, admin, sealed.app)
      ),
      requested: outcomeOf(
        await call(withProvider, sealed, "assist.draft", { prompt: "Hi" })
      ),
    }).toStrictEqual({
      listed: "unreadable",
      reviewed: "unreadable",
      requested: { failed: "internal.unexpected" },
    });
  });

  it("are revoked by admins only, while they are admins", async () => {
    const sealed = await sealedApp(modelFiles());
    const admin = await person("admin");
    const binding = await approveBinding(
      env,
      admin,
      subjectOf(sealed),
      writerApproval
    );
    const byBuilder = await failure(async () => {
      await revokeBinding(env, sealed.owner, subjectOf(sealed), binding.id);
    });
    // An admin demoted since their session was checked changes nothing.
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(admin.userId)
      .run();
    const byDemoted = await failure(async () => {
      await revokeBinding(env, admin, subjectOf(sealed), binding.id);
    });
    const still = await drizzle(env.DB)
      .select({ status: bindingApprovals.status })
      .from(bindingApprovals)
      .where(eq(bindingApprovals.id, binding.id))
      .get();
    expect({ byBuilder, byDemoted, still }).toStrictEqual({
      byBuilder: "role.forbidden",
      byDemoted: "role.forbidden",
      still: { status: "active" },
    });
  });

  it("hand App code no key, token or gateway detail", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("Plain text."),
    ]);
    const result = await call(withProvider, sealed, "assist.probe", {});
    const seen =
      result.ok && typeof result.value === "string" ? result.value : "";
    // Every secret core holds, and the provider's key its requests carry.
    const secrets = [
      env.CAPABILITY_SIGNING_KEY,
      env.BETTER_AUTH_SECRET,
      adminCallSecret(),
      env.ROUTER_SECRET,
      provider.key,
      "Bearer",
    ];
    expect({
      answered: seen.startsWith("Plain text."),
      leaked: secrets.filter((secret) => seen.includes(secret)),
    }).toStrictEqual({ answered: true, leaked: [] });
  });

  it("serve one App's binding to that App only", async () => {
    const sealed = await sealedApp(modelFiles());
    const other = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("Mine."),
    ]);
    // The same declaration, in another App with no binding of its own.
    const result = await call(withProvider, other, "assist.draft", {
      prompt: "Hi",
    });
    expect({
      outcome: outcomeOf(result),
      sent: provider.requests.length,
    }).toStrictEqual({
      outcome: { failed: "permission.unavailable" },
      sent: 0,
    });
  });

  it("keep one active binding when two approvals of an alias race", async () => {
    const sealed = await sealedApp(modelFiles());
    const [one, two] = await Promise.allSettled([
      approveModel(sealed),
      approveModel(sealed),
    ]);
    const approved = await drizzle(env.DB)
      .select({ id: bindingApprovals.id })
      .from(bindingApprovals)
      .where(active(sealed.app));
    const settled = [one, two].map((outcome) =>
      outcome?.status === "fulfilled"
        ? "approved"
        : codeOfError(outcome?.reason)
    );
    expect({
      active: approved.length,
      settled: settled.every(
        (each) => each === "approved" || each === "binding.conflict"
      ),
      approved: settled.includes("approved"),
    }).toStrictEqual({ active: 1, settled: true, approved: true });
  });

  it("refuse an approval by an admin demoted since their session was checked", async () => {
    const sealed = await sealedApp(modelFiles());
    const admin = await person("admin");
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(admin.userId)
      .run();
    const refused = await failure(
      async () =>
        await approveBinding(env, admin, subjectOf(sealed), writerApproval)
    );
    const rows = await drizzle(env.DB)
      .select({ id: bindingApprovals.id })
      .from(bindingApprovals)
      .where(eq(bindingApprovals.subjectId, sealed.app));
    expect({ refused, rows: rows.length }).toStrictEqual({
      refused: "role.forbidden",
      rows: 0,
    });
  });

  it("tell the model a defaulted field must be given, as the exact form is checked", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer('{"label": "Launch", "status": "draft"}'),
    ]);
    const result = await call(withProvider, sealed, "assist.label", {
      text: "Notes",
    });
    expect({
      outcome: outcomeOf(result),
      sent: provider.requests.length,
      told: sentText(provider, 0).includes(
        String.raw`\"required\":[\"label\",\"status\"]`
      ),
    }).toStrictEqual({
      outcome: { label: "Launch", status: "draft" },
      sent: 1,
      told: true,
    });
  });

  it("stop a release revoked between two requests of one call", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const gate = Promise.withResolvers<unknown>();
    const { provider, providerEnv: withProvider } = await providerEnv([
      { ...answer("first"), pause: { at: 2, until: gate.promise } },
      answer("never sent"),
    ]);
    const running = call(withProvider, sealed, "assist.twice", {});
    while (provider.requests.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- until the first request is out
      await scheduler.wait(10);
    }
    await revokeRelease(
      env,
      await person("admin"),
      { app: sealed.app, version: 1 },
      "Compromised"
    );
    gate.resolve(null);
    const result = await running;
    expect({
      outcome: outcomeOf(result),
      sent: provider.requests.length,
    }).toStrictEqual({ outcome: "first|version.revoked", sent: 1 });
  });

  it("stop a page caller whose App role is removed between two requests", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const user = await person("user");
    await drizzle(env.DB).insert(appMembers).values({
      appId: sealed.app,
      memberType: "person",
      memberId: user.userId,
      role: "user",
      addedBy: sealed.owner.userId,
      addedAt: new Date(),
    });
    const gate = Promise.withResolvers<unknown>();
    const { provider, providerEnv: withProvider } = await providerEnv([
      { ...answer("first"), pause: { at: 2, until: gate.promise } },
      answer("never sent"),
    ]);
    const running = callAppFunction(
      withProvider,
      user,
      sealed.app,
      requestFor(sealed.release, "assist.twice", {}),
      "workflow"
    );
    while (provider.requests.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- until the first request is out
      await scheduler.wait(10);
    }
    // No longer shared with them: the action already running goes on,
    // but reaches nothing more.
    await drizzle(env.DB)
      .delete(appMembers)
      .where(
        and(
          eq(appMembers.appId, sealed.app),
          eq(appMembers.memberId, user.userId)
        )
      );
    gate.resolve(null);
    const answered = await running;
    expect({
      outcome: outcomeOf(answered.result),
      sent: provider.requests.length,
    }).toStrictEqual({ outcome: "first|app.not_found", sent: 1 });
  });

  it("serve a guest the App is shared with as its user, through the same binding", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    // A guest (GRA-2235): from outside the company, an App's user only
    // through a share; their identity only the routes open to guests
    // make (organization/guest-access.ts).
    const outsider = await person("user");
    await env.DB.prepare("UPDATE members SET role = 'guest' WHERE user_id = ?")
      .bind(outsider.userId)
      .run();
    await drizzle(env.DB).insert(appMembers).values({
      appId: sealed.app,
      memberType: "person",
      memberId: outsider.userId,
      role: "user",
      addedBy: sealed.owner.userId,
      addedAt: new Date(),
    });
    const { providerEnv: withProvider } = await providerEnv([
      answer("A short draft."),
    ]);
    const guest = { ...outsider, guest: true as const };
    const { result } = await callAppFunction(
      withProvider,
      guest,
      sealed.app,
      requestFor(sealed.release, "assist.draft", { prompt: "Hi" }),
      "workflow"
    );
    expect(outcomeOf(result)).toBe("A short draft.");
  });

  it("stop a call once what admitted its caller no longer holds, between two requests", async () => {
    const sealed = await sealedApp(modelFiles());
    await approveModel(sealed);
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("first"),
      answer("never sent"),
    ]);
    // As an agent's permission revoked mid-call: it holds as the call
    // starts and for its first request, then no more.
    let checks = 0;
    const stillAllowed = async () => {
      checks += 1;
      if (checks > 2) {
        throw permissionErrors.create("permission.denied", { action: "call" });
      }
      await Promise.resolve();
    };
    const answered = await callAppFunction(
      withProvider,
      sealed.owner,
      sealed.app,
      requestFor(sealed.release, "assist.twice", {}),
      "workflow",
      { deadline: Date.now() + 60_000, stillAllowed }
    );
    expect({
      outcome: outcomeOf(answered.result),
      sent: provider.requests.length,
    }).toStrictEqual({ outcome: "first|permission.denied", sent: 1 });
  });

  it("answer two racing revocations alike, recording one", async () => {
    const sealed = await sealedApp(modelFiles());
    const binding = await approveModel(sealed);
    const admins = [await person("admin"), await person("admin")];
    const settled = await Promise.all(
      admins.map(
        async (admin) =>
          await failure(async () => {
            await revokeBinding(env, admin, subjectOf(sealed), binding.id);
          })
      )
    );
    // Revoking it twice records it once: the loser changes nothing.
    const revoked = await auditedFor(
      "app.resource_binding.revoked",
      sealed.app
    );
    expect({ settled, recorded: revoked.length }).toStrictEqual({
      settled: ["ok", "ok"],
      recorded: 1,
    });
  });

  it("bind the Brain only to the App's own grant to read it", async () => {
    const { sealed, admin } = await deskApp();
    const other = await deskApp();
    const refusal = async (permissionId: string) =>
      await failure(
        async () =>
          await approveBinding(env, admin, subjectOf(sealed), {
            alias: "brain",
            target: { kind: "brain", permissionId },
            reviewed: { version: 1 },
          })
      );
    expect({
      anotherApps: await refusal(other.permission),
      none: await refusal(crypto.randomUUID()),
    }).toStrictEqual({
      anotherApps: "binding.invalid",
      none: "binding.invalid",
    });
  });
});
