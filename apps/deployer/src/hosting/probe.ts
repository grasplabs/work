/**
 * Provisioning's probe (spec 40.2 step 7): the admin asks core, signed,
 * whether it runs as the client it was deployed for, the release it was
 * deployed with on the release's schema, whether each private binding the
 * release gives it and connect answers, and arms core's and connect's
 * durable clocks (core's src/provision-probe.ts). What it finds either
 * checks out or names the first thing that doesn't, as a code; the
 * hostname stays unpublished until it checks out.
 */
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import {
  connectVersionPath,
  connectVersionPurpose,
  provisionProbePath,
  provisionProbePurpose,
  provisionProbeSchema,
} from "@grasp-os/shared/provision-probe";
import type {
  ClockRegistration,
  ProvisionProbe,
} from "@grasp-os/shared/provision-probe";
import type { ReleaseManifest, WorkerEntry } from "@grasp-os/shared/release";
import { installMismatch } from "@grasp-os/shared/release-apply";
import { routerSecretHeader } from "@grasp-os/shared/router";
import { z } from "zod";

const encoder = new TextEncoder();

/** How the admin reaches a client's core for the probe. */
export interface ProbeRequest {
  origin: string;
  routerSecret: string;
  /** The client's core auth secret, the signing key's source. */
  authSecret: string;
  fetch: typeof fetch;
  /** How long the probe may take, its body included. */
  timeoutMs: number;
}

/**
 * What core at `origin` answers at `path` to a request the admin signs
 * with the key `purpose` derives from `authSecret` (the probe's request,
 * `sentAt` alone), checked against `schema`; undefined when it doesn't
 * answer, answers otherwise, or takes longer than `timeoutMs`.
 */
