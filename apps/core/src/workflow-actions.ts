import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { descriptorFromText } from "@grasp-os/runtime/host";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  ConnectorContract,
  ConnectorContractAction,
  OfferedAction,
} from "@grasp-os/shared/connector-contracts";
import { isRecord } from "@grasp-os/shared/json";
import { requireBuilder, roleErrors } from "@grasp-os/shared/roles";
import {
  workflowActionInputSchema,
  workflowActionRefSchema,
} from "@grasp-os/shared/workflow-actions";
import type {
  PreparedWorkflowAction,
  WorkflowAction,
  WorkflowActionInput,
  WorkflowAppFunction,
} from "@grasp-os/shared/workflow-actions";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { filesActions } from "@grasp-os/workflow-schema/format";

import type { Acting } from "./auth/identity.ts";
import { entryKey, hiddenEntries } from "./connections/hidden-connectors.ts";
import { memberOf } from "./connections/person.ts";
import { callableFunctionsOf } from "./workflow-app-functions.ts";
import {
  ensureActionContract,
  resolveCatalogKeys,
} from "./workflow-catalog.ts";
import { startSchemaOf } from "./workflow-start-form.ts";
import { envelopedSchema } from "./workflows/connector-schemas.ts";
import { filesActionSchemas } from "./workflows/run-files.ts";

// The actions a builder adds to a workflow, in the canvas and the chat
// alike: what connect says the apps offer (`offeredActions`), and, once
// one is picked, the catalog contract its binding names. Listing is one
// read with no server asked; the exact schemas are read only for the one
// picked, and kept as an immutable contract (workflow-catalog.ts), so a
// draft validates against what it was written for.
//
// Threat model, and how each is closed:
//
// - Building reaching an account. Nothing here grants, approves or calls:
//   a workflow calls an action only through its own permission on a
//   connection and an admin's approval of the binding for that version
//   (bindings/approvals.ts), which compares the contract with what that
//   connection serves then.
// - Learning of others' accounts. Only builders ask. A connector's actions
//   are those its server lists to a shared connection, never to a person's
//   own (connect's calls/offered-actions.ts): its schemas become a contract
//   every builder may read, and a server may put what is one account's in them.
//   The connection they are read from is one of those listed, and what a
//   connection is, shared or someone's own, never changes. A native app's
//   schemas are the release's, so the person's own connection to one is
//   named, to them alone. An App's functions are read through the person's
//   role in it.
// - What an admin closed: an app they hid isn't offered here, nor a tool
//   they blocked, and both are read again as one is prepared.
// - A contract the builder made up: they name the action, never what it
//   takes (`ensureActionContract`).

const unavailable = () =>
  workflowResourceErrors.create("workflow.action_unavailable");

/** The actions connect offers `by`, of the apps an admin hasn't hidden. */
const offeredTo = async (env: Env, by: Acting): Promise<OfferedAction[]> => {
  requireBuilder(by);
  const member = await memberOf(env, by.userId);
  if (member === null) {
    throw roleErrors.create("role.forbidden");
  }
  const [offered, hidden] = await Promise.all([
    env.CONNECT.offeredActions(member.person),
    hiddenEntries(env),
  ]);
  return offered.filter(
    ({ source, connector }) => !hidden.has(entryKey(source, connector))
  );
};

const statusOf = ({
  checkable,
  connections,
}: OfferedAction): WorkflowAction["status"] => {
  if (!checkable) {
    return "unsupported";
  }
  return connections.length === 0 ? "needs_connection" : "available";
};

/** The app actions `by` may add to a workflow, each with how it stands. */
export const workflowActions = async (
  env: Env,
  by: Acting
): Promise<WorkflowAction[]> => {
  const offered = await offeredTo(env, by);
  return offered.map((action) => {
    const { contract: _contract, checkable: _checkable, ...shown } = action;
    return { ...shown, status: statusOf(action) };
  });
};

/**
 * `offered` as its contract has it now, exactly: a native action's from
 * this release, a connector's from the first of its shared
 * connections whose server still lists it. What keeps a server from answering is thrown.
 */
