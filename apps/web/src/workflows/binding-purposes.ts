import type { CatalogBindingKind } from "@grasp-os/shared/workflow-resources";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import {
  connectorDisplay,
  isUnnamedConnector,
  parseConnectorContract,
} from "../apps/binding-connect.ts";
import { approvalContract, emailReplyContract } from "./step-bindings.ts";

// What a workflow uses that an admin approves, said by what it is for
// rather than by the name and contract its definition gives it, which stay
// under each one's details (decisions/binding-approvals.tsx `BindingFrame`).

/** What one binding is for. */
export interface BindingPurpose {
  /** Over its row: "Use AI". */
  title: string;
  /** Inside a sentence or a button's name: “Use AI”. */
  called: string;
}

/** A binding as its version declares it, or as an approval names it. */
interface Named {
  alias: string;
  kind: CatalogBindingKind;
  contractId: string;
}

const words: Readonly<
  Record<Exclude<CatalogBindingKind, "connector">, MessageDescriptor>
> = {
  model: msg`Use AI`,
  decision: msg`Ask people to decide`,
  event: msg`Wait for something to happen`,
  brain: msg`Read the Brain`,
  files: msg`Use its own files`,
};

const purposeOf = ({ kind, contractId }: Named, i18n: I18n): string => {
  if (kind === "connector") {
    const parsed = parseConnectorContract(contractId);
    if (parsed === null || isUnnamedConnector(parsed.provider)) {
      return i18n._(msg`Use a connected app`);
    }
    const app = connectorDisplay(parsed).label;
    return i18n._(msg`Use ${app}`);
  }
  if (contractId === approvalContract) {
    return i18n._(msg`Ask for approval`);
  }
  return i18n._(
    contractId === emailReplyContract
      ? msg`Wait for email replies`
      : words[kind]
  );
};

/**
 * Says what each of `bindings`, listed together, is for. Two for the same
 * purpose are told apart by their aliases, so whoever approves or revokes
 * one knows which.
 */
export const purposesOf =
  (bindings: readonly Named[], i18n: I18n) =>
  (binding: Named): BindingPurpose => {
    const { alias } = binding;
    const purpose = purposeOf(binding, i18n);
    const shared = bindings.some(
      (each) => each.alias !== alias && purposeOf(each, i18n) === purpose
    );
    const title = shared ? i18n._(msg`${purpose}: ${alias}`) : purpose;
    return { title, called: i18n._(msg`“${title}”`) };
  };
