import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import {
  brainExportErrors,
  brainStoreErrors,
} from "@grasp-os/shared/brain-exports";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { boundedText, jsonOf } from "@grasp-os/shared/request-body";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { appendAuditEvent } from "../audit-outbox.ts";
import { organizationId } from "../auth/auth.ts";
import { identify } from "../auth/identity.ts";
import { errorResponse } from "../errors.ts";
import { isOwnOrigin } from "../own-origin.ts";
import { routeMember } from "../staff-audit.ts";
import {
  brainExportFile,
  brainExportStatus,
  brainRestoreStatus,
  ownBrainExport,
  ownBrainExportFile,
  startBrainExport,
  startBrainRestore,
  startOwnBrainExport,
} from "./index.ts";
import { installShippedSkills } from "./skill-selection.ts";

// Exports of the Brain and their restore, over core's own site (GRA-1755):
// a signed-in person's request from core's own pages, never another site's,
// and every file an attachment never cached.
//
// - `POST /api/brain/exports`: starts an export of the company's Brain,
//   for an admin.
// - `GET /api/brain/exports?id=`: where it is, with its files once done;
//   `&file=` downloads one. For an admin.
// - `POST /api/brain/restore` `{ exportId }` and `GET ?id=`: an admin's
//   restore of the company's export into a shared store that holds nothing.
// - `POST /api/brain/own-export`, `GET` and `GET ?id=&file=` (GRA-1839): a
//   signed-in person's own export, of what only they may read: started,
//   followed and downloaded by that person alone, whoever they are in the
//   company. No request names a person: it is the session's, so nobody
//   else, an admin or staff among them, reaches it. Audited on the
//   person, as their own.
//
// Each start is in the audit log before it applies, with its outcome after;
// each download before its file is answered. Events name the export's
// random id and the kind of file: no content, key or name.

/** Requests a page of core's own site sends: never another site. */
const sameSiteFetches = new Set(["same-origin", "none"]);

/** The most bytes a restore's body takes. */
const bodyMaxBytes = 1024;

const readSchema = z.strictObject({
  id: z.uuid(),
  // Checked by the Brain's one rule of an export's file names
  // (`brainExportFile`): a name it doesn't take is not found.
  file: z.string().min(1).max(64).optional(),
});

/** A file of a person's own export: a download. Without a query, where it is. */
const ownReadSchema = readSchema.required({ file: true });

const restoreSchema = z.strictObject({ exportId: z.uuid() });

const restoreReadSchema = z.strictObject({ id: z.uuid() });

const organization = { type: "organization", id: organizationId } as const;

const notFound = (requestId: string): Response =>
  errorResponse(404, requestErrors.create("request.not_found"), requestId);

/**
 * `respond`, a store whose storage Grasp must repair first
 * (`brain.store_unsupported`) answered as a conflict: the state the Brain
 * is in, which nothing about the request changes. A start's answer is in
 * the audit log as failed first, as any other failure's.
 */
const unlessUnsupported = async (
  requestId: string,
  respond: () => Promise<Response>
): Promise<Response> => {
  try {
    return await respond();
  } catch (error) {
    if (brainStoreErrors.codeOf(error) === "brain.store_unsupported") {
      return errorResponse(
        409,
        brainStoreErrors.create("brain.store_unsupported"),
        requestId
      );
    }
    throw error;
  }
};

const answer = (body: unknown): Response =>
  Response.json(body, { headers: { "cache-control": "no-store" } });

/**
 * Whether `request` comes from core's own site. The session cookie is
 * `SameSite=Lax`, so another site's link or form sends it: a request the
 * browser marks as another site's (`Sec-Fetch-Site`) is refused. A start
 * or a restore must also carry core's own `Origin` (`isOwnOrigin`), as
 * every route that changes something does: a browser sends it with every
 * `POST`, where `Sec-Fetch-Site` may be missing, and a page of another
 * site, a sibling under the same domain among them, can't forge it. A
 * download is a plain link the person opens, which sends no `Origin`.
 */
const fromOwnSite = (request: Request, env: Env): boolean => {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && !sameSiteFetches.has(fetchSite)) {
    return false;
  }
  return request.method === "GET" || isOwnOrigin(request, env);
};

/**
 * The signed-in person behind a request from core's own site to `route`,
 * on record if they are staff, or the response that refuses it.
 */
const personOf = async (
  request: Request,
  env: Env,
  requestId: string,
  route: string
): Promise<Identity | Response> => {
  if (!fromOwnSite(request, env)) {
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    route
  );
  return (
    person ??
    errorResponse(401, authErrors.create("auth.unauthenticated"), requestId)
  );
};

