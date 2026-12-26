import { soulSchemaUrl } from "@grasp-os/shared/definition-formats";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalText } from "@grasp-os/shared/json";
import type { Key, TeammatesApi } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  removeBuiltinBlueprint,
  unshippedBuiltins,
} from "../src/app-blueprints.ts";
import { teammateObject } from "../src/platform/durable-objects.ts";
import { createProfile } from "../src/teammate-access.ts";
import { says } from "./agent-chat.ts";
import { landingAt } from "./d1-landing.ts";
import {
  connectedDirectory,
  directoryHolds,
  directoryUser,
} from "./directory.ts";
import { mockIdp } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import { fakeProvider } from "./model-provider.ts";
import { racingDb } from "./racing-db.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  entraPerson,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  signedInWithRole,
} from "./sign-in.ts";
import { reviewed, setup, work } from "./teammate-review.ts";

// Attack the boundary between private desk and public edition, and the
// gap between preparing a copy's desk and committing the copy in D1.
const idp = mockIdp();
const shared = {
  description: "Writes answers to customer questions.",
  playbook: "Keep it short.",
};
const keyOf = ({ teammateId, generation }: Key) => ({ teammateId, generation });
const source = async (api: TeammatesApi, backupId?: string) =>
  keyOf(await api.create({ ...setup, backupId, key: crypto.randomUUID() }));
const publish = async (maker: TeammatesApi) => {
  const key = await source(maker);
  const { id } = await maker.blueprints.mark({ ...key, ...shared });
  return { teammateId: key.teammateId, id };
};

/** A playbook of rules, a note of what they sell and a skill of its own. */
const typed = (sells: string) =>
  `Keep it short.\n\n## Good to know\n- What we sell:${sells}\n\n## Use when an order is late\nSay when it left us.`;

