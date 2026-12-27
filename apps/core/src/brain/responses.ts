import { requestErrors } from "@grasp-os/shared/errors";

import { errorResponse } from "../http/errors.ts";

// What the Brain's own routes answer (export-routes.ts, report-routes.ts).

/** Nothing here: a path, a file or an export there isn't, alike. */
export const notFound = (requestId: string): Response =>
  errorResponse(404, requestErrors.create("request.not_found"), requestId);

/** `body` as JSON, which nothing between core and whoever asked keeps. */
export const answer = (body: unknown): Response =>
  Response.json(body, { headers: { "cache-control": "no-store" } });
