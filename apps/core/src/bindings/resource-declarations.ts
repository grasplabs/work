import type { AnyBinding } from "@grasp-os/runtime/app";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { jsonOf } from "@grasp-os/shared/functions";
import { canonicalJson } from "@grasp-os/shared/json";

/** The contract every model binding is served by (resource-model.ts). */
export const modelContractId = "grasp.model@1";

/** The contract every brain binding is served by (resource-brain.ts). */
export const brainContractId = "grasp.brain@1";

/**
 * The contract `declaration` asks to be served by: a connector's own, or
 * the platform's model or Brain contract.
 */
export const declaredContract = (declaration: AnyBinding): string => {
  if (declaration["~binding"] === "connectors") {
    return declaration.contract;
  }
  return declaration["~binding"] === "model"
    ? modelContractId
    : brainContractId;
};

/**
 * A binding declaration's SHA-256, as a release seals it: what an
 * approved binding pins (resource-bindings.ts).
 */
export const declarationHash = async (
  declaration: AnyBinding
): Promise<string> => {
  const json = jsonOf(declaration);
  if (json === undefined) {
    throw new Error("A binding declaration is JSON");
  }
  return await sha256Hex(canonicalJson(json));
};
