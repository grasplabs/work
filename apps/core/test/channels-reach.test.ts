import { flowPresets, flowScreens } from "@grasp-os/shared/onboarding-flow";
import type { OnboardingFlow } from "@grasp-os/shared/onboarding-flow";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { say } from "../src/channels/words.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { adminCommands } from "./admin-command.ts";
import { says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";
import {
  kept,
  member,
  memberAnsweredBy,
  messageFrom,
  post,
  reached,
  watched,
} from "./teams-door.ts";

// Settings › Stephen at the door (src/channels/door.ts): a member he
// doesn't reach, in Teams or at all, is told so in one line, and nothing
// they wrote is read or answered; once he reaches them, they are. So is a
// member the company's gate keeps out while it is onboarding
// (onboarding/gate.ts `memberMayBeIn`), until it opens.

const idp = mockIdp();

watched();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const notTurnedOn =
  "Your company hasn't turned me on for you yet. If you'd like to use me, ask your admin.";

describe("a member Stephen doesn't reach", setUpTime, () => {
  it("is told so, and nothing is read, until he reaches them again", async () => {
    const admin = await signedInApi(idp, "admin");
    const { userId, teams, provider } = await member(idp, says("Hello."));
    try {
      await admin.api.connections.setStephenReach(false, { who: "everyone" });
      await post(messageFrom(teams, { text: "Anyone there?" }));

      await expect(kept(teams.conversation)).resolves.toStrictEqual([]);
      const { lines } = await reached(teams.conversation);
      expect({ lines, asked: provider.requests.length }).toStrictEqual({
        lines: [notTurnedOn],
        asked: 0,
      });
    } finally {
      await admin.api.connections.setStephenReach(true, { who: "everyone" });
    }

    await post(messageFrom(teams, { text: "Anyone there now?" }));

    await expect(kept(teams.conversation)).resolves.toStrictEqual([
      { platform: "teams", userId },
    ]);
    expect(provider.requests).toHaveLength(1);
  });

  it("is told so when Teams is narrowed to people they aren't among", async () => {
    const admin = await signedInApi(idp, "admin");
    const { teams, provider } = await member(idp);
    // A team of nobody: the member isn't in it.
    const team = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    )
      .bind(team, Date.now())
      .run();
    try {
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "teams", teams: [team] },
        true
      );
      await post(messageFrom(teams));

      const { lines } = await reached(teams.conversation);
      expect({ lines, asked: provider.requests.length }).toStrictEqual({
        lines: [notTurnedOn],
        asked: 0,
      });
    } finally {
      await admin.api.connections.setStephenPlace(
        "teams",
        { who: "asStephen" },
        true
      );
    }
  });
});

/** The flow of an onboarding with no interviews, opening only on Grasp's go. */
const onGo: OnboardingFlow = { ...flowPresets.setup, opens: "go" };

describe("a member the company's gate keeps out", setUpTime, () => {
  it("is told Grasp isn't open yet, and nothing is read: anyone but an admin while it is closed, its admins too once the company waits for Grasp's go, and everyone once it opens", async () => {
    const commands = adminCommands();
    const someone = await member(idp, says("Hello."), says("Hello again."));
    const admin = await memberAnsweredBy(idp, someone.provider, "admin");
    try {
      await commands.close();
      await commands.setFlow(onGo);
      await post(messageFrom(someone.teams, { text: "Anyone there?" }));
      const closed = await reached(someone.teams.conversation);
      await onboardingStore(env).finishSteps(flowScreens(onGo), {
        type: "person",
        userId: admin.userId,
      });
      await post(messageFrom(admin.teams, { text: "Are we open?" }));
      const waiting = await reached(admin.teams.conversation);
      const asked = someone.provider.requests.length;

      await commands.open();
      await post(messageFrom(someone.teams, { text: "Anyone there now?" }));
      await post(messageFrom(admin.teams, { text: "Open now?" }));

      expect({
        closed: closed.lines,
        waiting: waiting.lines,
        asked,
        answered: someone.provider.requests.length,
      }).toStrictEqual({
        closed: [say("notOpenYet", "en")],
        waiting: [say("notOpenYet", "en")],
        asked: 0,
        answered: 2,
      });
    } finally {
      await commands.setFlow(null);
      await runInDurableObject(onboardingStore(env), (_instance, state) => {
        state.storage.sql.exec("UPDATE onboarding SET place = NULL");
      });
      await commands.open();
    }
  });
});
