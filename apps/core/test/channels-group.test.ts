import { chatIdSchema } from "@grasp-os/shared/ids";
import type { InstructionFileRef } from "@grasp-os/shared/instruction-files";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import { askIn, codeStep, model, returnedText, says } from "./agent-chat.ts";
import { botConnectorMembersUrl } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi, unique } from "./sign-in.ts";
import {
  kept,
  member,
  memberAnsweredBy,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  post,
  providers,
  reached,
  teamsPerson,
  watched,
} from "./teams-door.ts";

// Stephen asked in a Teams group chat or channel (src/channels/door.ts):
// only a message that @mentions him is taken, and its answer reads only
// what everyone in the conversation may read, as Teams' roster names them
// (turn-recall.ts). The turn runs in the asker's own Workspace
// object, with the model provider faked behind connect, and the roster and the
// answer go through connect to the fake Bot Connector.

const idp = mockIdp();

watched();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 90_000 };

/** A request that offers any of the agent's tools besides code (agent-tools.ts). */
const dedicated =
  /"name":"(?<tool>createApp|readFile|writeFile|editFile|searchFiles|searchBrain|requestConnection|editWorkflow)"/u;

/** Saves `text` as the next version of `file`, as `by` does from a page. */
const save = async (
  by: Awaited<ReturnType<typeof signedInApi>>,
  file: InstructionFileRef,
  text: string
) => await saveInstructions(by.api, file, text);

/** A result as a request carries it: JSON text in a JSON string. */
const sent = (value: string): string =>
  JSON.stringify(returnedText(value)).slice(1, -1);

