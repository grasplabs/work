import { agentErrors } from "@grasp-os/shared/agent";
import {
  authErrors,
  internalErrors,
  requestErrors,
} from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { modelErrors } from "@grasp-os/shared/models";
import { describe, expect, it } from "vite-plus/test";

import { CoreTimeoutError } from "../../core/core.ts";
import { mayPass } from "./retryable-errors.ts";

describe(mayPass, () => {
  it.each([
    { error: new CoreTimeoutError(5000), passes: true },
    { error: new Error("socket closed"), passes: true },
    { error: internalErrors.create("internal.unexpected"), passes: true },
    { error: requestErrors.create("request.rate_limited"), passes: true },
    { error: agentErrors.create("agent.busy"), passes: true },
    { error: agentErrors.create("agent.payer_changed"), passes: true },
    { error: modelErrors.create("model.timeout"), passes: true },
    { error: modelErrors.create("model.not_allowed"), passes: false },
    {
      error: modelErrors.create("model.provider_out_of_credit"),
      passes: false,
    },
    { error: agentErrors.create("agent.chat_full"), passes: false },
    { error: agentErrors.create("agent.chat_not_found"), passes: false },
    { error: functionErrors.create("permission.not_allowed"), passes: false },
    { error: authErrors.create("auth.unauthenticated"), passes: true },
    // The browser couldn't read a file, moved since it was picked.
    { error: new DOMException("gone", "NotFoundError"), passes: false },
  ])("says $error.message may pass: $passes", ({ error, passes }) => {
    expect(mayPass(error)).toBe(passes);
  });
});
