/** Why staff's action on a client's provisioning was refused, as the page shows it. */
import "@tanstack/react-start/server-only";
import type { ProvisionErrorCode } from "@grasp-os/shared/deployer/hosting";

export class ProvisionError extends Error {
  readonly code: ProvisionErrorCode;

  constructor(code: ProvisionErrorCode, message: string) {
    super(message);
    this.name = "ProvisionError";
    this.code = code;
  }
}