const servedNow = async (
  env: Env,
  offered: OfferedAction
): Promise<ConnectorContractAction | undefined> => {
  const { source, contract, action, connections } = offered;
  for (const connectionId of source === "native" ? [undefined] : connections) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- the first that serves it
      const served: ConnectorContract = await env.CONNECT.connectorContract({
        contract,
        ...(connectionId === undefined ? {} : { connectionId }),
      });
      const found = Object.values(served.actions).find(
        ({ tool }) => tool === action
      );
      if (found !== undefined) {
        return found;
      }
    } catch (error) {
      if (connectErrors.codeOf(error) !== "connect.contract_not_found") {
        throw error;
      }
    }
  }
  return undefined;
};

/**
 * Has the catalog hold the contract of the action `input` names
 * (`workflowActionRefSchema`), as it is now, for a binding of `by`'s draft
 * to name.
 */
export const prepareWorkflowAction = async (
  env: Env,
  by: Acting,
  input: unknown,
  /** Admits the write, called right before it: throws to refuse it. */
  admit?: () => Promise<void>
): Promise<PreparedWorkflowAction> => {
  const named = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowActionRefSchema,
    input
  );
  const offered = await offeredTo(env, by);
  const found = offered.find(
    ({ source, connector, action }) =>
      source === named.source &&
      connector === named.connector &&
      action === named.action
  );
  if (found?.checkable !== true) {
    throw unavailable();
  }
  const served = await servedNow(env, found);
  if (served === undefined) {
    throw unavailable();
  }
  await admit?.();
  return {
    contract: await ensureActionContract(env, by, named, served),
    title: found.app,
  };
};

/** `descriptor` as the JSON Schema a form is drawn from. */
const formOf = (descriptor: ValueDescriptor): Record<string, unknown> =>
  startSchemaOf(descriptor);

/** An operation's stored schema, a connector's own or a descriptor, as JSON Schema. */
const storedForm = (text: string): Record<string, unknown> => {
  const own = envelopedSchema(text);
  return isRecord(own) ? { ...own } : formOf(descriptorFromText(text));
};

/**
 * What a call of `input` (`workflowActionInputSchema`) takes and answers:
 * of the very contract a definition names, whatever its app offers now, or
 * of an App's function as its current version has it.
 */
export const workflowActionInput = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<WorkflowActionInput> => {
  requireBuilder(by);
  const call = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowActionInputSchema,
    input
  );
  if ("app" in call) {
    const functions = await callableFunctionsOf(env, by, call.app);
    const found = functions.get(call.function);
    if (found === undefined) {
      throw unavailable();
    }
    return {
      input: formOf(found.args),
      output: found.returns === null ? null : formOf(found.returns),
      readOnly: found.kind === "query",
    };
  }
  const contracts = await resolveCatalogKeys(env, [call.contract]);
  const contract = contracts.get(call.contract)?.contract;
  if (contract?.kind === "files") {
    const action = filesActions.find((each) => each === call.action);
    if (action === undefined) {
      throw unavailable();
    }
    return filesActionSchemas(action);
  }
  const operations = contract?.operations ?? {};
  const operation = Object.hasOwn(operations, call.action)
    ? operations[call.action]
    : undefined;
  if (operation === undefined) {
    throw unavailable();
  }
  return {
    input: storedForm(operation.input),
    output: storedForm(operation.output),
    readOnly: operation.readOnly ?? false,
    ...(operation.answersFile === true ? { answersFile: true as const } : {}),
    ...(operation.takesFiles === true ? { takesFiles: true as const } : {}),
  };
};

/** What App `app` lets a workflow of `by`'s call, by path. */
export const workflowAppFunctions = async (
  env: Env,
  by: Acting,
  app: string
): Promise<WorkflowAppFunction[]> => {
  requireBuilder(by);
  const functions = await callableFunctionsOf(env, by, app);
  return [...functions]
    .map(([id, { path, kind }]) => ({
      function: id,
      path,
      readOnly: kind === "query",
    }))
    .toSorted((one, other) => one.path.localeCompare(other.path));
};
