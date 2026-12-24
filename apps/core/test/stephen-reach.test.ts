import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { admitEffect, chatAgentId } from "../src/agent-scope.ts";
import { channelWorkspaceId } from "../src/personal-workspace.ts";
import { stephenFor } from "../src/stephen-reach.ts";
import { mockIdp } from "./idp.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// Settings › Chat apps as core keeps it: who reaches the company's assistant
// in its chat apps, and whether he acts there, as the chat door asks on
// every message (`stephenFor`). These start from the ways it can fail: a
// place reaching people Stephen doesn't; someone outside the audience
// reaching him; a change that only holds later; a change left unaudited,
// or made by someone who isn't the company's own admin.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** A team of the company's, with `userIds` in it. */
const teamOf = async (...userIds: string[]): Promise<string> => {
  const team = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    ).bind(team, Date.now()),
    ...userIds.map((userId) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, userId, Date.now())
    ),
  ]);
  return team;
};

/** What Stephen does in Teams for each of `people`, now. */
const inTeams = async (...people: { userId: string }[]) =>
  await Promise.all(
    people.map(async ({ userId }) => await stephenFor(env, userId, "teams"))
  );

const reachesActs = { reaches: true, acts: true };
const reachesOnly = { reaches: true, acts: false };
const nothing = { reaches: false, acts: false };

