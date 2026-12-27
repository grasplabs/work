import { brainOf } from "@grasp-os/brain/contract";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addSource } from "../src/brain/index.ts";
import {
  appRead,
  audienceCut,
  brainReadsAreCompanyWide,
  brainVersionRead,
  encodeBrainPin,
  erasedSources,
  outsideReadOf,
  parseBrainPin,
  readableSources,
  skillReads,
  untrustedBrainTextForWeb,
  webRead,
} from "../src/chat/assistant/history-access.ts";
import type { Pin } from "../src/chat/assistant/history-access.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, signedInWithRole, unique } from "./sign-in.ts";
import { newTeam, leaveTeam } from "./teams.ts";

// Replaying a pin under a wider reader, reusing a verdict for another
// placement or accepting an unknown format can expose a withheld run.
const idp = mockIdp();
const scopeFor = (personId: string) => ({
  personId,
  agentId: chatAgentId,
  workspaceId: personalWorkspaceId(personId),
  chatId: chatIdSchema.parse(crypto.randomUUID()),
});

const upload = async (readers: Parameters<typeof addSource>[1]["readers"]) =>
  await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text: "Delivery schedule",
    readers,
  });

describe("Brain history pins", () => {
  it("checks each version at its original reach and applies the chat audience to company reads", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const teamId = await newTeam(userId);
    const scope = scopeFor(userId);
    const own = await upload({ kind: "owner", personId: userId });
    const team = await upload({ kind: "team", teamId });
    const company = await upload({ kind: "everyone" });
    const personal = brainVersionRead(own, "person");
    const teams = brainVersionRead(team, "teams");
    const everyone = brainVersionRead(company, "company");
    const member = encodeBrainPin({ kind: "person", userId });
    const pins = [
      personal,
      teams,
      everyone,
      member,
      brainVersionRead(own, "teams"),
      brainVersionRead(team, "company"),
    ];
    const cache = {};
    const before = await readableSources(env, scope, pins, cache);
    expect({
      before: before.readable,
      everyone: await brainReadsAreCompanyWide(env, userId, [everyone]),
      teams: await brainReadsAreCompanyWide(env, userId, [teams]),
    }).toStrictEqual({
      before: new Set([personal, teams, everyone, member]),
      everyone: true,
      teams: false,
    });
    const shared = { ...scope, shared: true };
    await expect(
      audienceCut(env, shared, [personal, teams, member])
    ).resolves.toBeUndefined();
    await expect(
      readableSources(env, shared, [everyone])
    ).resolves.toStrictEqual({
      audience: "unkept",
      readable: new Set(),
    });
    await leaveTeam(teamId, userId);
    const after = await readableSources(env, scope, pins, cache);
    expect(after.readable).toStrictEqual(new Set([personal, everyone, member]));
  });

  it("rechecks standing on the original card even after retirement", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const scope = scopeFor(userId);
    const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
    const reader = { person: userId, groups: ["company"] };
    const {
      memories: [memory = "", other = ""],
    } = await store.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: "company" },
      entities: [{ key: "company", kind: "customer", names: ["Bilby"] }],
      memories: [
        {
          about: "company",
          type: "fact",
          statement: "Bilby opened a new office",
          speaker: { kind: "internal", person: userId },
          basis: { kind: "writer", writer: userId },
        },
        {
          about: "company",
          type: "fact",
          statement: "Bilby is a customer",
          speaker: { kind: "internal", person: userId },
          basis: { kind: "writer", writer: userId },
        },
      ],
    });
    const [hit] = await store.readableMemories({ reader, memories: [memory] });
    if (!hit) {
      throw new Error("Missing shared memory");
    }
    const { about, object, writer, learnedAt, speaker } = hit;
    const ref = {
      store: "shared" as const,
      memory,
      basis: { about, object, writer, learnedAt, speaker, source: null },
    };
    const pins: Pin[] = [
      { kind: "memory", reach: "person", role: "cited", ref },
      { kind: "memory", reach: "person", role: "resting", ref },
      { kind: "memory", reach: "person", role: "standing", ref },
      { kind: "memory", reach: "company", role: "cited", ref },
    ];
    const sources = pins.map(encodeBrainPin);
    expect(sources.map(parseBrainPin)).toStrictEqual(pins);
    const misplaced = encodeBrainPin({
      kind: "memory",
      reach: "person",
      role: "standing",
      ref: { ...ref, basis: { ...ref.basis, about: crypto.randomUUID() } },
    });
    const cache = {};
    const before = await readableSources(
      env,
      scope,
      [...sources, misplaced],
      cache
    );
    expect(before.readable).toStrictEqual(new Set(sources));
    const shared = await readableSources(
      env,
      { ...scope, shared: true },
      sources
    );
    expect(shared.readable).toStrictEqual(new Set(sources.slice(0, 3)));
    await store.retireMemory({
      reader,
      memory,
      change: crypto.randomUUID(),
      writer: userId,
    });
    const after = await readableSources(
      env,
      scope,
      [...sources, misplaced],
      cache
    );
    expect(after.readable).toStrictEqual(new Set([sources[2]]));
    await store.retireMemory({
      reader,
      memory: other,
      change: crypto.randomUUID(),
      writer: userId,
    });
    const gone = await readableSources(env, scope, sources, cache);
    expect(gone.readable).toStrictEqual(new Set());
  });

  it("pins selected skills at their audience and leaves shipped skills unpinned", () => {
    const skill = { name: "daily-summary", version: 2 };
    expect(skillReads({ ...skill, scope: "grasp" })).toStrictEqual([]);
    const pins = [
      ...skillReads({ ...skill, scope: "company" }),
      ...skillReads({ ...skill, scope: "team", team: "sales" }),
      ...skillReads({ ...skill, scope: "person" }),
    ];
    expect(pins.map(parseBrainPin)).toStrictEqual(
      ["company", "teams", "person"].map((reach, i) => ({
        kind: "version",
        role: "cited",
        reach,
        ref: {
          source: {
            producer: "skill",
            id: [
              "company:daily-summary",
              "team:sales:daily-summary",
              "person:daily-summary",
            ][i],
          },
          version: 2,
        },
      }))
    );
  });

  it("withholds obsolete, damaged and noncanonical pins without losing unrelated reads", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const source = { producer: "upload" as const, id: crypto.randomUUID() };
    await addSource(env, {
      source,
      change: crypto.randomUUID(),
      readers: { kind: "everyone" },
      text: "Team handbook",
    });
    const valid = brainVersionRead({ source, version: 1 }, "company");
    const member = encodeBrainPin({ kind: "person", userId });
    expect([valid, member].map(parseBrainPin)).toStrictEqual([
      {
        kind: "version",
        reach: "company",
        role: "cited",
        ref: { source, version: 1 },
      },
      { kind: "person", userId },
    ]);
    const bad = [
      "brain-pin:{",
      "brain-pin:null",
      "brain-unknown:1",
      `brain-person:${userId}`,
      `brain-version:${JSON.stringify(["upload", source.id, 1])}`,
      `${valid} `,
      valid.replace("cited", "standing"),
      valid.replace("company", "all"),
      valid.replace("{", '{"extra":true,'),
    ];
    expect(bad.filter((id) => parseBrainPin(id) !== undefined)).toStrictEqual(
      []
    );
    const checked = await readableSources(env, scopeFor(userId), [
      ...bad,
      webRead,
      valid,
    ]);
    expect(checked.readable).toStrictEqual(new Set([valid, webRead]));
    // Unknown or malformed pins fail closed in brainReadsAreCompanyWide too.
    await expect(
      Promise.all(
        bad.map(
          async (pin) => await brainReadsAreCompanyWide(env, userId, [pin])
        )
      )
    ).resolves.toStrictEqual(bad.map(() => false));
    await expect(
      brainReadsAreCompanyWide(env, userId, [valid, webRead])
    ).resolves.toBeTruthy();
  });

  it("takes a teammate's draft for outside text its reviewers alone read, and one of a teammate it can't ask about for neither read nor erased", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const pin = encodeBrainPin({
      kind: "draft",
      teammateId: teammateIdSchema.parse(`tm_${crypto.randomUUID()}`),
      draftId: `tmdraft_${crypto.randomUUID()}`,
      people: [userId],
      address: null,
    });
    const away = {
      ...env,
      DB: new Proxy(env.DB, {
        get: () => {
          throw new Error("D1 is away");
        },
      }),
    };
    const checked = await readableSources(env, scopeFor(userId), [pin]);

    expect({
      outside: outsideReadOf(pin),
      untrusted: untrustedBrainTextForWeb(pin),
      companyWide: await brainReadsAreCompanyWide(env, userId, [pin]),
      readable: checked.readable,
      erased: await erasedSources(env, userId, [pin]),
    }).toStrictEqual({
      outside: { kind: "teammate" },
      untrusted: true,
      companyWide: false,
      readable: new Set(),
      erased: new Set(),
    });
    // An outage answers nothing: the turn is refused, never taken as cleared.
    await expect(
      readableSources(away, scopeFor(userId), [pin])
    ).rejects.toThrow("D1 is away");
    await expect(erasedSources(away, userId, [pin])).rejects.toThrow(
      "D1 is away"
    );
  });

  it("treats team Brain reads and Apps with team Brain grants as non-company-wide", async () => {
    const admin = await signedInApi(idp, "admin");
    const teamId = await newTeam(admin.userId);
    const companyApp = await admin.api.apps.create({
      name: `CompanyApp ${unique()}`,
    });
    const teamApp = await admin.api.apps.create({
      name: `TeamApp ${unique()}`,
    });
    const asked = await admin.api.permissions.request({
      subject: { type: "app", appId: teamApp.id },
      object: { type: "platform", teams: [teamId] },
      actions: ["brain"],
      binding: `BRAIN_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
    });
    await admin.api.permissions.grant(asked.id, { version: null });

    const teamSource = {
      producer: "upload" as const,
      id: crypto.randomUUID(),
    };
    await addSource(env, {
      source: teamSource,
      change: crypto.randomUUID(),
      text: "Finance team forecast",
      readers: { kind: "team", teamId },
    });
    const teamPin = brainVersionRead(
      { source: teamSource, version: 1 },
      "teams"
    );

    const missingAppId = crypto.randomUUID();
    expect({
      companyApp: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("query", companyApp.id),
      ]),
      teamApp: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("query", teamApp.id),
      ]),
      teamAppBuild: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("build", teamApp.id),
      ]),
      teamDoc: await brainReadsAreCompanyWide(env, admin.userId, [teamPin]),
      missingApp: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("query", missingAppId),
      ]),
      missingAppBuild: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("build", missingAppId),
      ]),
      malformedAppBuild: await brainReadsAreCompanyWide(env, admin.userId, [
        appRead("build", ""),
      ]),
    }).toStrictEqual({
      companyApp: true,
      teamApp: false,
      teamAppBuild: true,
      teamDoc: false,
      missingApp: false,
      missingAppBuild: true,
      malformedAppBuild: false,
    });
  });
});
