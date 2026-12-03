/**
 * Adding a client's server functions, behind the Access check every
 * request passes (src/access.ts). Adding one acts as the verified staff
 * member the request comes from, and answers a refusal as its code
 * (`ProvisionErrorCode`), which the page words; anything else fails.
 */
import type { ProvisionErrorCode } from "@grasp-os/shared/deployer/hosting";
import { log } from "@grasp-os/shared/log";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { clearOrgLinks } from "../admin/org-links.ts";
import { setAttioCompany } from "../crm/link.ts";
import { adminDatabase } from "../db/act.ts";
import { errorCode } from "../deploy/errors.ts";
import { provisionIfReady } from "../hosting/placement.ts";
import { createClient, provisionInputSchema } from "./control.ts";
import { ProvisionError } from "./errors.ts";

/** What adding a client answers: the client, or why it was refused. */
export type ChangeResult =
  | { clientId: string; refused: null }
  | { clientId: null; refused: ProvisionErrorCode };

/**
 * Adds a client, then starts its provisioning at once when nothing keeps
 * it (`provisionIfReady`): its Setup then shows it going, or exactly why
 * it hasn't started.
 */
export const startClient = createServerFn({ method: "POST" })
  .validator(
    provisionInputSchema.extend({
      /**
       * Its company in Grasp's Attio, when it starts from a deal won there:
       * the record's id, linked as Details links one (src/crm/link.ts).
       */
      attioCompanyId: z.string().trim().toLowerCase().pipe(z.uuid()).optional(),
    })
  )
  .handler(async ({ data, context }): Promise<ChangeResult> => {
    const { attioCompanyId, ...create } = data;
    let clientId: string;
    try {
      clientId = await createClient(env, context.staff, create);
    } catch (error) {
      if (error instanceof ProvisionError) {
        return { clientId: null, refused: error.code };
      }
      throw error;
    }
    // Before it links anything: it starts with no links.
    await clearOrgLinks(adminDatabase(env.DB), clientId);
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
          error: errorCode(error),
        });
      }
    }
    try {
      await provisionIfReady(env, context.staff, clientId);
    } catch (error) {
      // Added all the same: its Setup says it hasn't started, and why.
      log.error("client.provision_not_started", {
        clientId,
        error: errorCode(error),
      });
    }
    return { clientId, refused: null };
  });