describe("Settings › Chat apps", setUpTime, () => {
  beforeEach(async () => {
    // Every test starts from the defaults.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM stephen_reach"),
      env.DB.prepare("DELETE FROM stephen_places"),
    ]);
  });

  it("reaches everyone and acts for them in Teams until an admin changes it", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "user");
    const team = await teamOf(person.userId);
    await expect(inTeams(person)).resolves.toStrictEqual([reachesActs]);
    const settings = await admin.api.connections.stephenReach();
    // The teams an audience may name, by name.
    expect(settings.teams).toContainEqual({ teamId: team, name: "Sales" });
    expect({
      on: settings.on,
      audience: settings.audience,
      places: settings.places,
    }).toStrictEqual({
      on: true,
      audience: { who: "everyone" },
      places: [
        {
          place: "teams",
          audience: { who: "asStephen" },
          acts: true,
          changedBy: null,
          changedAt: null,
        },
      ],
    });
  });

  it("lets no change begin in a chat app's conversation that doesn't say which app it is", async () => {
    const { userId } = await signedInApi(idp, "user");
    const change = async (via?: string) =>
      await outcome(
        admitEffect(env, {
          workspaceId: channelWorkspaceId(userId),
          chatId: chatIdSchema.parse(crypto.randomUUID()),
          agentId: chatAgentId,
          personId: userId,
          runId: crypto.randomUUID(),
          ...(via === undefined ? {} : { via }),
        })
      );

    expect({
      unsaid: await change(),
      web: await change("web"),
    }).toStrictEqual({
      unsaid: "agent.answers_only",
      web: "agent.answers_only",
    });
  });

  it("follows each change from the next message, and lets a place only narrow who reaches him", async () => {
    const admin = await signedInApi(idp, "admin");
    const [sales, salesAndSupport, outside] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const salesTeam = await teamOf(sales.userId, salesAndSupport.userId);
    const supportTeam = await teamOf(salesAndSupport.userId);

    await admin.api.connections.setStephenReach(true, {
      who: "teams",
      teams: [salesTeam],
    });
    const forSales = await inTeams(sales, salesAndSupport, outside);

    // Teams lets "everyone" in: everyone Stephen reaches, nobody more.
    await admin.api.connections.setStephenPlace(
      "teams",
      { who: "everyone" },
      true
    );
    const placeEveryone = await inTeams(sales, salesAndSupport, outside);

    // Support only, in Teams: the person in both teams, and nobody else.
    // Support's people outside Sales stay out: Stephen doesn't reach them.
    await admin.api.connections.setStephenPlace(
      "teams",
      { who: "teams", teams: [supportTeam] },
      true
    );
    const placeSupport = await inTeams(sales, salesAndSupport, outside);

    // He only answers there.
    await admin.api.connections.setStephenPlace(
      "teams",
      { who: "asStephen" },
      false
    );
    const answersOnly = await inTeams(sales, salesAndSupport, outside);

    // Off: nobody, in any place.
    await admin.api.connections.setStephenReach(false, { who: "everyone" });
    const switchedOff = await inTeams(sales, salesAndSupport, outside);

    expect({
      forSales,
      placeEveryone,
      placeSupport,
      answersOnly,
      switchedOff,
      slack: await stephenFor(env, sales.userId, "slack"),
    }).toStrictEqual({
      forSales: [reachesActs, reachesActs, nothing],
      placeEveryone: [reachesActs, reachesActs, nothing],
      placeSupport: [nothing, reachesActs, nothing],
      answersOnly: [reachesOnly, reachesOnly, nothing],
      switchedOff: [nothing, nothing, nothing],
      slack: nothing,
    });
  });

  it("is changed by the company's admins only, and only to places and teams there are", async () => {
    const member = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const everyone = { who: "everyone" } as const;

    expect({
      memberReads: await outcome(member.api.connections.stephenReach()),
      member: await outcome(
        member.api.connections.setStephenReach(false, everyone)
      ),
      memberPlace: await outcome(
        member.api.connections.setStephenPlace("teams", everyone, true)
      ),
      unknownTeam: await outcome(
        admin.api.connections.setStephenReach(true, {
          who: "teams",
          teams: [crypto.randomUUID()],
        })
      ),
      nothingGiven: await outcome(
        admin.api.connections.setStephenReach(undefined, undefined)
      ),
      notAPlace: await outcome(
        admin.api.connections.setStephenPlace("web", everyone, true)
      ),
      // A kind of action is on for the whole company or off: Grasp asks a
      // suite for its access for every connection, so some teams would
      // restrict nobody (GRA-2383).
      classForSomeTeams: await outcome(
        admin.api.connections.setToolClass("reach-others", {
          who: "teams",
          teams: [await teamOf()],
        })
      ),
      asClassForStephen: await outcome(
        admin.api.connections.setStephenReach(
          true,
          // @ts-expect-error -- `asClass` narrows an app's class, not Stephen
          { who: "asClass" }
        )
      ),
    }).toStrictEqual({
      memberReads: "role.forbidden",
      member: "role.forbidden",
      memberPlace: "role.forbidden",
      unknownTeam: "connection.invalid",
      nothingGiven: "connection.invalid",
      notAPlace: "connection.invalid",
      classForSomeTeams: "connection.invalid",
      asClassForStephen: "connection.invalid",
    });
    const settings = await admin.api.connections.stephenReach();
    expect({
      changedBy: settings.changedBy,
      places: settings.places.map(({ changedBy }) => changedBy),
    }).toStrictEqual({
      changedBy: null,
      places: [null],
    });
  });

  it("sets only what a change gives, so one admin never puts back what another changed", async () => {
    const admin = await signedInApi(idp, "admin");
    const team = await teamOf();
    const { connections } = admin.api;

    const events = await auditedDuring(async () => {
      await connections.setStephenReach(false, undefined);
      await connections.setStephenReach(undefined, {
        who: "teams",
        teams: [team],
      });
      await connections.setStephenPlace("teams", undefined, false);
      await connections.setStephenPlace("teams", { who: "nobody" }, undefined);
    });

    const { on, audience, places } = await connections.stephenReach();
    expect({
      on,
      audience,
      places: places.map(({ audience: { who }, acts }) => ({ who, acts })),
      audited: events
        .filter(({ action }) => action.startsWith("stephen."))
        .map(({ detail }) => detail),
    }).toStrictEqual({
      on: false,
      audience: { who: "teams", teams: [team] },
      places: [{ who: "nobody", acts: false }],
      audited: [
        { on: "false" },
        { who: "teams", team1: team },
        { place: "teams", acts: "false" },
        { place: "teams", who: "nobody" },
      ],
    });
  });

  it("adds a place as it comes, and leaves one that is there as another admin set it", async () => {
    const admin = await signedInApi(idp, "admin");
    const { connections } = admin.api;
    const slack = async () => {
      const { places } = await connections.stephenReach();
      const found = places.find(({ place }) => place === "slack");
      return { audience: found?.audience, acts: found?.acts };
    };

    let added: Awaited<ReturnType<typeof slack>> | undefined;
    const events = await auditedDuring(async () => {
      await connections.setStephenPlace("slack", undefined, undefined);
      added = await slack();
      await connections.setStephenPlace("slack", { who: "nobody" }, false);
      // From a page read before both.
      await connections.setStephenPlace("slack", undefined, undefined);
    });

    expect({
      added,
      after: await slack(),
      audited: events
        .filter(({ action }) => action.startsWith("stephen."))
        .map(({ detail }) => detail),
    }).toStrictEqual({
      added: { audience: { who: "asStephen" }, acts: true },
      after: { audience: { who: "nobody" }, acts: false },
      audited: [
        { place: "slack" },
        { place: "slack", who: "nobody", acts: "false" },
      ],
    });
  });

  it("records each change in the audit log, with its teams, and nothing for a change to nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const first = await teamOf();
    const second = await teamOf();
    const [low, high] = [first, second].toSorted();

    const events = await auditedDuring(async () => {
      await admin.api.connections.setStephenReach(true, {
        who: "teams",
        teams: [second, first],
      });
      // The same again changes nothing.
      await admin.api.connections.setStephenReach(true, {
        who: "teams",
        teams: [first, second],
      });
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "asStephen" },
        false
      );
    });

    const actor = { type: "person", userId: admin.userId };
    expect(
      events
        .filter(({ action }) => action.startsWith("stephen."))
        .map(({ action, actor: by, target, detail }) => ({
          action,
          actor: by,
          target,
          detail,
        }))
    ).toStrictEqual([
      {
        action: "stephen.reach.changed",
        actor,
        target: { type: "stephen", id: "stephen" },
        detail: { on: "true", who: "teams", team1: low, team2: high },
      },
      {
        action: "stephen.place.changed",
        actor,
        target: { type: "stephen_place", id: "teams" },
        detail: { place: "teams", who: "asStephen", acts: "false" },
      },
    ]);
  });
});