const askSigned = async <T>(
  {
    origin,
    routerSecret,
    authSecret,
    fetch: fetchCore,
    timeoutMs,
  }: ProbeRequest,
  {
    path,
    purpose,
    schema,
  }: { path: string; purpose: string; schema: z.ZodType<T> }
): Promise<T | undefined> => {
  const body = JSON.stringify({ sentAt: new Date().toISOString() });
  const key = await hkdfHmacKey(authSecret, purpose, ["sign"]);
  const signature = toHex(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)))
  );
  const limit = deadline(timeoutMs);
  try {
    const answer = async (): Promise<unknown> => {
      const response = await fetchCore(`${origin}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [routerSecretHeader]: routerSecret,
          [platformUpdateSignatureHeader]: signature,
        },
        body,
        redirect: "manual",
        signal: limit.signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      return await response.json();
    };
    const parsed = schema.safeParse(
      await Promise.race([answer(), whenAborted(limit.signal)])
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  } finally {
    limit.clear();
  }
};

/**
 * What core at `origin` answers the admin's signed probe with;
 * undefined when it doesn't answer, answers anything but a probe (as a
 * core from before the probe does), or takes longer than `timeoutMs`.
 */
export const probeCore = async (
  request: ProbeRequest
): Promise<ProvisionProbe | undefined> =>
  await askSigned(request, {
    path: provisionProbePath,
    purpose: provisionProbePurpose,
    schema: provisionProbeSchema,
  });

const connectVersionSchema = z.object({
  ok: z.literal(true),
  version: z.string().min(1),
});

/**
 * The version core at `origin` names for its connect, to the admin's
 * signed request (@grasp-os/shared/provision-probe `connectVersionPath`);
 * undefined when it names none, doesn't answer, or takes longer than
 * `timeoutMs`.
 */
export const connectVersionOf = async (
  request: ProbeRequest
): Promise<string | undefined> => {
  const answered = await askSigned(request, {
    path: connectVersionPath,
    purpose: connectVersionPurpose,
    schema: connectVersionSchema,
  });
  return answered?.version;
};

/**
 * The binding kinds that are the client's own, which the probe asks, each
 * as a person calls it: its databases, buckets and Durable Object
 * namespaces, the sandbox it runs App code in (the Worker Loader), and
 * connect, its other Worker.
 */
const privateBindingWords: Readonly<Record<string, string>> = {
  d1: "database",
  r2_bucket: "file storage",
  durable_object_namespace: "data storage",
  worker_loader: "App sandbox",
  service: "service",
};

/** A private binding the probe asks for, by its name in the probe's answer, and what a person calls it. */
export interface PrivateBinding {
  name: string;
  words: string;
}

const privateOf = (
  worker: WorkerEntry,
  prefix: string,
  owner: string
): PrivateBinding[] =>
  worker.bindings.flatMap(({ type, name }) => {
    const kind = privateBindingWords[type];
    return kind === undefined
      ? []
      : [{ name: `${prefix}${name}`, words: `${owner} ${kind} ${name}` }];
  });

/**
 * The private bindings of `core` and of `connect`, by name, connect's as
 * `connect.<name>`: each must answer the probe, core asking connect for
 * its own (core's src/provision-probe.ts).
 */
export const privateBindings = (
  core: WorkerEntry,
  connect: WorkerEntry
): PrivateBinding[] => [
  ...privateOf(core, "", "the"),
  ...privateOf(connect, "connect.", "the connector service's"),
];

/** `items` as a sentence lists them: "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]): string =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;

/** Why a probe's answer doesn't check out, as a code and identifiers. */
export interface ProbeFault {
  code:
    | "probe_unanswered"
    | "probe_identity_mismatch"
    | "probe_release_mismatch"
    | "probe_schema_mismatch"
    | "probe_starts_open"
    | "probe_assets_not_ready"
    | "probe_binding_unanswered"
    | "probe_clock_unarmed"
    | "smoke_check_failed";
  message: string;
}

/**
 * One look at core (`lookAt`): `stop`, it can't become the release just
 * installed by waiting; `keep` looking, the release just installed isn't
 * what answered yet; `accepted`, it answered as that release.
 */
export type Look =
  | { outcome: "stop" | "keep"; fault: ProbeFault }
  | { outcome: "accepted"; answer: ProvisionProbe; version: string };

/** What a look at core is held to (`lookAt`). */
export interface Expected {
  clientId: string;
  /** The version this run replaced, whose answer is never taken for it. */
  replaced: string | undefined;
  release: ReleaseManifest;
  /** The releases imported after it, which may take its database ahead (`installMismatch`). */
  later: readonly ReleaseManifest[];
  /** Whether the company has to start closed (`startsClosed`). */
  startsClosed: boolean;
}

/**
 * What one answer of core's signed probe says, as the probe's one table:
 * the answer names its client, version and release itself, so no other
 * request is held beside it, which another isolate may have answered.
 *
 * - Stop: another client's core, or one that names no version (no other
 *   check means anything then); this client's core on this release whose
 *   database isn't on the release's schema nor one a later release took
 *   it to, or that starts open where the company has to start closed.
 * - Keep looking: no answer (a version still starting), the version this
 *   run replaced, or another release (an isolate of the one before, or
 *   of the one a restore goes back from, still answering).
 * - Accepted: this client, this release, not the version replaced.
 */
export const lookAt = (
  answer: ProvisionProbe | undefined,
  { clientId, replaced, release, later, startsClosed }: Expected
): Look => {
  if (answer === undefined) {
    return {
      outcome: "keep",
      fault: {
        code: "probe_unanswered",
        message: "Core didn't answer the deployer's probe",
      },
    };
  }
  const { version } = answer;
  if (answer.clientId !== clientId || version === null) {
    return {
      outcome: "stop",
      fault: {
        code: "probe_identity_mismatch",
        message: `Core answered as ${answer.clientId ?? "no client"} at ${version ?? "no version"}, not as ${clientId}`,
      },
    };
  }
  if (version === replaced) {
    return {
      outcome: "keep",
      fault: {
        code: "smoke_check_failed",
        message: `Core still answers as ${version}, the version this run replaced`,
      },
    };
  }
  const installed = installMismatch(release, "core", answer, later);
  if (installed?.reason === "release") {
    return {
      outcome: "keep",
      fault: {
        code: "probe_release_mismatch",
        message: `Core answered as release ${answer.release ?? "none"}, not ${release.releaseId}`,
      },
    };
  }
  if (installed?.reason === "schema") {
    return {
      outcome: "stop",
      fault: {
        code: "probe_schema_mismatch",
        message: `Core's ${installed.binding} isn't at ${release.releaseId}'s last migration, nor one a later release takes it to`,
      },
    };
  }
  if (startsClosed && answer.startsClosed !== true) {
    return {
      outcome: "stop",
      fault: {
        code: "probe_starts_open",
        message: `Core doesn't start closed for ${clientId}'s onboarding`,
      },
    };
  }
  return { outcome: "accepted", answer, version };
};

/** Whether `clock` is armed and runs tasks. */
const isArmed = (clock: ClockRegistration | null): boolean =>
  clock !== null && clock.armed && clock.tasks.length > 0;

/**
 * What an accepted answer (`lookAt`) found not ready: one of `bindings`
 * not answering, or a clock not armed with tasks to run. Null when
 * everything answers.
 */
export const unready = (
  answer: ProvisionProbe,
  bindings: readonly PrivateBinding[]
): ProbeFault | null => {
  const unanswered = bindings.filter(
    ({ name }) => answer.bindings[name] !== true
  );
  if (unanswered.length > 0) {
    const named = listed(unanswered.map(({ words }) => words));
    // In plain words, naming each: what its alert and Setup page say.
    return {
      code: "probe_binding_unanswered",
      message: `${named.charAt(0).toUpperCase()}${named.slice(1)} didn't answer the health check after the deploy.`,
    };
  }
  const unarmed = (["core", "connect"] as const).filter(
    (name) => !isArmed(answer.clocks[name])
  );
  if (unarmed.length > 0) {
    return {
      code: "probe_clock_unarmed",
      message: `The ${unarmed.join(" and ")} clock isn't armed`,
    };
  }
  return null;
};