describe("in a group chat", setUpTime, () => {
  it("answers in a chat of its own for the group, read from its roster, which is nobody's private conversation", async () => {
    const ann = await member(idp, says("In private."), says("In the group."));
    const bo = await memberAnsweredBy(idp, ann.provider);
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }, { person: bo.teams }]);

    await post(messageFrom(ann.teams, { text: "What's the bonus pool?" }));
    await post(mentionIn(ann.teams, group, "What's the bonus pool?"));

    const { activities, asked } = await reached(group);
    expect({
      answered: JSON.stringify(activities).includes("In the group."),
      rosterRead: asked.includes(`${group} *`),
      // The group isn't anyone's private conversation.
      kept: await kept(group),
    }).toStrictEqual({
      answered: true,
      rosterRead: true,
      kept: [],
    });
    // Her own conversation, and her one conversation for the group, apart.
    const { results } = await env.DB.prepare(
      "SELECT direct FROM channel_threads WHERE user_id = ? ORDER BY direct"
    )
      .bind(ann.userId)
      .all<{ direct: number }>();
    expect(results.map(({ direct }) => direct)).toStrictEqual([0, 1]);
  });

  it("gives the agent no way to act or hold a write, only to read", async () => {
    const actsWith = codeStep(
      `export default async (self, env) => ["connectionsList", "appsList", "buildFiles", "connectorBuildList", "workflowsIndependent", "brainRecall", "knowledgeSearch"].filter((name) => { try { return env[name] !== undefined; } catch { return false; } }).join(",");`
    );
    const ann = await member(
      idp,
      actsWith,
      says("Private."),
      actsWith,
      says("Group.")
    );
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }]);

    await post(messageFrom(ann.teams, { text: "What can you do?" }));
    await post(mentionIn(ann.teams, group, "What can you do?"));

    const told = (index: number) =>
      JSON.stringify(ann.provider.requests[index]?.body ?? null);
    // Neither has Knowledge, which no chat reads since the Brain replaced
    // it: in private the agent's APIs, the Brain's with no grant, but
    // building's (Apps, workflows and connectors), as she doesn't build; in the group none of them.
    expect(told(1)).toContain(
      sent("connectionsList,appsList,workflowsIndependent,brainRecall")
    );
    expect(told(3)).toContain(sent(""));
    // Nor any of the tools that write, ask for a connection or read the
    // brain: each calls an API the group's chat doesn't have.
    expect([dedicated.test(told(0)), dedicated.test(told(2))]).toStrictEqual([
      true,
      false,
    ]);
  });

  it("starts from the company's instruction files in a group, never a person's, the asker's own included, nor the first agent's, and adds her own in her direct message", async () => {
    const admin = await signedInApi(idp, "admin");
    const ann = await member(idp, says("In private."), says("In the group."));
    const u = unique();
    await save(
      admin,
      { scope: "company", name: "instructions" },
      `Company ${u}`
    );
    // Written for the first agent on the agents pages: no chat reads it.
    await save(admin, { scope: "agent", agentId: chatAgentId }, `Agent ${u}`);
    await save(ann, { scope: "person", personId: ann.userId }, `Ann's ${u}`);
    const group = newGroup();
    await onGroupRoster(group, [{ person: ann.teams }]);

    await post(messageFrom(ann.teams, { text: "Hi." }));
    await post(mentionIn(ann.teams, group, "Hi."));

    const told = (index: number) => {
      const body = JSON.stringify(ann.provider.requests[index]?.body ?? null);
      return [`Company ${u}`, `Agent ${u}`, `Ann's ${u}`].filter((marker) =>
        body.includes(marker)
      );
    };
    expect({ direct: told(0), group: told(1) }).toStrictEqual({
      // Her direct message is her own chat, as in Grasp (GRA-1821,
      // workspace.ts `answersAlone`); a group chat is read by all in it,
      // though its roster holds her alone.
      direct: [`Company ${u}`, `Ann's ${u}`],
      group: [`Company ${u}`],
    });
  });

  it("gives an App's file to its builder in their own chat, in Grasp and in their direct message", async () => {
    const replies: ProviderReply[] = [];
    const provider = await answeringProvider(() => replies.shift());
    const ada = await memberAnsweredBy(idp, provider, "builder");
    const u = unique();
    const { id: appId } = await ada.api.apps.create({ name: `Desk ${u}` });
    await save(ada, { scope: "app", appId }, `App ${u}`);
    replies.push(
      // Her direct message works on the App, as a build from there does.
      codeStep(
        `export default async (self, env) => { await env.buildWrite({ app: ${JSON.stringify(appId)}, changes: { "notes.md": "Desk" }, revision: (await env.buildFiles({ app: ${JSON.stringify(appId)} })).revision }); return "saved"; };`
      ),
      says("Hi."),
      says("Still here."),
      says("In Grasp.")
    );
    await post(messageFrom(ada.teams, { text: "Note the desk." }));
    await post(messageFrom(ada.teams, { text: "And now?" }));
    const own = workspace(env, personalWorkspaceId(ada.userId));
    const web = await own.createChat("In Grasp", ada.userId);
    // Kept as having worked on the App last, as Build it does.
    await chatSession(env, {
      workspaceId: personalWorkspaceId(ada.userId),
      chatId: chatIdSchema.parse(web.id),
    }).keepMade(ada.userId, { kind: "app", id: appId }, "call-plan");
    await askIn(own, web.id, { text: "And here?", model });

    const told = (index: number) =>
      JSON.stringify(provider.requests[index]?.body ?? null).includes(
        `App ${u}`
      );
    // Her direct message is her own chat, as in Grasp (GRA-1821).
    expect({ direct: told(2), web: told(3) }).toStrictEqual({
      direct: true,
      web: true,
    });
  });

  it("takes nothing not said to Stephen: no line, no roster read, no turn", async () => {
    const ann = await member(idp);
    const group = newGroup();

    await post(
      messageFrom(ann.teams, {
        text: "Lunch anyone?",
        conversation: {
          id: group,
          conversationType: "groupChat",
          tenantId: acmeTenant,
        },
      })
    );

    await expect(reached(group)).resolves.toStrictEqual({
      activities: [],
      sent: [],
      lines: [],
      asked: [],
      refused: [],
      held: [],
    });
    expect(ann.provider.requests).toHaveLength(0);
  });

  it("answers someone from another company with their line, and reads nothing", async () => {
    const stranger = teamsPerson();
    const group = newGroup();
    await providers().fetch(botConnectorMembersUrl, {
      method: "POST",
      body: JSON.stringify({
        members: {
          [`${group} ${stranger.userId}`]: {
            id: stranger.userId,
            aadObjectId: stranger.aadObjectId,
            tenantId: crypto.randomUUID(),
          },
        },
      }),
    });

    await post(mentionIn(stranger, group, "Hello"));

    await expect(reached(group)).resolves.toMatchObject({
      lines: [
        "I only work for the people of the company that set me up, so I can't help you here.",
      ],
    });
  });
});
