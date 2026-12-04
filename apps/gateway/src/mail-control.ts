import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { mailCapSchema } from "@grasp-os/shared/mail-limits";
import type {
  MailControl as MailControlContract,
  MailLimits,
} from "@grasp-os/shared/mail-limits";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { quotaOf } from "./mail-quota.ts";
import type { QuotaEnv } from "./mail-quota.ts";

// How Grasp's staff read and set each organization's mail quota
// (mail-quota.ts) from the deployer, which alone binds this entrypoint: the
// deployer binds a core's mail to `Mail` alone, and refuses any other
// entrypoint a release names (its src/hosting/inventory.ts).

/** `organization`, if it is an organization's id; throws otherwise. */
const organizationNamed = (organization: string): string => {
  if (!clientIdPattern.test(organization)) {
    throw new TypeError("Not an organization's id");
  }
  return organization;
};

/** How the deployer reads and sets each organization's quota. */
export class MailControl
  extends WorkerEntrypoint<QuotaEnv>
  implements MailControlContract
{
  async limitsOf(organization: string): Promise<MailLimits> {
    return await quotaOf(this.env, organizationNamed(organization)).limits();
  }

  async setCap(organization: string, cap: number): Promise<MailLimits> {
    return await quotaOf(this.env, organizationNamed(organization)).setCap(
      mailCapSchema.parse(cap)
    );
  }

  async setStopped(
    organization: string,
    stopped: boolean
  ): Promise<MailLimits> {
    return await quotaOf(this.env, organizationNamed(organization)).setStopped(
      z.boolean().parse(stopped)
    );
  }
}
