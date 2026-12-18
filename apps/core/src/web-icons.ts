import { webIconTokenSchema } from "@grasp-os/shared/chat";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";

import { identify } from "./auth/identity.ts";
import { errorResponse } from "./errors.ts";
import { routeMember } from "./staff-audit.ts";

/**
 * `/api/web/icon?of=<token>`: the icon of a page a web search found, to
 * anyone signed in, from the deployment's own origin, so their browser never
 * asks the page's site for it. Only an address core signed itself, as that
 * search answered, is fetched (connect's web-search/icon.ts). It says which
 * site a search found, so it is in the query, which core's log and traces
 * leave out. Connect's traces name the host and path of what it fetches, an
 * icon's as any other's: whoever reads them in Grasp's Cloudflare account
 * sees which organization's search found that site, not whose.
 */
export const webIconResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  const notFound = () =>
    errorResponse(404, requestErrors.create("request.not_found"), requestId);
  if (request.method !== "GET") {
    return notFound();
  }
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    "chats.web_icon"
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const token = webIconTokenSchema.safeParse(
    new URL(request.url).searchParams.get("of")
  );
  const icon = token.success ? await env.CONNECT.webIcon(token.data) : null;
  if (icon === null) {
    // Kept a while too, so a site without one isn't asked at every look.
    const missing = notFound();
    missing.headers.set("cache-control", "private, max-age=3600");
    return missing;
  }
  // `nosniff` and a policy that runs nothing come with every answer at
  // this path (security-headers.ts).
  return new Response(icon.bytes, {
    headers: {
      "content-type": icon.contentType,
      "content-length": String(icon.bytes.byteLength),
      "cache-control": "private, max-age=86400",
    },
  });
};
