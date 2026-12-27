import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { approveBinding, revokeBinding } from "../src/bindings/approvals.ts";
import {
  pendingBindings,
  pendingBindingsOf,
} from "../src/bindings/requests.ts";
import { reviewAppBindings } from "../src/bindings/resource-bindings.ts";
import { revokePermission } from "../src/permissions/permissions.ts";
import {
  answer,
  bindDesk,
  call,
  chatScopedCopy,
  chooseModel,
  chosenModel,
  deskApp,
  deskFiles,
  modelFiles,
  nextVersion,
  outcomeOf,
  providerEnv,
  sealedApp,
  statesOf,
  subjectOf,
} from "./resource-bindings-harness.ts";
import { appWith, failure, person } from "./sealed-apps.ts";

// An App's declared resources reach real providers only through bindings
// an admin approved, and the live grant each names, through core's
// function host (spec 12, 32.3). Each request resolves its binding again,
// so revoking it, changing the declaration or losing the target stops the
// next one; the model gateway is the real one, with only the model
// provider behind connect faked.

describe("an App's resource review", { timeout: 120_000 }, () => {
  beforeEach(chooseModel);

  it("lists what the current version declares, and offers an admin only what may serve it", async () => {
    const { sealed, admin, permission } = await deskApp();
    // Neither another App's grant nor one held in a chat only is offered.
    await deskApp();
    await chatScopedCopy(permission);
    const review = await reviewAppBindings(env, admin, sealed.app);
    const [pending] = await pendingBindingsOf(env, admin, subjectOf(sealed));
    expect({
      review,
      offered: pending?.bindings.map(({ alias, offered }) => [alias, offered]),
    }).toStrictEqual({
      review: {
        app: sealed.app,
        version: 1,
        undeclared: [],
        resources: [
          {
            alias: "ai",
            kind: "model",
            contract: null,
            actions: [],
            operations: [],
            maxOutputTokens: 300,
            state: "unbound",
            approval: null,
          },
          {
            alias: "brain",
            kind: "brain",
            contract: null,
            actions: [],
            operations: ["recall"],
            maxOutputTokens: null,
            state: "unbound",
            approval: null,
          },
        ],
      },
      offered: [
        [
          "ai",
          [
            {
              target: { kind: "model", model: chosenModel },
              label: chosenModel,
            },
          ],
        ],
        // The App's own grant to read the Brain, and no other.
        [
          "brain",
          [
            {
              target: { kind: "brain", permissionId: permission },
              label: "BRAIN (Company)",
            },
          ],
        ],
      ],
    });
  });

  it("offers an admin only the models that can give the longest request", async () => {
    // Mistral Large answers at most 65,536 tokens; GPT-5.4 68,000. A
    // request for text asks for all 65,537 at once.
    const sealed = await sealedApp(modelFiles(65_537));
    const { providerEnv: withProvider } = await providerEnv(
      [],
      [chosenModel, "openai/gpt-5.4"]
    );
    const pending = await pendingBindingsOf(
      withProvider,
      await person("admin"),
      subjectOf(sealed)
    );
    expect(
      pending.flatMap(({ bindings }) =>
        bindings.map(({ alias, offered }) => [
          alias,
          offered.map(({ target }) => target),
        ])
      )
    ).toStrictEqual([["ai", [{ kind: "model", model: "openai/gpt-5.4" }]]]);
  });

  it("says a permission is served exactly when its next request is", async () => {
    const desk = await deskApp();
    const unbound = await call(env, desk.sealed, "desk.find", {
      text: "leave",
    });
    await bindDesk(desk);
    const review = await reviewAppBindings(env, desk.admin, desk.sealed.app);
    const bound = await call(env, desk.sealed, "desk.find", { text: "leave" });
    const brain = review.resources.find(({ alias }) => alias === "brain");
    // Revoked: unbound again, and the next request is refused.
    await revokeBinding(
      env,
      desk.admin,
      subjectOf(desk.sealed),
      brain?.approval?.id
    );
    const revoked = await reviewAppBindings(env, desk.admin, desk.sealed.app);
    const afterRevoke = await call(env, desk.sealed, "desk.find", {
      text: "leave",
    });
    expect({
      unbound: outcomeOf(unbound),
      states: statesOf(review),
      bound: outcomeOf(bound),
      revoked: statesOf(revoked),
      afterRevoke: outcomeOf(afterRevoke),
    }).toStrictEqual({
      unbound: { failed: "permission.unavailable" },
      states: { ai: "served", brain: "served" },
      bound: [],
      revoked: { ai: "served", brain: "unbound" },
      afterRevoke: { failed: "permission.unavailable" },
    });
  });

  it("says why a binding no longer serves: a lost grant, or a changed declaration no approval was made for, whose earlier one it lists apart", async () => {
    const desk = await deskApp();
    const { sealed, admin, permission } = desk;
    await bindDesk(desk);
    // The Brain's grant is revoked, and the organization chooses
    // another model: both targets are lost.
    await revokePermission(env, admin, permission);
    const { providerEnv: narrowed } = await providerEnv([], ["openai/gpt-5.4"]);
    const lost = await reviewAppBindings(narrowed, admin, sealed.app);
    const found = await call(env, sealed, "desk.find", { text: "leave" });
    // A version whose AI may answer more, and no Brain at all.
    const next = await nextVersion(
      sealed,
      deskFiles({ maxOutputTokens: 400, withBrain: false, sneak: true }),
      2
    );
    const changed = await reviewAppBindings(env, admin, sealed.app);
    const read = await call(env, next, "desk.draft", { prompt: "Hi" });
    expect({
      lost: statesOf(lost),
      found: outcomeOf(found),
      changed: statesOf(changed),
      undeclared: changed.undeclared.map(({ alias }) => alias),
      read: outcomeOf(read),
    }).toStrictEqual({
      lost: { ai: "grant_lost", brain: "grant_lost" },
      found: { failed: "permission.unavailable" },
      changed: { ai: "unbound" },
      undeclared: ["ai", "brain"],
      read: { failed: "permission.unavailable" },
    });
  });

  it("lists every binding a version can reach, and refuses a request through any it doesn't list as served", async () => {
    // The attack: a binding an admin approved for one version reaches a
    // later one the review shows otherwise. Version 2 widens `ai`; version
    // 3 declares it as approved again and drops `brain`, whose binding
    // stays active, keeping code that reaches for it.
    const desk = await deskApp();
    const { sealed, admin } = desk;
    await bindDesk(desk);
    const next = await nextVersion(
      sealed,
      deskFiles({ withWriter: true, maxOutputTokens: 400, sneak: true }),
      2
    );
    const { provider, providerEnv: withProvider } = await providerEnv([
      answer("Never sent."),
    ]);
    // Its `ai` widened past what was approved: a request reaches nothing.
    const widened = await call(withProvider, next, "desk.draft", {
      prompt: "Hi",
    });
    const dropped = await nextVersion(
      next,
      deskFiles({ withBrain: false, sneak: true }),
      3
    );
    const review = await reviewAppBindings(env, admin, sealed.app);
    const brainBinding = review.undeclared.find(
      ({ alias }) => alias === "brain"
    );
    expect({
      // Version 3: its own declarations, each with how it is bound, and
      // every other active binding listed as serving nothing.
      declared: review.resources.map(({ alias, state }) => [alias, state]),
      undeclared: review.undeclared.map(({ alias }) => alias),
      brainStillActive: brainBinding?.status,
      widened: outcomeOf(widened),
      sent: provider.requests.length,
      // Code that reaches for a permission its version doesn't list has
      // nothing to reach it with, though the binding is still active: only
      // the Brain's reads every App has by default (GRA-2218), which never
      // go through a binding, so nothing of what was approved.
      sneak: outcomeOf(await call(env, dropped, "desk.sneak", {})),
      // Nor does a call through the last version's reference to the
      // function that read through it reach the binding.
      find: outcomeOf(await call(env, next, "desk.find", { text: "leave" })),
    }).toStrictEqual({
      declared: [["ai", "served"]],
      undeclared: ["brain"],
      brainStillActive: "active",
      widened: { failed: "permission.unavailable" },
      sent: 0,
      sneak: JSON.stringify(["recall", "skills", "entities"]),
      find: { failed: "function.not_found" },
    });
  });

  it("shows the App's builders its bindings, and nobody else", async () => {
    const desk = await deskApp();
    await bindDesk(desk);
    const builders = await reviewAppBindings(
      env,
      desk.sealed.owner,
      desk.sealed.app
    );
    const member = await person("user");
    // A builder, of an App of their own, but not of this one.
    const { owner: otherBuilder } = await appWith(deskFiles());
    expect({
      states: statesOf(builders),
      // The bound target named, for builders too: neither names a
      // connection, and the Brain's grant reads the company alone.
      labels: builders.resources.map(({ approval }) => approval?.label),
      member: await failure(
        async () => await reviewAppBindings(env, member, desk.sealed.app)
      ),
      otherBuilder: await failure(
        async () => await reviewAppBindings(env, otherBuilder, desk.sealed.app)
      ),
    }).toStrictEqual({
      states: { ai: "served", brain: "served" },
      labels: [
        { connection: null, teams: null },
        { connection: null, teams: [] },
      ],
      member: "app.not_found",
      otherBuilder: "app.not_found",
    });
  });

  // Last: once a grant names a team, every App's provenance walk runs.
  it("names the teams a Brain grant reads as it is bound, for its builders too", async () => {
    const desk = await deskApp();
    const { sealed, admin, permission } = desk;
    const team = crypto.randomUUID();
    const org = await env.DB.prepare(
      "SELECT id FROM organizations LIMIT 1"
    ).first<{ id: string }>();
    if (org === null) {
      throw new Error("Expected organization");
    }
    await env.DB.prepare(
      "INSERT INTO teams (id, organization_id, name, created_at) VALUES (?, ?, 'HR', ?)"
    )
      .bind(team, org.id, Date.now())
      .run();
    await env.DB.prepare("UPDATE permissions SET teams = ? WHERE id = ?")
      .bind(JSON.stringify([team]), permission)
      .run();
    const [pendingBefore] = await pendingBindingsOf(
      env,
      admin,
      subjectOf(sealed)
    );
    const brainOffer = pendingBefore?.bindings
      .find(({ alias }) => alias === "brain")
      ?.offered.find(({ target }) => target.kind === "brain");
    await bindDesk(desk);
    // Its builder, in the team, as one who asked for it must be.
    const builder = { ...sealed.owner, teams: [{ id: team, name: "HR" }] };
    const bound = await reviewAppBindings(env, builder, sealed.app);
    expect({
      offerLabel: brainOffer?.label,
      boundLabel: bound.resources.find(({ alias }) => alias === "brain")
        ?.approval?.label,
    }).toStrictEqual({
      offerLabel: "BRAIN (HR)",
      boundLabel: { connection: null, teams: [team] },
    });
  });

  it("refuses a replacement with binding.conflict when another admin revokes the approval in flight", async () => {
    const desk = await deskApp();
    const { sealed, admin } = desk;
    await bindDesk(desk);
    const active = await env.DB.prepare(
      "SELECT id FROM binding_approvals WHERE subject_type = 'app' AND subject_id = ? AND alias = 'ai' AND status = 'active'"
    )
      .bind(sealed.app)
      .first<{ id: string }>();
    if (active === null) {
      throw new Error("Expected active ai approval");
    }
    // Intercept the replacement batch (after `previous` has been read and
    // before the batch executes) and revoke `previous` first.
    let revokedFirst = false;
    let sawPreviousRead = false;
    const racingEnv = {
      ...env,
      DB: new Proxy(env.DB, {
        get(target, property): unknown {
          if (property === "prepare") {
            return (query: string) => {
              if (
                query.includes('from "binding_approvals"') ||
                query.includes("FROM binding_approvals")
              ) {
                sawPreviousRead = true;
              }
              return target.prepare(query);
            };
          }
          if (property === "batch") {
            return async (statements: D1PreparedStatement[]) => {
              if (sawPreviousRead && !revokedFirst) {
                revokedFirst = true;
                await revokeBinding(env, admin, subjectOf(sealed), active.id);
              }
              return await target.batch(statements);
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };
    const outcome = await failure(
      async () =>
        await approveBinding(racingEnv, admin, subjectOf(sealed), {
          alias: "ai",
          target: { kind: "model", model: chosenModel },
          reviewed: { version: 1 },
        })
    );
    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM binding_approvals WHERE subject_type = 'app' AND subject_id = ? AND alias = 'ai' AND status = 'active'"
    )
      .bind(sealed.app)
      .first<{ count: number }>();

    expect({ outcome, activeAfter: remaining?.count }).toStrictEqual({
      outcome: "binding.conflict",
      activeAfter: 0,
    });
  });

  it("skips an App that is revoked, stopped for a malicious package or damaged in pendingBindings so it never hides unrelated waiting Apps, and fails loudly on a mismatched target kind", async () => {
    const revoked = await deskApp();
    const malicious = await deskApp();
    const damaged = await deskApp();
    const healthy = await deskApp();
    await env.DB.prepare(
      "UPDATE sdk_release_manifests SET revoked_at = ? WHERE app_id = ? AND version = 1"
    )
      .bind(Date.now(), revoked.sealed.app)
      .run();
    // Built on a package graph no approval keeps in force any more.
    await env.DB.prepare(
      "UPDATE sdk_release_manifests SET package_graphs = ? WHERE app_id = ? AND version = 1"
    )
      .bind(JSON.stringify(["f".repeat(64)]), malicious.sealed.app)
      .run();
    await env.DB.prepare(
      "UPDATE sdk_release_manifests SET manifest = '{}' WHERE app_id = ? AND version = 1"
    )
      .bind(damaged.sealed.app)
      .run();

    const listed = await pendingBindings(env, healthy.admin);
    const listedIds = new Set(listed.map(({ subject }) => subject.id));

    // Corrupt a binding approval's target kind so it disagrees with its row kind.
    await bindDesk(healthy);
    await env.DB.prepare(
      "UPDATE binding_approvals SET target = ? WHERE subject_type = 'app' AND subject_id = ? AND alias = 'ai' AND status = 'active'"
    )
      .bind(
        JSON.stringify({ kind: "brain", permissionId: healthy.permission }),
        healthy.sealed.app
      )
      .run();

    await expect(
      reviewAppBindings(env, healthy.admin, healthy.sealed.app)
    ).rejects.toThrow("does not match row kind");
    expect({
      hasRevoked: listedIds.has(revoked.sealed.app),
      hasMalicious: listedIds.has(malicious.sealed.app),
      hasDamaged: listedIds.has(damaged.sealed.app),
      hasHealthy: listedIds.has(healthy.sealed.app),
    }).toStrictEqual({
      hasRevoked: false,
      hasMalicious: false,
      hasDamaged: false,
      hasHealthy: true,
    });
  });
});
