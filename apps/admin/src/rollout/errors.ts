/** Why staff's action on a channel or a client's release was refused, as the page words it. */
import "@tanstack/react-start/server-only";
import type { RolloutErrorCode } from "@grasp-os/shared/deployer/rollout";

export class RolloutError extends Error {
  readonly code: RolloutErrorCode;

  constructor(code: RolloutErrorCode, message: string) {
    super(message);
    this.name = "RolloutError";
    this.code = code;
  }
}
