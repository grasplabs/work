import {
  appIdSchema,
  chatIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type {
  PermissionRequest,
  PermissionSubjectInput,
  WorkContext,
} from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import { describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { requestGranted } from "./apps.ts";
import {
  actingFor,
  connectionIn,
  envOf,
  newChat,
  reached,
} from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";

// Where an App or agent works (chat/assistant/work-contexts.ts): each context is its own
// work's alone. These tests start from the ways that can fail: an agent
// calls out from another agent's chat, from an App, or from a chat that
// doesn't exist; an App calls out from another App, or from one the
// registry doesn't hold.

const idp = mockIdp();

/**
 * Each test signs people in and has permissions granted before it acts,
 * which on a loaded CI runner can take as long as Vitest's default 5
 * seconds per test.
 */
const setUpTime = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const personOf = async (role: Role): Promise<Person> =>
  await signedInApi(idp, role);

const newAgent = () => ({
  type: "agent" as const,
  agentId: `agent-${unique()}`,
});

const outlook = (subject: PermissionSubjectInput): PermissionRequest => ({
  subject,
  object: { type: "connection", connectionId: "connection-outlook" },
  actions: ["mail.list"],
  binding: "OUTLOOK",
});

/** A fetch from Outlook, by `who` working in `context`. */
const callOutlook = async (
  who: ReturnType<typeof actingFor>,
  context: WorkContext
) => {
  const stub = connectionIn(await envOf(who, context), "OUTLOOK");
  if (!stub) {
    throw new Error("No OUTLOOK binding");
  }
  return await outcome(stub.call("mail.list", {}));
};

/** A new App of `creator`'s, by its ID. */
const newApp = async (creator: Person) => {
  const { id } = await creator.api.apps.create({ name: `App ${unique()}` });
  return appIdSchema.parse(id);
};

describe("a work context", setUpTime, () => {
  it("lets the platform's assistant call out only from a chat that exists, and no other agent", async () => {
    const admin = await personOf("admin");
    const agent = { type: "agent" as const, agentId: chatAgentId };
    const other = newAgent();
    await Promise.all(
      [agent, other].map(
        async (subject) => await requestGranted(idp, admin, outlook(subject))
      )
    );
    const chat = await newChat();
    const app = await newApp(admin);

    expect({
      own: await callOutlook(actingFor(agent, admin.userId), chat),
      otherAgent: await callOutlook(actingFor(other, admin.userId), chat),
      inApp: await callOutlook(actingFor(agent, admin.userId), {
        type: "app",
        appId: app,
      }),
      missingChat: await callOutlook(actingFor(agent, admin.userId), {
        type: "chat",
        workspaceId: workspaceIdSchema.parse(crypto.randomUUID()),
        chatId: chatIdSchema.parse(crypto.randomUUID()),
      }),
    }).toStrictEqual({
      own: reached,
      otherAgent: "permission.context_invalid",
      inApp: "permission.context_invalid",
      missingChat: "permission.context_invalid",
    });
  });

  it("lets an App call out only from itself, and only while the registry holds it", async () => {
    const admin = await personOf("admin");
    const [own, other] = await Promise.all([newApp(admin), newApp(admin)]);
    const app = { type: "app" as const, appId: own };
    await requestGranted(idp, admin, outlook(app));
    const ghost = `app-${unique()}`;
    await storedGrant(
      { type: "app", id: ghost },
      { type: "connection", id: "connection-outlook" },
      ["mail.list"],
      "OUTLOOK"
    );

    expect({
      own: await callOutlook(actingFor(app, admin.userId), app),
      otherApp: await callOutlook(actingFor(app, admin.userId), {
        type: "app",
        appId: other,
      }),
      unknownApp: await callOutlook(
        actingFor({ type: "app", appId: ghost }, admin.userId),
        { type: "app", appId: appIdSchema.parse(ghost) }
      ),
    }).toStrictEqual({
      own: reached,
      otherApp: "permission.context_invalid",
      unknownApp: "permission.context_invalid",
    });
  });
});