describe("Company Soul blueprints", () => {
  it("publishes only the reviewed edition and creates one independent desk per Get key", async () => {
    const owner = await signedInApi(idp, "user");
    const colleague = await signedInApi(idp, "user");
    const maker = owner.api.teammates;
    const getter = colleague.api.teammates;
    const key = await source(maker, colleague.userId);
    await maker.savePlaybook({
      ...key,
      version: 1,
      body: "Private account instructions.",
    });
    const publication = { ...key, ...shared };
    await expect(outcome(getter.blueprints.mark(publication))).resolves.toBe(
      "teammate.forbidden"
    );
    await expect(outcome(getter.playbook(key))).resolves.toBe(
      "teammate.forbidden"
    );
    const events = await auditedDuring(async () => {
      const { id } = await maker.blueprints.mark(publication);
      const seen = await getter.get({ teammateId: key.teammateId });
      const definition = {
        $schema: soulSchemaUrl,
        name: setup.name,
        role: setup.role,
        hue: setup.hue,
        shape: setup.shape,
        variant: setup.variant,
        starter: setup.starter,
        ...shared,
      };
      expect(seen.shared).toStrictEqual({
        id,
        description: shared.description,
      });
      const stored = await env.DB.prepare(
        "SELECT definition,definition_hash FROM blueprints WHERE id=?"
      )
        .bind(id)
        .first();
      const text = canonicalText(definition);
      expect(stored).toStrictEqual({
        definition: text,
        definition_hash: await sha256Hex(text),
      });
      const request = { blueprint: id, key: crypto.randomUUID() };
      const [copy, replay] = await Promise.all([
        getter.blueprints.create(request),
        getter.blueprints.create(request),
      ]);
      expect(copy).toMatchObject({
        teammateId: replay.teammateId,
        ownerId: colleague.userId,
        shape: setup.shape,
        variant: setup.variant,
        generation: 1,
        calendar: "none",
        management: {
          blueprintId: null,
          outsideMail: "off",
          backupId: null,
          backupName: null,
        },
      });
      await maker.blueprints.unmark({ blueprint: id });
      expect({
        retry: keyOf(await getter.blueprints.create(request)),
        book: await getter.playbook(keyOf(copy)),
        originalOwner: await outcome(maker.playbook(keyOf(copy))),
        stale: await outcome(
          getter.blueprints.create({ ...request, key: crypto.randomUUID() })
        ),
      }).toMatchObject({
        retry: keyOf(copy),
        book: { items: [{ version: 1, body: shared.playbook }] },
        originalOwner: "teammate.forbidden",
        stale: "teammate.not_found",
      });
    });
    const actions = events.filter(
      (event) => event.detail?.blueprint !== undefined
    );
    expect(actions).toMatchObject([
      {
        action: "teammate.changed",
        actor: { userId: owner.userId },
        detail: { operation: "marked" },
      },
      { action: "teammate.created", actor: { userId: colleague.userId } },
      {
        action: "teammate.changed",
        actor: { userId: owner.userId },
        detail: { operation: "unmarked" },
      },
    ]);
  });

  it("refuses publication when the owner pauses the Soul between review and the write", async () => {
    const owner = await signedInApi(idp, "user");
    const maker = owner.api.teammates;
    const key = await source(maker);
    const pause = landingAt(
      /insert into "blueprints"/iu,
      "before",
      async () => await maker.update({ ...key, state: "paused" })
    );
    const { core } = await openRpc(owner.session, pause);
    using racing = core.authenticate();
    const result = await outcome(
      racing.teammates.blueprints.mark({ ...key, ...shared })
    );
    expect({
      landed: pause.landed(),
      result,
      profile: await maker.get({ teammateId: key.teammateId }),
    }).toMatchObject({
      landed: true,
      result: "teammate.conflict",
      profile: { state: "paused", management: { blueprintId: null } },
    });
  });

  it("accepts both concurrent withdrawals and audits only the one that removed the edition", async () => {
    const owner = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const maker = owner.api.teammates;
    const { teammateId, id: blueprint } = await publish(maker);
    const removal = landingAt(
      /delete from "blueprints"/iu,
      "before",
      async () => {
        await admin.api.teammates.blueprints.unmark({ blueprint });
      }
    );
    const { core } = await openRpc(owner.session, removal);
    using racing = core.authenticate();
    const events = await auditedDuring(async () => {
      await racing.teammates.blueprints.unmark({ blueprint });
    });
    expect({
      landed: removal.landed(),
      profile: await maker.get({ teammateId }),
      events: events.filter(({ detail }) => detail?.blueprint === blueprint),
    }).toMatchObject({
      landed: true,
      profile: { management: { blueprintId: null } },
      events: [
        { actor: { userId: admin.userId }, detail: { operation: "unmarked" } },
      ],
    });
  });

  it("limits the audience to members, the publisher to the owner, and Get to creators", async () => {
    const owner = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const guest = await signedInWithRole(idp, "user");
    await env.DB.prepare("UPDATE members SET role='guest' WHERE user_id=?")
      .bind(guest.userId)
      .run();
    const { core } = await openRpc(guest.session);
    using visitor = core.authenticate();
    const publication = { ...(await source(owner.api.teammates)), ...shared };
    const { id: blueprint } =
      await owner.api.teammates.blueprints.mark(publication);
    const request = { blueprint, key: crypto.randomUUID() };
    const api = member.api.teammates.blueprints;
    const management = admin.api.teammates.blueprints;
    await admin.api.orgSettings.updateMemberTeammates({ on: false });
    try {
      const theirs = { view: "directory", ownerId: owner.userId } as const;
      await expect(member.api.teammates.list(theirs)).resolves.toMatchObject({
        items: [{ shared: { id: blueprint } }],
      });
      expect({
        guestList: await outcome(visitor.teammates.list(theirs)),
        guestCopy: await outcome(visitor.teammates.blueprints.create(request)),
        disabled: await outcome(api.create(request)),
        adminMark: await outcome(management.mark(publication)),
        memberRemoval: await outcome(api.unmark({ blueprint })),
        adminCopy: await outcome(management.create(request)),
      }).toStrictEqual({
        guestList: "auth.unauthenticated",
        guestCopy: "auth.unauthenticated",
        disabled: "teammate.forbidden",
        adminMark: "teammate.forbidden",
        memberRemoval: "teammate.forbidden",
        adminCopy: "ok",
      });
    } finally {
      await admin.api.orgSettings.updateMemberTeammates({ on: true });
    }
    const by = await member.api.whoami();
    const racing = racingDb(async () => {
      await management.unmark({ blueprint });
    });
    const events = await auditedDuring(async () => {
      await expect(
        outcome(createProfile({ ...env, DB: racing }, by, request))
      ).resolves.toBe("teammate.not_found");
    });
    expect(
      events.filter(({ detail }) => detail?.blueprint === blueprint)
    ).toMatchObject([
      {
        actor: { type: "person", userId: admin.userId },
        detail: { operation: "unmarked" },
      },
    ]);
    await expect(
      member.api.teammates.list({ view: "mine" })
    ).resolves.toMatchObject({ items: [] });
  });

  it("keeps edits private until shared again and rejects stale links and changed retries", async () => {
    const owner = await signedInApi(idp, "user");
    const member = await signedInApi(idp, "user");
    const maker = owner.api.teammates;
    const api = member.api.teammates.blueprints;
    const key = await source(maker);
    const { id } = await maker.blueprints.mark({ ...key, ...shared });
    await maker.savePlaybook({ ...key, version: 1, body: "Private change." });
    const changed = keyOf(
      await maker.update({
        ...key,
        profile: {
          name: "Finn",
          role: setup.role,
          hue: setup.hue,
          shape: setup.shape,
          variant: setup.variant,
          outsideMail: "review",
        },
      })
    );
    const request = { blueprint: id, key: crypto.randomUUID() };
    const copy = await api.create(request);
    expect(copy.name).toBe(setup.name);
    await expect(
      member.api.teammates.playbook(keyOf(copy))
    ).resolves.toMatchObject({ items: [{ body: shared.playbook }] });
    await expect(
      outcome(maker.blueprints.mark({ ...key, ...shared }))
    ).resolves.toBe("teammate.conflict");
    const next = await maker.blueprints.mark({
      ...changed,
      ...shared,
      playbook: "Revised edition.",
    });
    await maker.blueprints.unmark({ blueprint: id });
    expect({
      changed: await outcome(api.create({ ...request, blueprint: next.id })),
      stale: await outcome(
        api.create({ ...request, key: crypto.randomUUID() })
      ),
    }).toStrictEqual({
      changed: "teammate.conflict",
      stale: "teammate.not_found",
    });
    const fresh = await api.create({
      blueprint: next.id,
      key: crypto.randomUUID(),
    });
    expect({
      name: fresh.name,
      book: await member.api.teammates.playbook(keyOf(fresh)),
    }).toMatchObject({
      name: "Finn",
      book: { items: [{ body: "Revised edition." }] },
    });
  });

  it("withdraws on pause, handover, erasure and removal without touching copies", async () => {
    const owner = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const maker = owner.api.teammates;
    const receiver = admin.api.teammates;
    const key = await source(maker);
    const { id: blueprint } = await maker.blueprints.mark({
      ...key,
      ...shared,
    });
    const copy = await receiver.blueprints.create({
      blueprint,
      key: crypto.randomUUID(),
    });
    const paused = keyOf(await maker.update({ ...key, state: "paused" }));
    await expect(
      outcome(maker.blueprints.mark({ ...paused, ...shared }))
    ).resolves.toBe("teammate.paused");
    const awake = keyOf(await maker.update({ ...paused, state: "active" }));
    await expect(
      outcome(
        receiver.blueprints.create({ blueprint, key: crypto.randomUUID() })
      )
    ).resolves.toBe("teammate.not_found");
    const before = await maker.blueprints.mark({ ...awake, ...shared });
    const moved = keyOf(
      await receiver.update({ ...awake, ownerId: admin.userId })
    );
    const current = keyOf(await receiver.update({ ...moved, state: "active" }));
    await expect(
      outcome(
        receiver.blueprints.create({
          blueprint: before.id,
          key: crypto.randomUUID(),
        })
      )
    ).resolves.toBe("teammate.not_found");
    const last = await receiver.blueprints.mark({ ...current, ...shared });
    await receiver.erase(current);
    const other = await maker.blueprints.mark({
      ...(await source(maker)),
      ...shared,
    });
    const actions = await auditedDuring(
      async () => await admin.api.members.remove(owner.userId)
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        actor: { type: "system" },
        action: "teammate.changed",
        detail: {
          field: "blueprint",
          operation: "unmarked",
          generation: 2,
          blueprint: other.id,
        },
      })
    );
    const stored = await env.DB.prepare(
      "SELECT count(*) FROM blueprints WHERE id IN (?, ?, ?, ?)"
    )
      .bind(blueprint, before.id, last.id, other.id)
      .first("count(*)");
    expect({
      stored,
      surviving: await receiver.playbook(keyOf(copy)),
    }).toMatchObject({
      stored: 0,
      surviving: { items: [{ body: shared.playbook }] },
    });
  });

  it("hides a maker's editions through a directory suspension and withdraws them on becoming a guest", async () => {
    const { admin } = await connectedDirectory(idp);
    const api = admin.api.teammates;
    const oid = crypto.randomUUID();
    const session = await signedIn(
      idp,
      "microsoft",
      entraPerson(acmeTenant, "acme.test", { oid })
    );
    const { core } = await openRpc(session);
    using employee = core.authenticate();
    const guest = await signedInApi(idp, "user");
    const suspended = await publish(employee.teammates);
    const demoted = await publish(guest.api.teammates);
    await directoryHolds([directoryUser({ id: oid, accountEnabled: false })]);
    await runClockTask("directory.people");
    await env.DB.prepare("UPDATE members SET role='guest' WHERE user_id=?")
      .bind(guest.userId)
      .run();
    const seen = async ({ teammateId, id }: typeof suspended) => {
      const soul = await api.get({ teammateId });
      return {
        state: soul.state,
        blueprintId: soul.management?.blueprintId,
        listed: soul.shared?.id === id,
        copy: await outcome(
          api.blueprints.create({ blueprint: id, key: crypto.randomUUID() })
        ),
      };
    };
    const kept = { state: "active", blueprintId: suspended.id };
    const hidden = { listed: false, copy: "teammate.not_found" };
    expect([await seen(suspended), await seen(demoted)]).toStrictEqual([
      { ...kept, ...hidden },
      { state: "paused", blueprintId: null, ...hidden },
    ]);
    await directoryHolds([directoryUser({ id: oid })]);
    // The directory is read once a day.
    const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    await runClockTask("directory.people", {}, later);
    await expect(seen(suspended)).resolves.toStrictEqual({
      ...kept,
      listed: true,
      copy: "ok",
    });
  });

  it("reads older profiles and desks without carrying invisible guidance into the writer or a publication", async () => {
    const owner = await signedInApi(idp, "user");
    const api = owner.api.teammates;
    const key = await source(api);
    // Both stores were written before the current input checks.
    await env.DB.prepare("UPDATE teammates SET name=?,role=? WHERE id=?")
      .bind("A\u200Bda", "Answer\u{E0041}\u{E0042} Writer", key.teammateId)
      .run();
    await runInDurableObject(
      teammateObject(env, key.teammateId),
      (_desk, state) => {
        state.storage.sql.exec(
          "UPDATE playbook_versions SET body=? WHERE version=1",
          "Ask\uFE0F for missing\u200D details."
        );
      }
    );
    const profile = await api.get({ teammateId: key.teammateId });
    const {
      items: [book],
    } = await api.playbook(key);
    expect({ profile, book }).toMatchObject({
      profile: { name: setup.name, role: setup.role },
      book: { version: 1, body: setup.playbook },
    });
    const provider = await fakeProvider(
      says(
        JSON.stringify({
          asks: [],
          body: "Please share the details.",
          language: "en",
          cited: [],
          usedSlots: [],
          lines: [],
          uncounted: [],
          noReplyReason: null,
        })
      )
    );
    const draft = await api.assign({
      ...key,
      ...work,
      key: crypto.randomUUID(),
    });
    await reviewed(api, { ...key, draftId: draft.draftId ?? "" });
    const call = JSON.stringify(provider.requests[0]?.body);
    expect(call).toContain(setup.role);
    expect(call).toContain(setup.playbook);
    const { id } = await api.blueprints.mark({
      ...key,
      description: "Writes\u200B short replies.",
      playbook: "Keep\u200D it\u{E0061}\u{E0062} short. 👩\u200D💻 ❤\uFE0F",
    });
    const stored = await env.DB.prepare(
      "SELECT definition FROM blueprints WHERE id=?"
    )
      .bind(id)
      .first<string>("definition");
    expect(JSON.parse(stored ?? "null")).toMatchObject({
      name: setup.name,
      role: setup.role,
      description: "Writes short replies.",
      playbook: "Keep it short. 👩\u200D💻 ❤\uFE0F",
    });
    // An edition shared before a Soul could have a made look says no number.
    const before = await env.DB.prepare(
      "UPDATE blueprints SET definition=json_remove(definition,'$.variant') WHERE id=? RETURNING definition"
    )
      .bind(id)
      .first<string>("definition");
    await env.DB.prepare("UPDATE blueprints SET definition_hash=? WHERE id=?")
      .bind(await sha256Hex(before ?? ""), id)
      .run();
    await expect(
      api.blueprints.create({ blueprint: id, key: crypto.randomUUID() })
    ).resolves.toMatchObject({ shape: setup.shape, variant: null });
  });

  it("are told from a built-in one by the database, which takes no definition's hash without a teammate", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO blueprints(id,name,description,tree,definition,definition_hash,permissions,workflows,marked_at) VALUES (?,'Notes','','tree','{}',?,'[]','[]',1)"
      )
        .bind(crypto.randomUUID(), "hash")
        .run()
    ).rejects.toThrow("blueprints_kind");
  });

  it("rejects known credentials, unlisted fields and outdated definitions", async () => {
    const owner = await signedInApi(idp, "user");
    const api = owner.api.teammates;
    const key = await source(api);
    const secret = ["ghp", "_", "Q".repeat(36)].join("");
    const injected = { ...key, ...shared, ownerId: owner.userId };
    const { id } = await api.blueprints.mark({ ...key, ...shared });
    const request = { blueprint: id, key: crypto.randomUUID() };
    const elevated = { ...request, outsideMail: "review" };
    expect({
      description: await outcome(
        api.blueprints.mark({ ...key, ...shared, description: secret })
      ),
      playbook: await outcome(
        api.blueprints.mark({
          ...key,
          ...shared,
          playbook: secret.replace("_", "_\u200B\u{E0061}"),
        })
      ),
      owner: await outcome(api.blueprints.mark(injected)),
      elevated: await outcome(api.blueprints.create(elevated)),
      intact: await outcome(api.blueprints.create(request)),
    }).toStrictEqual({
      description: "teammate.credential_found",
      playbook: "teammate.credential_found",
      owner: "teammate.invalid",
      elevated: "teammate.invalid",
      intact: "ok",
    });
    await expect(
      env.DB.prepare("UPDATE blueprints SET permissions='[]' WHERE id=?")
        .bind(id)
        .run()
    ).rejects.toThrow("blueprints_kind");
    // A changed but still valid document must fail before it reaches a desk.
    await env.DB.prepare(
      "UPDATE blueprints SET definition=json_set(definition,'$.role','Changed') WHERE id=?"
    )
      .bind(id)
      .run();
    await expect(
      createProfile(env, await owner.api.whoami(), {
        blueprint: id,
        key: crypto.randomUUID(),
      })
    ).rejects.toThrow("hash");
    const old = canonicalText({
      $schema: soulSchemaUrl,
      name: "Earlier",
      description: "What it did then",
    });
    await env.DB.prepare(
      "UPDATE blueprints SET definition=?,definition_hash=? WHERE id=?"
    )
      .bind(old, await sha256Hex(old), id)
      .run();
    await expect(
      outcome(
        api.blueprints.create({ blueprint: id, key: crypto.randomUUID() })
      )
    ).resolves.toBe("version.outdated");
    const ref = { teammateId: key.teammateId };
    const before = await api.get(ref);
    await api.blueprints.unmark({ blueprint: id });
    const after = await api.get(ref);
    expect({
      before: before.management?.blueprintId,
      after: after.management?.blueprintId,
      listed: after.shared,
    }).toStrictEqual({ before: id, after: null, listed: null });
  });

  it("gives nobody what its owner noted: each note is a blank in a copy", async () => {
    const owner = await signedInApi(idp, "user");
    const member = await signedInApi(idp, "user");
    const maker = owner.api.teammates;
    const { id: blueprint } = await maker.blueprints.mark({
      ...(await source(maker)),
      ...shared,
      playbook: typed(" oak chairs"),
    });
    const copy = keyOf(
      await member.api.teammates.blueprints.create({
        blueprint,
        key: crypto.randomUUID(),
      })
    );
    const { items } = await member.api.teammates.playbook(copy);

    expect(items.map(({ body }) => body)).toStrictEqual([typed("")]);
  });

  it("keeps a Soul outside App listing, creation and built-in removal", async () => {
    const owner = await signedInApi(idp, "builder");
    const api = owner.api.teammates;
    const apps = owner.api.apps.blueprints;
    const { id } = await api.blueprints.mark({
      ...(await source(api)),
      ...shared,
    });
    const list = await apps.list();
    expect(list.map((entry) => entry.id)).not.toContain(id);
    await expect(outcome(apps.create(id, { name: "Copy" }))).resolves.toBe(
      "app.blueprint_not_found"
    );
    await apps.unmark(id);
    await expect(unshippedBuiltins(env, [])).resolves.not.toContain(id);
    await removeBuiltinBlueprint(env, id);
    await expect(
      api.blueprints.create({ blueprint: id, key: crypto.randomUUID() })
    ).resolves.toMatchObject({ name: setup.name });
  });
});
