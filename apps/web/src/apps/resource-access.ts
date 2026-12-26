import type { DeclaredResource } from "@grasp-os/shared/binding-approvals";
import { useLingui } from "@lingui/react/macro";

import {
  connectBrainResource,
  connectConnectorResource,
  requestBrainResource,
  requestConnectorResource,
} from "./binding-connect.ts";
import type { BindingConnectSession } from "./binding-connect.ts";

/** The connection a declared connector is to be served by, and its integration's name. */
export interface ConnectorTarget {
  contract: string;
  connectionId: string;
  label: string;
}

/** A declared resource as the person was shown it, with the approval it then had. */
export type ShownResource = Pick<
  DeclaredResource,
  "alias" | "actions" | "approval"
>;

/**
 * Giving App `app` a declared resource in one click, for an admin, or
 * asking for it, for one of its builders: a `connector` by the connection
 * given, else the Brain. Each answers what to say once it went through.
 */
export const useResourceAccess = (app: string) => {
  const { t } = useLingui();
  const connect = async (
    session: BindingConnectSession,
    version: number,
    { alias, actions, approval }: ShownResource,
    connector?: ConnectorTarget
  ): Promise<string> => {
    const shown = {
      appId: app,
      version,
      alias,
      approval: approval?.id ?? null,
    };
    if (connector === undefined) {
      await connectBrainResource(session, shown);
      return t`Connected the Brain`;
    }
    const { label: providerLabel, contract, connectionId } = connector;
    await connectConnectorResource(session, {
      ...shown,
      contract,
      actions,
      connectionId,
    });
    return t`Connected ${providerLabel}`;
  };
  const request = async (
    session: BindingConnectSession,
    { alias, actions }: ShownResource,
    connector?: ConnectorTarget
  ): Promise<string> => {
    if (connector === undefined) {
      const { alreadyExists } = await requestBrainResource(session, {
        appId: app,
        alias,
      });
      return alreadyExists
        ? t`Brain access is already waiting for approval.`
        : t`Requested access to the Brain`;
    }
    const { label: providerLabel, contract, connectionId } = connector;
    const { alreadyExists } = await requestConnectorResource(session, {
      appId: app,
      alias,
      contract,
      actions,
      connectionId,
    });
    return alreadyExists
      ? t`Access for ${providerLabel} is already waiting for approval.`
      : t`Requested access to ${providerLabel}`;
  };
  return { connect, request };
};
