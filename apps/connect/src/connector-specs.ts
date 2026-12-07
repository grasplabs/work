import {
  connectionErrors,
  connectorSpecMaxBytes,
  fetchConnectorSpecSchema,
} from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  FetchedConnectorSpec,
} from "@grasp-os/shared/connect";
import { canBuild, roleErrors } from "@grasp-os/shared/roles";

import { recordEvents } from "./audit.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import { isPublicName } from "./mcp-discovery.ts";

// A spec fetched by its address for core, which generates a client
// connector's draft from it (`ConnectApi.fetchConnectorSpec`): every
// external call of a deployment goes through connect, and this one goes
// out as a connector made from a URL reaches its server.
//
// Threat model, and what holds each:
// - Who may make connect fetch: a builder or an admin, as only they draft
//   connectors; anyone else is refused before anything is sent, and the
//   refusal recorded.
// - Reaching inside a network (SSRF), by an address or an internal name:
//   the rule a connector added by URL is held to (mcp-discovery.ts
//   `isPublicName`): a name, not an IP address in any spelling, every
//   address of which is public, as DNS answers now. What keeps the request
//   itself on the public internet, past a name rebound after the lookup,
//   is the network it goes out through: on Cloudflare the platform's
//   egress, on-prem connect's own outbound network, which allows only
//   public addresses.
// - A redirect to somewhere the lookup didn't vouch for: never followed
//   (`redirect: "manual"`), as no request to a connector added by URL is;
//   a 3xx is refused, and the person enters the address it leads to.
// - A credential sent, or one in the clear: https only; an address with a
//   user name or password in it is refused, and nothing of connect's goes
//   with the request.
// - A slow or endless body: the whole fetch, the body read to its end
//   included, has `specFetchTimeoutMs`, and the body is read only up to
//   `connectorSpecMaxBytes`, counted as it arrives, then dropped; a larger
//   `content-length` is refused before the body is read, and a smaller one
//   changes nothing.
// - A body that fills connect's memory (128 MB): it is decoded as it
//   arrives, so only its text is kept, never its bytes beside it, and the
//   limit keeps the text within what an RPC answer carries. How much a
//   fetch holds at its peak on Cloudflare is not measured yet.
// - Any port: allowed, as specs are served on other ports too; each
//   fetch's record names its host with its port, and the request reaches
//   only public addresses whatever its port.
// - Checking drafts (client-connectors.ts `checkConnectorDraft`) records
//   nothing and isn't counted, as a check runs on every edit; each check is
//   bounded by the code's size limit and its isolate's CPU limit.
// - Content that isn't a spec (an HTML sign-in or error page, an image):
//   refused unless it is served as JSON, YAML or plain text (or as bytes
//   of no stated type), and unless it reads as UTF-8.
// - A fetch an auditor can't see, or a log holding a URL's secrets: each
//   fetch, done or refused, is recorded once, with the address's host
//   (and port) alone, never its path or query, which can carry a token. A
//   fetch is recorded as done only once its whole text is read and fits
//   an RPC answer: nothing is recorded done that connect can't answer.

/** How long one fetch of a spec may take, its whole body included. */
export const specFetchTimeoutMs = 30_000;

/** The media types a spec may be served as (`+json` and `+yaml` beside). */
const specTypes: ReadonlySet<string> = new Set([
  "application/json",
  "application/yaml",
  "application/x-yaml",
  "text/yaml",
  "text/x-yaml",
  "text/plain",
  "application/octet-stream",
]);

/** Whether `header`, a `content-type`, may be a spec's: none says nothing. */
const isSpecType = (header: string | null): boolean => {
  if (header === null) {
    return true;
  }
  // A media type's essence: its type and subtype, before any parameter.
  const type = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    specTypes.has(type) || type.endsWith("+json") || type.endsWith("+yaml")
  );
};

/** Why a spec wasn't fetched (`connection.spec_unavailable`'s `reason`). */
type Unavailable =
  | "unreachable"
  | "timeout"
  | "redirect"
  | "status"
  | "content_type"
  | "too_large"
  | "unreadable";

/** A refusal saying why a spec wasn't fetched. */
class SpecUnavailableError extends Error {
  override readonly name = "SpecUnavailableError";
  readonly reason: Unavailable;

