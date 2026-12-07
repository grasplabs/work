import { checkFixtureCases } from "@grasp-os/compiler/fixtures";
import type { ReplayCall } from "@grasp-os/compiler/fixtures";
import {
  connectorIsolateRequests,
  fixturesSchema,
} from "@grasp-os/runtime/connector";
import type {
  ConnectorManifest,
  Exchange,
  Fixtures,
} from "@grasp-os/runtime/connector";
import {
  connectionErrors,
  connectorFixturesMaxBytes,
  connectorReplayMaxCalls,
  replayConnectorDraftSchema,
} from "@grasp-os/shared/connect";
import type { ReplayedConnectorDraft } from "@grasp-os/shared/connect";
import { issuesOf } from "@grasp-os/shared/errors";
import { canBuild, roleErrors } from "@grasp-os/shared/roles";
import { exports, WorkerEntrypoint } from "cloudflare:workers";

import {
  clientConnectorsRun,
  draftManifestOrIssues,
} from "./client-connectors.ts";
import type { ListedName } from "./client-connectors.ts";
import { connectorEndpoint, loadConnector } from "./connector-isolate.ts";
import { egressAllows, refuse } from "./egress.ts";
import { mcpServer } from "./mcp.ts";
import { seenBy, vendorNamed } from "./recorded-vendor.ts";

// A client connector's draft, replayed against its recorded fixtures
// (GRA-1378): what core asks before it seals a draft, which it does only
// once every case passes and the draft is "Recorded" (every tool it
// declares has a case, one of them paged and one ending in an error).
// The replay is the one the build holds a release's connector to
// (@grasp-os/compiler/fixtures `checkFixtureCases`, with the runtime's
// `fixtureVendor` as the vendor); here each call runs in a Loader isolate
// as an approved version's does (connector-isolate.ts `loadConnector`).
// Core passes the code and the fixtures; connect keeps neither.
//
// Threat model, and what holds each:
// - The draft's code reaching the network during its replay, by `fetch`,
//   a redirect it follows, the Cache API or anything else that goes out:
//   its isolate's one way out is `ReplayEgress`, which lets through only
//   what connect's egress would for the tool called (`egressAllows`), and
//   only to the call's own vendor, an isolate that answers from that
//   call's recordings and reaches nothing (recorded-vendor.ts). Anything
//   else is refused or answered "Not recorded", and the case fails.
// - A draft reaching a credential: a replay is of no connection, so its
//   egress has no credential to add, and reads none; its isolate's env is
//   empty, as an approved version's is. Fixtures keep no request headers
//   and no answer header but the few a connector reads to page and wait
//   (the fixtures' schema), so none hands the code a header's secret.
// - A fixture that carries a credential: replayed, it reaches only the
//   draft's code, which can send nothing anywhere, and comes back only to
//   core, in what a case answered. Connect doesn't look for the
//   deployment's own credentials in it: whether one is there would be an
//   answer to a builder guessing at another connection's key.
// - A draft reading another draft's fixtures, or another replay's: each
//   call's recordings are held by that call's own vendor isolate, named
//   for it with a fresh UUID in its egress's props, which its code can't
//   read or name; nothing of a replay is stored.
// - One call's code keeping state for the next, so a later case passes on
//   what an earlier one saw: a fresh isolate per call.
// - A flood of cases or huge fixtures: fixtures over
//   `connectorFixturesMaxBytes` or of more than `connectorReplayMaxCalls`
//   calls are refused before any code runs, as is a call recorded with
//   more requests than an isolate may send (`connectorIsolateRequests`);
//   calls run one at a time, each in an isolate with an approved version's
//   CPU and subrequest limits, within connect's time for a call.
// - Code that stalls connect where those limits aren't enforced: replayed
//   only where client connectors run (`clientConnectorsRun`), as their
//   code is read only there.

/** A replayed call's egress, as connect sets it for one call. */
interface ReplayProps {
  /** The call's vendor's name, and its recordings (recorded-vendor.ts). */
  vendor: string;
  exchanges: readonly Exchange[];
  /** The draft's ID, for the log. */
  connector: string;
  hosts: readonly string[];
  /** The requests the called tool declares. */
  routes: ConnectorManifest["actions"][string]["routes"];
}

/**
 * A replayed call's isolate's only way out: a request its tool's routes
 * allow, answered by the call's own vendor, never sent on; connect's
 * egress's refusal for any other. Without props (another Worker naming
 * this entrypoint), it answers nothing.
 */
export class ReplayEgress extends WorkerEntrypoint<Env, ReplayProps> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const props: Partial<ReplayProps> | undefined = this.ctx.props;
    const { vendor, exchanges, connector, hosts, routes } = props ?? {};
    if (
      vendor === undefined ||
      exchanges === undefined ||
      connector === undefined ||
      hosts === undefined ||
      routes === undefined
    ) {
      return refuse(
        { connector: "unknown", hosts: [] },
        "no_call",
        url,
        request.method
      );
    }
    const call = {
      hosts: [...hosts],
      connectionHosts: {},
      routes: [...routes],
      values: {},
    };
    if (!egressAllows(call, request.method, url)) {
      return refuse({ connector, hosts }, "route", url, request.method);
    }
    return await vendorNamed(this.env.LOADER, vendor, exchanges).fetch(request);
  }
}

