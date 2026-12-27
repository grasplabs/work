import {
  catalogLogoPath,
  catalogLogoRequestSchema,
} from "@grasp-os/shared/connector-catalog";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";

import { routeMember } from "./audit/staff-audit.ts";
import { identify } from "./auth/identity.ts";
import { errorResponse } from "./http/errors.ts";
import { catalogListing } from "./offered-connections.ts";

/** A logo's address: `catalogLogoUrl`'s path, with the entry it names. */
const catalogLogoPattern = new RegExp(
  `^${catalogLogoPath}/connector/(?<id>[^/]+)$`,
  "u"
);

/** Whether `pathname` is a catalog entry's logo's. */
export const isCatalogLogoPath = (pathname: string): boolean =>
  pathname.startsWith(`${catalogLogoPath}/`);

/**
 * A catalog entry's logo, from the deployment's own origin, for anyone
 * signed in whose catalog lists the entry (`catalogListing`, the one rule
 * for whatever names an entry to a person): connect fetched it from the
 * entry's provider and checked that it is an image of the type it is sent
 * as (connect's logos/logos.ts). An entry an admin hid is, to everyone else, as
 * one there isn't: 404, and connect is not asked, so no one learns of a
 * hidden connector, or makes connect look its logo up, by its ID. Every
 * answer on this path runs no script, even an SVG opened on its own, and
 * is read by this origin's pages alone (`setSecurityHeaders`).
 */
export const catalogLogoResponse = async (
  request: Request,
  env: Env,
  pathname: string,
  requestId: string
): Promise<Response> => {
  const notFound = () =>
    errorResponse(404, requestErrors.create("request.not_found"), requestId);
  const named = catalogLogoPattern.exec(pathname)?.groups;
  const logoRequest = catalogLogoRequestSchema.safeParse(named);
  if (request.method !== "GET" || !logoRequest.success) {
    return notFound();
  }
  // A staff member's ask is in the client's audit log, refused or
  // not (audit/staff-audit.ts).
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    "connections.catalog_logo"
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const { listedTo } = await catalogListing(env, person.role);
  if (!listedTo("connector", logoRequest.data.id)) {
    return notFound();
  }
  const logo = await env.CONNECT.catalogLogo(logoRequest.data);
  if (logo === null) {
    return notFound();
  }
  return new Response(logo.bytes, {
    headers: {
      "content-type": logo.contentType,
      "content-length": String(logo.bytes.byteLength),
    },
  });
};