  constructor(reason: Unavailable) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * `chunk` decoded by `decoder`, a stream's next bytes, or with none the
 * end of the stream, where a character cut short is an error; refused
 * (`unreadable`) where the bytes aren't UTF-8.
 */
const decodedBy = (decoder: TextDecoder, chunk?: Uint8Array): string => {
  try {
    return chunk === undefined
      ? decoder.decode()
      : decoder.decode(chunk, { stream: true });
  } catch {
    throw new SpecUnavailableError("unreadable");
  }
};

/**
 * `response`'s body as text, and its size in bytes: decoded as it
 * arrives, each chunk let go once decoded, so no copy of its bytes is
 * kept beside the text. Read only up to `connectorSpecMaxBytes`, counted
 * as the bytes arrive, whatever its `content-length` says: refused
 * (`too_large`) past it, the rest dropped unread; refused (`unreadable`)
 * where it isn't UTF-8 to its end.
 */
const textOf = async (
  response: Response
): Promise<{ text: string; bytes: number }> => {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > connectorSpecMaxBytes) {
    await response.body?.cancel();
    throw new SpecUnavailableError("too_large");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
    response.body?.getReader();
  let text = "";
  let bytes = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
    const chunk = await reader?.read();
    if (chunk === undefined || chunk.done) {
      break;
    }
    bytes += chunk.value.byteLength;
    if (bytes > connectorSpecMaxBytes) {
      // oxlint-disable-next-line no-await-in-loop -- once, as it ends
      await reader?.cancel();
      throw new SpecUnavailableError("too_large");
    }
    try {
      text += decodedBy(decoder, chunk.value);
    } catch (error) {
      // oxlint-disable-next-line no-await-in-loop -- once, as it ends
      await reader?.cancel();
      throw error;
    }
  }
  return { text: text + decodedBy(decoder), bytes };
};

/** The spec at `url`, fetched within `specFetchTimeoutMs`, and its size. */
const specAt = async (
  url: URL
): Promise<{ spec: FetchedConnectorSpec; bytes: number }> => {
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, specFetchTimeoutMs);
  try {
    const response = await fetch(url, {
      headers: {
        accept:
          "application/json, application/yaml, text/yaml, text/plain;q=0.5",
      },
      redirect: "manual",
      signal: deadline.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new SpecUnavailableError("redirect");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SpecUnavailableError("status");
    }
    const contentType = response.headers.get("content-type");
    if (!isSpecType(contentType)) {
      await response.body?.cancel();
      throw new SpecUnavailableError("content_type");
    }
    const { text, bytes } = await textOf(response);
    return { spec: { text, contentType }, bytes };
  } catch (error) {
    if (error instanceof SpecUnavailableError) {
      throw error;
    }
    throw new SpecUnavailableError(
      deadline.signal.aborted ? "timeout" : "unreachable"
    );
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Records `person`'s refused fetch from `host`, with `detail`, and throws
 * `refusal`.
 */
const refuse = async (
  env: Env,
  person: ConnectionPerson,
  host: string,
  refusal: Error & { code: string },
  detail: Record<string, string> = {}
): Promise<never> => {
  await auditRefusal(env, person, "connector.spec.fetched", {
    host,
    ...detail,
    outcome: "refused",
    reason: refusal.code,
  });
  throw refusal;
};

/**
 * Fetches the spec at the address `request` names, for a builder or an
 * admin (`ConnectApi.fetchConnectorSpec`), as the threat model above
 * holds it; recorded once, with its host.
 */
export const fetchConnectorSpec = async (
  env: Env,
  request: unknown
): Promise<FetchedConnectorSpec> => {
  const { person, url: address } = connectionErrors.parse(
    "connection.invalid",
    fetchConnectorSpecSchema,
    request
  );
  const url = new URL(address);
  if (!canBuild(person.role)) {
    return await refuse(
      env,
      person,
      url.host,
      roleErrors.create("role.forbidden")
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    !(await isPublicName(url))
  ) {
    return await refuse(
      env,
      person,
      url.host,
      connectionErrors.create("connection.spec_address_refused")
    );
  }
  let fetched: Awaited<ReturnType<typeof specAt>>;
  try {
    fetched = await specAt(url);
  } catch (error) {
    if (!(error instanceof SpecUnavailableError)) {
      throw error;
    }
    return await refuse(
      env,
      person,
      url.host,
      connectionErrors.create("connection.spec_unavailable", {
        reason: error.reason,
      }),
      { unavailable: error.reason }
    );
  }
  await recordEvents(env, [
    connectionEvent(person, "connector.spec.fetched", undefined, {
      host: url.host,
      outcome: "ok",
      bytes: fetched.bytes,
    }),
  ]);
  return fetched.spec;
};