/** A refusal of what can't be replayed, saying why. */
const invalid = (issues: string[]): Error =>
  connectionErrors.create("connection.invalid", { issues });

/** `value` as JSON, or undefined for a value JSON can't hold (a cycle). */
const jsonOf = (value: unknown): string | undefined => {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
};

/** What keeps fixtures from being replayed at all: none when nothing. */
const fixturesIssues = (fixtures: Fixtures): string[] => {
  const calls = fixtures.cases.flatMap((each) => each.calls);
  return [
    calls.length > connectorReplayMaxCalls &&
      `fixtures.cases: The fixtures record ${calls.length} calls, and a replay makes at most ${connectorReplayMaxCalls}. Record fewer cases or pages.`,
    calls.some(
      ({ exchanges }) => exchanges.length > connectorIsolateRequests
    ) &&
      `fixtures.cases: A call is recorded sending more than the ${connectorIsolateRequests} requests a call may send. Record it with arguments that need fewer.`,
  ].filter((issue) => issue !== false);
};

/** What keeps a draft whose every case passes from "Recorded". */
const missingOf = (
  manifest: ConnectorManifest,
  fixtures: Fixtures
): string[] => [
  ...Object.keys(manifest.actions).flatMap((tool) =>
    fixtures.cases.some((each) => each.tool === tool)
      ? []
      : [`${JSON.stringify(tool)}: No case replays this tool. Record one.`]
  ),
  ...(fixtures.cases.some(({ cursor }) => cursor !== undefined)
    ? []
    : ["No case pages. Record one of a tool that lists more than a page."]),
  ...(fixtures.cases.some(({ error }) => error !== undefined)
    ? []
    : ["No case ends in an error. Record one the vendor refuses."]),
];

/**
 * Calls `tool` of `code` once, in a fresh isolate as an approved version
 * runs, through connect's MCP client, its vendor answering only as
 * `exchanges` say.
 */
const replayIn =
  (env: Env, manifest: ConnectorManifest, code: string): ReplayCall =>
  async (tool, args, exchanges) => {
    const vendor = `replay-vendor:${crypto.randomUUID()}`;
    const entrypoint = loadConnector(
      env.LOADER,
      code,
      exports.ReplayEgress({
        props: {
          vendor,
          exchanges,
          connector: manifest.name,
          hosts: manifest.hosts,
          routes: manifest.actions[tool]?.routes ?? [],
        },
      })
    ).getEntrypoint();
    const server = mcpServer(
      connectorEndpoint,
      async (request) => await entrypoint.fetch(request)
    );
    let answer: unknown;
    try {
      answer = {
        result: await server.send("tools/call", {
          name: tool,
          arguments: args,
        }),
      };
    } catch (error) {
      answer = {
        error: {
          message: `it didn't answer: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
    await server.close();
    return { answer, ...(await seenBy(env.LOADER, vendor, exchanges)) };
  };

/**
 * Replays client connector draft `request` names against its fixtures,
 * for a builder or an admin (`ConnectApi.replayConnectorDraft`), its
 * title judged against what `listed` gives (`draftManifestOrIssues`).
 */
export const replayConnectorDraft = async (
  env: Env,
  request: unknown,
  listed: () => Promise<readonly ListedName[]>
): Promise<ReplayedConnectorDraft> => {
  const { person, id, code, fixtures } = connectionErrors.parse(
    "connection.invalid",
    replayConnectorDraftSchema,
    request
  );
  if (!canBuild(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  if (!clientConnectorsRun(env)) {
    throw connectionErrors.create("connection.client_connectors_unavailable");
  }
  // Measured before anything reads them further.
  const text = jsonOf(fixtures);
  if (text === undefined) {
    throw invalid(["fixtures: The fixtures aren't JSON. Record them again."]);
  }
  if (new TextEncoder().encode(text).byteLength > connectorFixturesMaxBytes) {
    throw invalid([
      `fixtures: The fixtures are over ${connectorFixturesMaxBytes / 1024 / 1024} MiB. Record fewer or smaller answers.`,
    ]);
  }
  const parsed = fixturesSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw invalid(issuesOf(parsed.error, "fixtures"));
  }
  const tooMany = fixturesIssues(parsed.data);
  if (tooMany.length > 0) {
    throw invalid(tooMany);
  }
  const read = await draftManifestOrIssues(env, id, code, listed);
  if ("issues" in read) {
    throw invalid(read.issues);
  }
  const replayed = await checkFixtureCases(
    parsed.data,
    replayIn(env, read.manifest, code)
  );
  const cases = replayed.map(({ tool, problems }) => ({
    tool,
    passed: problems.length === 0,
    problems,
  }));
  const missing = missingOf(read.manifest, parsed.data);
  return {
    recorded: missing.length === 0 && cases.every(({ passed }) => passed),
    cases,
    missing,
  };
};
