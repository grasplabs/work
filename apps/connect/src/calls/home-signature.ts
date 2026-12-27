import { googleErrors } from "@grasp-os/connector-google-workspace/errors";
import {
  primarySignature,
  sendAsPath,
  signatureFields,
} from "@grasp-os/connector-google-workspace/signature";
import { z } from "zod";

import { accessTokenFor } from "../credentials/tokens.ts";
import { readFromProvider, requestBudget } from "../events/event-kinds.ts";
import { readerPauses } from "../network/pause.ts";

const host = "gmail.googleapis.com";
const gmail = readFromProvider({
  name: "Gmail",
  hosts: [host],
  errors: googleErrors,
});
const addresses = z.object({
  sendAs: z
    .array(
      z.object({
        sendAsEmail: z.string(),
        isPrimary: z.boolean().nullish(),
        signature: z.string().nullish(),
      })
    )
    .nullish(),
});

/** Only after the personal mailbox read gate in call.ts. No parameter
 * selects a mailbox, route or field, and no agent can call a settings tool. */
export const readHomeSignature = async (
  env: Env,
  connectionId: string
): Promise<string | null> => {
  const url = new URL(sendAsPath, `https://${host}`);
  url.searchParams.set("fields", signatureFields);
  const answer = await gmail(
    {
      token: await accessTokenFor(env, connectionId),
      budget: requestBudget(1),
      pauses: readerPauses(env.DB, connectionId),
    },
    url.href
  );
  return primarySignature(addresses.parse(answer).sendAs ?? []);
};
