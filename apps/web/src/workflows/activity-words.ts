import type { WorkflowActivity } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { runStatusLabels } from "./run-status.ts";

// What happened to a workflow lately (`workflowResources.activity`), a
// line each, as its builders' Runs and tests list it (traces.tsx). Who did
// something is named as the page knows them, never by an ID.

/** Who someone is on this page: their name where it's known. */
export interface Names {
  people: ReadonlyMap<string, string>;
  me: string;
}

/**
 * Someone by name, as the page knows them; else "Someone else", never
 * their ID. Not "a former member": the directory lists no Grasp staff, who
 * publish and run workflows too.
 */
export const personOf = (names: Names, userId: string): string =>
  names.people.get(userId) ?? i18n._(msg`Someone else`);

/**
 * Each published version's label, `YY.MM.N`, by its number, as History
 * names it; undefined where the versions couldn't be read.
 */
export type VersionLabels = ReadonlyMap<number, string> | undefined;

/**
 * A version as people call it everywhere, its label; its number where it
 * has none, or the labels couldn't be read.
 */
export const versionName = (labels: VersionLabels, version: number): string =>
  labels?.get(version) ?? String(version);

/** One line of activity, in a whole sentence, its version by its label. */
export const activityText = (
  row: WorkflowActivity,
  names: Names,
  labels: VersionLabels
): string => {
  const version = versionName(labels, row.version);
  if (row.kind === "version") {
    const person = personOf(names, row.by);
    return i18n._(msg`${person} published version ${version}`);
  }
  if (row.kind === "binding") {
    const person = personOf(names, row.by);
    const { alias } = row;
    return row.change === "approved"
      ? i18n._(msg`${person} approved ${alias} for version ${version}`)
      : i18n._(msg`${person} revoked ${alias} for version ${version}`);
  }
  const mine = row.principal === names.me;
  // Named mid-sentence: one not known here is said in words of its own.
  const person = names.people.get(row.principal);
  // Whom and how first, its version last, as a list of them is scanned.
  if (row.change === "started") {
    if (mine) {
      return i18n._(msg`Run started for you · version ${version}`);
    }
    return person === undefined
      ? i18n._(msg`Run started for someone else · version ${version}`)
      : i18n._(msg`Run started for ${person} · version ${version}`);
  }
  const status = i18n._(runStatusLabels[row.status]);
  if (mine) {
    return i18n._(msg`Your run: ${status} · version ${version}`);
  }
  return person === undefined
    ? i18n._(msg`Run for someone else: ${status} · version ${version}`)
    : i18n._(msg`Run for ${person}: ${status} · version ${version}`);
};

/** A line's key: what happened, when, to what. */
export const activityKey = (row: WorkflowActivity): string => {
  if (row.kind === "run") {
    return `run ${row.runId} ${row.change}`;
  }
  if (row.kind === "binding") {
    return `binding ${row.alias} ${row.version} ${row.change} ${row.at}`;
  }
  return `version ${row.version}`;
};
