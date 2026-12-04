import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";

// The request a chat's code sends with an App call (env.apps.call), read
// as AppsApi.call reads it (agent-apps.ts): the call as JSON text, no
// longer than a request may be.

const encoder = new TextEncoder();

/**
 * The request a chat's code sent, as text: a string no longer than a
 * request may be (`functionRequestMaxBytes`, in UTF-8 bytes), checked
 * before anything parses it. Anything else is refused.
 */
export const requestText = (request: unknown): string => {
  if (typeof request !== "string") {
    throw functionErrors.create("contract.invalid_request");
  }
  // No character takes more than three bytes per UTF-16 unit: only text
  // that could pass the bound is measured.
  if (
    request.length * 3 > functionRequestMaxBytes &&
    encoder.encode(request).byteLength > functionRequestMaxBytes
  ) {
    throw functionErrors.create("contract.input_too_large", {
      maxBytes: functionRequestMaxBytes,
    });
  }
  return request;
};
