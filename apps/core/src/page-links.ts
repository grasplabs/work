import { declaredPermission } from "@grasp-os/runtime/host";
import { linkTargetOf } from "@grasp-os/shared/app-link-limits";
import type { LinkIntent } from "@grasp-os/shared/app-link-limits";
import {
  frameLinkSchema,
  linkErrors,
  linkIntentSchema,
} from "@grasp-os/shared/app-links";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { actorOf } from "@grasp-os/shared/audit";
import type { AppId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";

import { loadRelease } from "./app-releases.ts";
import { usableApp } from "./apps.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import { policyOf } from "./data-policy.ts";
import { requireInForce } from "./release-in-force.ts";

// Core's side of an App's links (spec 10.7.7, 32.3): whether a running
// App's page, through Grasp's page around its frame, may open a URL
// through one of its App's `permission.links` declarations, and the
// record of each it opens (`PagesApi.checkLink`, `openLink`). Core never
// fetches or follows the URL: the page opens it in a context of its own,
// with no opener and no referrer, and the frame hears only that it was
// opened. The page asks before it asks the person (`check`), and again
// as the person asked, recorded (`open`).
//
// Which URL may open is decided by `linkTargetOf` (app-link-limits.ts,
// with its own threat model: userinfo, Unicode names, ports, trailing
// dots, schemes, private networks, redirects). This decides who is
// asking and through what. Threat model, and how each is closed:
//
// - Another site, or an App's frame, asks: only Grasp's own page asks,
//   over the tab's own connection (rpc.ts), which only the deployment's
//   own origin opens; an App's frame runs at its App's own address,
//   another origin, and asks the page over its bridge.
// - Another person signed in, in another tab, while the frame stayed: the
//   tab's connection stays the person it was opened for, and ends once
//   their session does (core-connection.ts in the page), so a link is
//   never checked, opened or recorded as anyone else.
// - Someone without a role in the App, a version whose release was
//   revoked, an App archived (nobody uses one): the session, the role and
//   the App's status (`usableApp`), the current version's release and its
//   revocation are read on every ask, inside `withDelivery`
//   (page-delivery.ts), which checks the build the page names still gets
//   the App's data before and after. A check and its open each decide anew, so a
//   revocation while the person reads the confirmation opens nothing.
// - A page opens what its App didn't declare: the origins are the
//   current release's `permission.links` declaration's, never what the
//   page says; a resource of another kind, or none, opens nothing.
// - A page sends what it read out in a URL: no admin reviews a page's
//   code, so unless an admin classified the App's data `ordinary`
//   (data-policy.ts), its links open only once the person confirmed each
//   in the page's dialog, which shows the whole URL (`confirm` in a
//   check's answer); an open claiming a click is refused
//   (`link.confirmation_required`).
// - A flood: each ask counts against the person's requests of the App's
//   pages (`countedRequest`, pages-rpc.ts) before anything else is read.
// - The record holds what it shouldn't: each open is audited with its
//   origin, resource, version and how it was asked, never its path or
//   query, which may carry personal data.

/** What an App's link resource lets open, as its current release says. */
interface AllowedLink {
  readonly url: string;
  readonly origin: string;
  readonly version: number;
  /**
   * Whether each open needs the person's confirmation, the whole URL
   * shown: the App's data isn't `ordinary`.
   */
  readonly confirm: boolean;
}

/**
 * Whether `person` may open `url` through App `app`'s links resource
 * `resource` now, as its current release declares it (see the header).
 */
const resolveLink = async (
  env: Env,
  person: Identity,
  app: AppId,
  resource: string,
  url: string
): Promise<AllowedLink> => {
  const found = await usableApp(env, person, app, "user");
  if (found.currentVersion === null) {
    throw versionErrors.create("version.not_sealed");
  }
  const release = await loadRelease(env, found.id, found.currentVersion);
  await requireInForce(env, found.id, found.currentVersion);
  const declared = declaredPermission(release.app, resource, "links");
  if (declared === undefined) {
    throw linkErrors.create("link.not_allowed");
  }
  const target = linkTargetOf(url, declared.origins);
  if (!target.ok) {
    throw linkErrors.create(
      target.reason === "invalid" ? "link.invalid" : "link.not_allowed"
    );
  }
  const { output } = await policyOf(env, found.id);
  return {
    url: target.url,
    origin: target.origin,
    version: found.currentVersion,
    confirm: output !== "ordinary",
  };
};

/** Records that `person` opened `opened` through `resource`, as `intent`. */
const auditOpen = async (
  env: Env,
  person: Identity,
  app: AppId,
  resource: string,
  opened: AllowedLink,
  intent: LinkIntent
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxed(db, {
      actor: actorOf(person),
      action: "app.link_opened",
      target: { type: "app", id: app },
      detail: {
        resource,
        origin: opened.origin,
        version: opened.version,
        intent,
      },
    }),
  ]);
};

/**
 * What `person` asked of a link through App `app`'s links resource
 * `resource` (see the header): whether `url` may open (no `intent`), or
 * that it opens now, recorded as the person asked for it (`intent`).
 * Answers the URL to open, its origin and whether the person must
 * confirm it; for a page whose request was counted, and whose build gets
 * the App's data, which `PagesRpc` checks around it.
 */
export const pageLink = async (
  env: Env,
  person: Identity,
  app: AppId,
  request: { resource: unknown; url: unknown; intent?: unknown }
): Promise<LinkDecision> => {
  const link = frameLinkSchema.safeParse({
    resource: request.resource,
    url: request.url,
  });
  const intent =
    request.intent === undefined
      ? undefined
      : linkIntentSchema.safeParse(request.intent).data;
  if (!link.success || (request.intent !== undefined && intent === undefined)) {
    throw linkErrors.create("link.invalid");
  }
  const { resource, url } = link.data;
  const allowed = await resolveLink(env, person, app, resource, url);
  if (intent !== undefined) {
    if (allowed.confirm && intent === "activation") {
      throw linkErrors.create("link.confirmation_required");
    }
    await auditOpen(env, person, app, resource, allowed, intent);
  }
  return { url: allowed.url, origin: allowed.origin, confirm: allowed.confirm };
};
