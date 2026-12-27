import { defineTool } from "@earendil-works/pi-durable";
import { obj, str, unsafe } from "@earendil-works/pi-schema";
import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatSecretInputSchema,
  chatSecretRequestSchema,
} from "@grasp-os/shared/chat-asks";
import type { ChatSecretInput } from "@grasp-os/shared/chat-asks";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import { z } from "zod";

import { catalogEntries } from "../../connections/offered.ts";
import { memberOf } from "../../connections/person.ts";
import {
  classesOnIn,
  readToolClasses,
  withdrawReadsChangedSince,
} from "../../connections/tool-classes.ts";
import { resultLimits } from "./code-mode.ts";
import type { AgentScope } from "./scope.ts";

// Never let model text choose a server, change the scope or designate a
// credential as public. Only a catalog login's account is shown in clear.
const destination = async (env: Env, userId: string, target: string) => {
  const member = await memberOf(env, userId);
  const catalog = await catalogEntries(env);
  const entry = catalog.find((each) => each.id === target);
  if (
    !member ||
    !entry ||
    entry.auth !== "key" ||
    (entry.hosts?.length ?? 0) > 0 ||
    entry.companyNetwork !== undefined ||
    // Key connections are personal. Only a catalog login with a visible
    // account field can consent to the shared scope printed on the card.
    (entry.sharedOnly === true) !== (entry.login !== undefined) ||
    (entry.login !== undefined &&
      !entry.login.fields.includes(entry.login.account)) ||
    !canConnect({ ...entry, offered: !entry.hidden }, member.identity)
  ) {
    throw connectionErrors.create("connection.invalid");
  }
  return { person: member.person, entry };
};

const { $schema: _dialect, ...schema } = z.toJSONSchema(chatSecretInputSchema);
export const requestSecret = (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  canRequest: (callId: string) => boolean
) =>
  defineTool({
    name: "requestSecret",
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Only when the person asks to connect an app, ask for credentials privately. Use its exact catalog ID as target. For an API key use one secret field named key. For a catalog login use its exact fields, all secret except the account. Never request credentials in chat text or askQuestions. Call alone and wait. On saved, call connectWithKey with the returned secretRef, this request's callId and target. On declined, stop.",
    parameters: unsafe<ChatSecretInput>(schema),
    execute: async (input, { callId }) => {
      if (
        !chatSecretRequestSchema.shape.callId.safeParse(callId).success ||
        !canRequest(callId)
      ) {
        throw agentErrors.create("agent.secret_not_found");
      }
      const { target, fields } = chatSecretInputSchema.parse(input);
      const { entry } = await destination(env, scope.personId, target);
      const names = entry.login?.fields ?? ["key"];
      if (
        fields.length !== names.length ||
        !names.every((name) =>
          fields.some(
            (f) =>
              f.name === name && f.secret === (name !== entry.login?.account)
          )
        )
      ) {
        throw connectionErrors.create("connection.invalid");
      }
      return {
        output: [
          { type: "text" as const, text: "Waiting for the person's decision." },
        ],
        control: { terminate: true },
      };
    },
  });

export const connectChatSecret = (env: Env, scope: Omit<AgentScope, "runId">) =>
  defineTool({
    name: "connectWithKey",
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Use a saved requestSecret reference once for its original target. Never supply credential values.",
    parameters: obj({ secretRef: str(), callId: str(), target: str() }),
    execute: async ({ secretRef, callId, target }) => {
      const { person, entry } = await destination(env, scope.personId, target);
      const before = await readToolClasses(env);
      const classes = classesOnIn(before);
      const connected = await env.CONNECT.connectWithKey({
        person,
        provider: entry.id,
        scope: entry.sharedOnly ? "shared" : "personal",
        classes,
        credential: { secretRef, chatId: scope.chatId, callId },
      });
      await withdrawReadsChangedSince(env, connected, before, classes);
      return { output: [{ type: "text" as const, text: "Connected." }] };
    },
  });
