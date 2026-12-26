import type {
  ClientConnector,
  ClientConnectorFromSpec,
  ClientConnectorFromSpecAnswer,
  ClientConnectorsApi,
} from "@grasp-os/shared/client-connectors";

import {
  createClientConnector,
  createClientConnectorFromSpec,
  deleteClientConnector,
  listClientConnectors,
  readClientConnector,
} from "./client-connectors.ts";
import { CoreRpcTarget } from "./rpc/rpc-target.ts";
import { withPerson } from "./rpc/session-check.ts";
import type { SessionCheck } from "./rpc/session-check.ts";

// The company's own connectors over `/rpc` (`session.clientConnectors`),
// for a member on their own session. Who they are comes from the session,
// never from what they send; client-connectors.ts holds every rule. Their
// drafts are read, written and checked through `drafts`.

export class ClientConnectorsRpc
  extends CoreRpcTarget
  implements ClientConnectorsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<ClientConnector[]> {
    return await withPerson(
      this.#check,
      async (by) => await listClientConnectors(this.#env, by)
    );
  }

  async get(connector: string): Promise<ClientConnector> {
    return await withPerson(
      this.#check,
      async (by) => await readClientConnector(this.#env, by, connector)
    );
  }

  async create(title: string): Promise<ClientConnector> {
    return await withPerson(
      this.#check,
      async (by) => await createClientConnector(this.#env, by, title)
    );
  }

  async createFromSpec(
    request: ClientConnectorFromSpec
  ): Promise<ClientConnectorFromSpecAnswer> {
    return await withPerson(
      this.#check,
      async (by) => await createClientConnectorFromSpec(this.#env, by, request)
    );
  }

  async delete(connector: string): Promise<void> {
    await withPerson(this.#check, async (by) => {
      await deleteClientConnector(this.#env, by, connector);
    });
  }
}
