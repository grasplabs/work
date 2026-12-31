import type { SettingsErrorCode } from "@grasp-os/shared/deployer/organizations";
import type { ManifestRefusal } from "@grasp-os/shared/deployer/stop-codes";
import {
  manifestWords,
  operationWords,
} from "@grasp-os/shared/deployer/stop-reasons";

import { useAction } from "../use-action.ts";

/** What staff read when the admin refuses a settings change, by its code. */
const refusals: Readonly<Record<SettingsErrorCode | ManifestRefusal, string>> =
  {
    ...manifestWords,
    unknown_client: "There's no such organization.",
    sign_in_invalid:
      "That sign-in isn't complete: give an Entra tenant or a Google Workspace, its email domains, and its first admins.",
    admin_unreachable:
      "Name at least one first admin, each with an email in the email domains, or nobody could ever sign in as admin.",
    not_active:
      "The organization isn't live yet, so there's nothing to apply its settings to.",
    nothing_deployed:
      "Its Workers don't run one release the admin made live: roll a release out to it instead.",
    client_busy:
      "Something else is deploying to this organization right now: try again once it's done.",
    // As its operation would stop with them (@grasp-os/shared/deployer/stop-reasons).
    release_older_than_config: operationWords.release_older_than_config,
    admin_older_than_release: operationWords.admin_older_than_release,
    store_secret_missing:
      "Secrets Store has no CLIENT_KEY, which the admin needs to record or seal the change: have Deploy platform copy it in, then try again.",
    secret_invalid:
      "That isn't a secret: paste the client secret's value as Entra shows it, without spaces.",
    teams_bot_invalid:
      "That isn't a Teams bot: give its app id and tenant as the GUIDs Entra shows, and the day its secret expires.",
  };

/** A staff change to a client's settings (`useAction`), its refusals worded. */
export const useSettingsAction = () => useAction(refusals);