/** The query of `request` as `schema` reads it, or undefined. */
const queryOf = <T>(request: Request, schema: z.ZodType<T>): T | undefined => {
  const parsed = schema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  return parsed.success ? parsed.data : undefined;
};

/**
 * An audit entry of `person`'s, on the organization, or on themselves for
 * what is theirs alone (their own export).
 */
const entryOf = (
  person: Identity,
  action: string,
  requestId: string,
  detail: Record<string, AuditDetailValue>,
  target: { type: string; id: string } = organization
) => ({
  actor: actorOf(person),
  action,
  target,
  requestId,
  detail,
});

/**
 * `run`, asked and answered in the audit log: the ask before it applies
 * (a log that can't take it applies nothing), its outcome after, a failure
 * among them, which goes on as any other error.
 */
const audited = async <T>(
  env: Env,
  entry: (
    action: string,
    outcome?: string,
    value?: T
  ) => ReturnType<typeof entryOf>,
  run: () => Promise<T>
): Promise<T> => {
  await appendAuditEvent(env, entry("asked"));
  let value: T;
  try {
    value = await run();
  } catch (error) {
    await appendAuditEvent(env, entry("answered", "failed"));
    throw error;
  }
  await appendAuditEvent(env, entry("answered", "started", value));
  return value;
};

/** The headers of export file `file`, saved as `name` and it: an attachment never cached. */
const fileHeaders = (name: string, file: string): HeadersInit => ({
  "content-type":
    file === "manifest.json" ? "application/json" : "application/x-ndjson",
  "content-disposition": `attachment; filename="${name}-${file}"`,
  "cache-control": "no-store",
});

/** Starts an export of the company's Brain, for an admin. */
const startExport = async (
  env: Env,
  person: Identity,
  requestId: string
): Promise<Response> => {
  let started: Awaited<ReturnType<typeof startBrainExport>>;
  try {
    started = await audited(
      env,
      (step, outcome, answered) =>
        entryOf(person, `brain.export.${step}`, requestId, {
          ...(outcome === undefined ? {} : { outcome }),
          // The new export's random id, once it is started.
          ...(answered === undefined ? {} : { exportId: answered.id }),
        }),
      async () => await startBrainExport(env)
    );
  } catch (error) {
    // Refused for the state the Brain is in: a conflict.
    if (brainExportErrors.codeOf(error) === "brain.export_refused") {
      return errorResponse(
        409,
        brainExportErrors.create("brain.export_refused"),
        requestId
      );
    }
    throw error;
  }
  return answer(started);
};

/** Where an export is, or one of its files. */
const readExport = async (
  request: Request,
  env: Env,
  person: Identity,
  requestId: string
): Promise<Response> => {
  const asked = queryOf(request, readSchema);
  if (asked === undefined) {
    return notFound(requestId);
  }
  if (asked.file === undefined) {
    const status = await brainExportStatus(env, { id: asked.id });
    return status === null ? notFound(requestId) : answer(status);
  }
  const { file } = asked;
  const body = await brainExportFile(env, { id: asked.id, file });
  if (body === null) {
    return notFound(requestId);
  }
  // On record before the file is answered; a log that can't take it
  // answers nothing.
  await appendAuditEvent(
    env,
    entryOf(person, "brain.export.downloaded", requestId, {
      exportId: asked.id,
      file: file === "manifest.json" ? "manifest" : "part",
    })
  );
  return new Response(body, {
    headers: fileHeaders(`brain-${asked.id}`, file),
  });
};

/**
 * Exports of the Brain: started with `POST`, followed and downloaded with
 * `GET` (above). Anything else is a path core doesn't serve.
 */
export const brainExportsResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "POST") {
    return notFound(requestId);
  }
  const person = await personOf(request, env, requestId, "brain.exports");
  if (person instanceof Response) {
    return person;
  }
  if (!isAdmin(person.role)) {
    return errorResponse(403, roleErrors.create("role.forbidden"), requestId);
  }
  return await unlessUnsupported(requestId, async () =>
    request.method === "POST"
      ? await startExport(env, person, requestId)
      : await readExport(request, env, person, requestId)
  );
};

