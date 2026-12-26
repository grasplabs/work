import type { Staff } from "@grasp-os/shared/access-token";
/**
 * What the admin's pages change in the deploy pipeline: each a server
 * function that asks the deployer (src/deployer.ts) to act, forwarding the
 * staff member's Access token, which the deployer verifies again and acts
 * as. Each answers what the act did, or why it was refused, as its code,
 * which the page words; anything else fails. What the admin keeps of its
 * own about a new organization (its links, src/admin/org-links.ts) it
 * sets itself, after the act.
 */
import { actCommandSchemas } from "@grasp-os/shared/deployer";
import type { ActAnswer, ActCommand } from "@grasp-os/shared/deployer";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import type { CreateResult } from "@grasp-os/shared/deployer/hosting";
import { log } from "@grasp-os/shared/log";
import { createServerFn } from "@tanstack/react-start";
import { env, waitUntil } from "cloudflare:workers";
import { z } from "zod";

import { giveCommand } from "../clients/commands.ts";
import { setAttioCompany } from "../crm/link.ts";
import { adminDatabase } from "../db/act.ts";
import { deployer } from "../deployer.ts";
import { clearOrgLinks } from "./org-links.ts";

/** What `command` did, as the staff member Access token `token` names. */
const pipelineAct = async <Command extends ActCommand>(
  token: string,
  command: Command
): Promise<ActAnswer<Command>> => {
  const act = await deployer(env).act(token, command);
  if ("refused" in act) {
    throw new Error(`The deployer refused the act: ${act.refused}`);
  }
  return act.answer;
};

/**
 * What adding an organization answers: the deployer's answer, or that it
 * was added but the links an earlier organization with its id left could
 * not be cleared (`links_not_cleared`), for staff to check on Details.
 */
export type StartResult =
  | CreateResult
  | { clientId: string; refused: "links_not_cleared" };

/**
 * Adds an organization, which starts its provisioning at once when nothing
 * keeps it: its Setup then shows it going, or exactly why it hasn't
 * started. It starts with no links of the admin's, whatever an
 * organization before it with its id left, then is linked to its Attio
 * company when it starts from a deal won there.
 */
export const startClient = createServerFn({ method: "POST" })
  .validator(
    actCommandSchemas.createOrganization.extend({
      /**
       * Its company in Grasp's Attio: the record's id, linked as Details
       * links one (src/crm/link.ts).
       */
      attioCompanyId: z.string().trim().toLowerCase().pipe(z.uuid()).optional(),
    })
  )
  .handler(async ({ data, context }): Promise<StartResult> => {
    const { attioCompanyId, ...create } = data;
    const created = await pipelineAct(context.accessToken, {
      kind: "createOrganization",
      ...create,
    });
    if (created.clientId === null) {
      return created;
    }
    const { clientId } = created;
    try {
      await clearOrgLinks(adminDatabase(env.ADMIN_DB), clientId);
    } catch (error) {
      // Added and provisioning all the same: said so, with what to check.
      log.error("client.links_not_cleared", {
        clientId,
        error: failureCode(error),
      });
      return { clientId, refused: "links_not_cleared" };
    }
    if (attioCompanyId !== undefined) {
      try {
        await setAttioCompany(env, context.staff, {
          clientId,
          recordId: attioCompanyId,
        });
      } catch (error) {
        // Added all the same: its Details link it again.
        log.error("client.attio_not_linked", {
          clientId,
          error: failureCode(error),
        });
      }
    }
    return created;
  });

export const placeAndProvisionFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.placeAndProvision)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "placeAndProvision",
        ...data,
      })
  );

/**
 * Setup's "Retry now": resumes the client's provisioning, as the
 * reconciler would, at once and starting its episode afresh.
 */
export const retryProvisioningFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.retryProvisioning)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "retryProvisioning",
        ...data,
      })
  );

export const offboardPlacedClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.offboard)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "offboard", ...data })
  );

export const takeBackPlacedClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.takeBack)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "takeBack", ...data })
  );

export const deletePlacedClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.deleteResources)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "deleteResources",
        ...data,
      })
  );

/**
 * Discards an organization that was never placed and has nothing
 * anywhere: its id is free. Its links of the admin's are left as they
 * are: links are only shown for an organization the directory has, and an
 * organization given its id later starts with none (`startClient`).
 */
export const discardClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.discard)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "discard", ...data })
  );

export const applySettingsFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.applySettings)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "applySettings",
        ...data,
      })
  );

export const setSignInFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setSignIn)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "setSignIn", ...data })
  );

export const setSealedSecretFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setSealedSecret)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "setSealedSecret",
        ...data,
      })
  );

export const setTeamsBotFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setTeamsBot)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "setTeamsBot", ...data })
  );

export const rotateSecretsFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.rotateSecrets)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "rotateSecrets",
        ...data,
      })
  );

/**
 * Tells client `clientId`'s core to send now the mail its day's limit
 * holds (`onboarding.deliver_mail`), once staff changed the limit or
 * started its mail again: otherwise that mail waits for the next day. A
 * core that doesn't take it (not answering, its staff access off) sends
 * it then, as before; nothing depends on it, so staff don't wait for it.
 */
const deliverHeldMail = (
  staff: Pick<Staff, "email">,
  clientId: string
): void => {
  waitUntil(
    (async () => {
      const { refused } = await giveCommand(env, staff, {
        clientId,
        id: crypto.randomUUID(),
        givenAgoMs: 0,
        command: { type: "onboarding.deliver_mail", payload: {} },
      });
      if (refused !== null) {
        log.warn("client.mail_not_woken", { clientId, refused });
      }
    })()
  );
};

export const setMailCapFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setMailCap)
  .handler(async ({ data, context }) => {
    const changed = await pipelineAct(context.accessToken, {
      kind: "setMailCap",
      ...data,
    });
    if (changed.changed === true) {
      deliverHeldMail(context.staff, data.clientId);
    }
    return changed;
  });

export const setMailStoppedFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setMailStopped)
  .handler(async ({ data, context }) => {
    const changed = await pipelineAct(context.accessToken, {
      kind: "setMailStopped",
      ...data,
    });
    if (changed.changed === true && !data.stopped) {
      deliverHeldMail(context.staff, data.clientId);
    }
    return changed;
  });

export const promoteReleaseFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.promoteRelease)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "promoteRelease",
        ...data,
      })
  );

export const resumeRolloutFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.resumeRollout)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "resumeRollout",
        ...data,
      })
  );

export const retryClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.retryClient)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "retryClient", ...data })
  );

export const pinClientFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.pinClient)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "pinClient", ...data })
  );

export const setChannelFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setChannel)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "setChannel", ...data })
  );

export const setWindowFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.setWindow)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, { kind: "setWindow", ...data })
  );

export const deployOutsideWindowFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.deployOutsideWindow)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "deployOutsideWindow",
        ...data,
      })
  );

export const switchAlertChannelFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.switchAlertChannel)
  .handler(async ({ data, context }) => {
    await pipelineAct(context.accessToken, {
      kind: "switchAlertChannel",
      ...data,
    });
  });

export const sendTestAlertFn = createServerFn({ method: "POST" })
  .validator(actCommandSchemas.sendTestAlert)
  .handler(
    async ({ data, context }) =>
      await pipelineAct(context.accessToken, {
        kind: "sendTestAlert",
        ...data,
      })
  );
