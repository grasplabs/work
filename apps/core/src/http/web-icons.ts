import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { webIconTokenSchema } from "@grasp-os/shared/web-sources";

import { routeMember } from "../audit/staff-audit.ts";
import { identify } from "../auth/identity.ts";
import { errorResponse } from "./errors.ts";

/**
 * `/api/web/icon?of=<token>`: the icon of a page a web search found, to
 * anyone signed in, from the deployment's own origin, so their browser never
 * asks the page's site for it. Only an address core signed itself, as that
 * search answered, is fetched (connect's web-search/icon.ts). It says which
 * site a search found, so it is in the query, which core's log and traces
 * leave out. Connect's traces, a sample kept in Grasp's own Cloudflare
 * account, name the host and path of what it fetches, an icon's as any
 * other's: whoever reads them sees where the icon of a page an organization's
 * search found is, which mostly names its site, but not whose search it was.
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
    // Connect remembers what has none; someone else's load may be under way.
    const missing = notFound();
    missing.headers.set("cache-control", "private, no-store");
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