/** A person's own export, started, followed or downloaded (below). */
const ownExportAnswer = async (
  request: Request,
  env: Env,
  person: Identity,
  requestId: string
): Promise<Response> => {
  const { userId } = person;
  const self = { type: "person", id: userId };
  if (request.method === "POST") {
    const started = await audited(
      env,
      (step, outcome, answered) =>
        entryOf(
          person,
          `brain.export.${step}`,
          requestId,
          {
            scope: "own",
            ...(outcome === undefined ? {} : { outcome }),
            ...(answered === undefined ? {} : { exportId: answered.id }),
          },
          self
        ),
      async () => await startOwnBrainExport(env, userId)
    );
    return answer(started);
  }
  if (new URL(request.url).search === "") {
    return answer({ export: await ownBrainExport(env, userId) });
  }
  const asked = queryOf(request, ownReadSchema);
  if (asked === undefined) {
    return notFound(requestId);
  }
  const { id, file } = asked;
  const body = await ownBrainExportFile(env, userId, { id, file });
  if (body === null) {
    return notFound(requestId);
  }
  // On record before the file is answered; a log that can't take it
  // answers nothing.
  await appendAuditEvent(
    env,
    entryOf(
      person,
      "brain.export.downloaded",
      requestId,
      {
        scope: "own",
        exportId: id,
        file: file === "manifest.json" ? "manifest" : "part",
      },
      self
    )
  );
  return new Response(body, { headers: fileHeaders(`brain-own-${id}`, file) });
};

/**
 * A person's own export (above): started with `POST`, where it is with
 * `GET`, a file with `GET ?id=&file=`. Only ever the signed-in person's
 * own: what isn't theirs, or isn't done, answers as not found.
 */
export const brainOwnExportResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "POST") {
    return notFound(requestId);
  }
  const person = await personOf(request, env, requestId, "brain.own_export");
  if (person instanceof Response) {
    return person;
  }
  return await unlessUnsupported(
    requestId,
    async () => await ownExportAnswer(request, env, person, requestId)
  );
};

/** An admin's restore of the company's export started (below). */
const startRestore = async (
  request: Request,
  env: Env,
  person: Identity,
  requestId: string
): Promise<Response> => {
  const text = await boundedText(request.body, bodyMaxBytes);
  if (text === undefined) {
    return errorResponse(
      413,
      requestErrors.create("request.too_large"),
      requestId
    );
  }
  const parsed = restoreSchema.safeParse(jsonOf(text));
  if (!parsed.success) {
    return notFound(requestId);
  }
  const asked = parsed.data;
  try {
    const status = await audited(
      env,
      (step, outcome) =>
        entryOf(person, `brain.restore.${step}`, requestId, {
          exportId: asked.exportId,
          ...(outcome === undefined ? {} : { outcome }),
        }),
      // Grasp's own skills first, once the Brain says the restore may
      // start, whatever the release's install recorded: a restore never
      // writes them (no export holds them) and adds nothing while it runs,
      // so what is installed now is there when it is done, also in a store
      // whose storage was lost after the release installed them.
      // An install that didn't write every skill fails the preparation:
      // the restore doesn't start, and the admin is told to try again.
      async () =>
        await startBrainRestore(
          env,
          asked.exportId,
          async () => await installShippedSkills(env)
        )
    );
    return answer(status);
  } catch (error) {
    // Refused for the state the Brain is in, not for the request (the
    // skills' install meeting a restore that began meanwhile among it): a
    // conflict, its answer in the audit log as failed.
    const code = brainExportErrors.codeOf(error);
    if (code === "brain.restore_refused" || code === "brain.restoring") {
      return errorResponse(409, brainExportErrors.create(code), requestId);
    }
    // Grasp's own skills not all installed: nothing started, to try again.
    if (code === "brain.restore_unprepared") {
      return errorResponse(503, brainExportErrors.create(code), requestId);
    }
    throw error;
  }
};

/**
 * An admin's restore of the company's export: started with `POST`,
 * followed with `GET` (above). Never a member's.
 */
export const brainRestoreResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "POST") {
    return notFound(requestId);
  }
  const person = await personOf(request, env, requestId, "brain.restore");
  if (person instanceof Response) {
    return person;
  }
  if (!isAdmin(person.role)) {
    return errorResponse(403, roleErrors.create("role.forbidden"), requestId);
  }
  if (request.method === "GET") {
    const asked = queryOf(request, restoreReadSchema);
    return await unlessUnsupported(requestId, async () => {
      const status =
        asked === undefined ? null : await brainRestoreStatus(env, asked.id);
      return status === null ? notFound(requestId) : answer(status);
    });
  }
  return await unlessUnsupported(
    requestId,
    async () => await startRestore(request, env, person, requestId)
  );
};
