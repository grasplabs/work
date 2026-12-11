import { actorOf } from "@grasp-os/shared/audit";
import {
  dependencyErrors,
  dependencyMaxFindings,
  findingGravity,
  subjectOfRef,
} from "@grasp-os/shared/dependencies";
import type {
  DependencyFinding,
  ResolvedDependencyRequest,
} from "@grasp-os/shared/dependencies";
import { dependencyIntentSchema } from "@grasp-os/shared/packages";

import type { Acting } from "../auth/identity.ts";
import { latestApprovedLock, refuseMalware } from "./approvals.ts";
import { resolveGraph } from "./graph.ts";
import { lookalikeFindings } from "./lookalikes.ts";
import { scanPackages } from "./malware.ts";
import { propose } from "./requests.ts";
import { subjectForBuilder } from "./subjects.ts";

// Resolving what a source asks for into one exact graph (`graph.ts`), scanning
// it for malware/advisories/lookalikes, and proposing it for its builder's
// approval (`requests.ts`): nothing is fetched or built before it is
// approved.

/**
 * Resolves what an App's source asks for (`input`) into
 * an exact lock, scans it, and proposes it for a builder's approval, for
 * one of its builders or the chat's agent acting for one.
 */
export const resolveDependencies = async (
  env: Env,
  by: Acting,
  input: unknown,
  /** Admits the proposal right before it is stored: throws to refuse it. */
  admit?: () => Promise<void>
): Promise<ResolvedDependencyRequest> => {
  const intent = dependencyErrors.parse(
    "dependency.invalid",
    dependencyIntentSchema,
    input
  );
  const subject = subjectOfRef(intent);
  await subjectForBuilder(env, by, subject, { change: true });
  // A request adds to what is approved, and takes out only what it names:
  // the lock it proposes covers both.
  const approved = await latestApprovedLock(env, subject);
  const removed = [...new Set(intent.remove)].toSorted();
  const kept = (name: string) => !removed.includes(name);
  const added = Object.fromEntries(
    intent.dependencies.map(({ name, range }) => [name, range])
  );
  const issues = removed
    .filter((name) => !Object.hasOwn(approved?.requested ?? {}, name))
    .map((name) => `remove: ${name} isn't an approved package`);
  if (issues.length > 0) {
    throw dependencyErrors.create("dependency.invalid", { issues });
  }
  const requested = {
    ...Object.fromEntries(
      Object.entries(approved?.requested ?? {}).filter(([name]) => kept(name))
    ),
    ...added,
  };
  const { lock, peerNotes } = await resolveGraph(env.CONNECT, requested);
  const refs = Object.values(lock.packages);
  // A scan that can't be read fails the resolve: never proposed as one
  // without findings.
  // Nothing left to scan once every package is removed.
  const { malware, advisories } =
    refs.length === 0
      ? { malware: [], advisories: [] }
      : await scanPackages(env, refs);
  const [first, ...rest] = malware;
  if (first !== undefined) {
    await refuseMalware(
      env,
      by.actor ?? actorOf(by),
      subject,
      [first, ...rest],
      "resolve"
    );
  }
  const findings: DependencyFinding[] = [
    ...lookalikeFindings(refs),
    ...advisories.map(({ advisory, package: ref }) => ({
      kind: "security" as const,
      package: ref,
      severity: advisory.severity,
      id: advisory.id,
      summary: advisory.title,
    })),
  ]
    .toSorted((a, b) => findingGravity[b.severity] - findingGravity[a.severity])
    .slice(0, dependencyMaxFindings);
  await admit?.();
  const proposed = await propose(
    env,
    by,
    subject,
    intent.purpose,
    lock,
    findings,
    removed
  );
  return peerNotes.length > 0 ? { ...proposed, peerNotes } : proposed;
};
