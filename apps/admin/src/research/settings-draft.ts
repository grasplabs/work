/**
 * The settings form's draft, kept across reads of the page. A draft
 * remembers the saved settings it was started from (its base), which a save
 * sends as what it expects, so a change saved meanwhile is refused rather
 * than overwritten. A read that brings newer saved settings replaces a
 * draft with no edits, and never one with edits: those wait for staff to
 * keep them on top of the newer settings or to take the newer ones.
 */
import type { ResearchSettings } from "@grasp-os/shared/interview-lab";
import { useState } from "react";

export type SettingKey = keyof ResearchSettings;

/** Each setting by the name staff know it by on the page. */
export const settingNames: Record<SettingKey, string> = {
  paused: "Pause interviews",
  publicRegistration: "Accept public sign-ups",
  versions: "Versions offered",
  dailyLimit: "Daily email limit",
  retentionDays: "Retention",
};

const settingKeys: readonly SettingKey[] = [
  "paused",
  "publicRegistration",
  "versions",
  "dailyLimit",
  "retentionDays",
];

const sameSetting = (
  a: ResearchSettings,
  b: ResearchSettings,
  key: SettingKey
): boolean => {
  if (key !== "versions") {
    return a[key] === b[key];
  }
  // The versions are a set: the order they were checked in doesn't count.
  return (
    a.versions.length === b.versions.length &&
    a.versions.every((version) => b.versions.includes(version))
  );
};

/** The settings two differ in, in the page's order. */
export const changedKeys = (
  a: ResearchSettings,
  b: ResearchSettings,
  keys: readonly SettingKey[] = settingKeys
): SettingKey[] => keys.filter((key) => !sameSetting(a, b, key));

export const differs = (
  a: ResearchSettings,
  b: ResearchSettings,
  keys: readonly SettingKey[] = settingKeys
): boolean => changedKeys(a, b, keys).length > 0;

/** The edits made to `base`, on top of the newer saved settings: theirs where staff changed nothing. */
export const rebase = (
  draft: ResearchSettings,
  base: ResearchSettings,
  latest: ResearchSettings
): ResearchSettings => {
  const pick = <Key extends SettingKey>(key: Key): ResearchSettings[Key] =>
    sameSetting(draft, base, key) ? latest[key] : draft[key];
  return {
    paused: pick("paused"),
    publicRegistration: pick("publicRegistration"),
    versions: pick("versions"),
    retentionDays: pick("retentionDays"),
    dailyLimit: pick("dailyLimit"),
  };
};

interface DraftState {
  /** The saved settings the page last read, to notice a newer read. */
  read: ResearchSettings;
  /** The newest saved settings known: a read's, or what this form saved. */
  latest: ResearchSettings;
  /** The saved settings the draft started from: what a save expects. */
  base: ResearchSettings;
  draft: ResearchSettings;
}

const fresh = (settings: ResearchSettings): Omit<DraftState, "read"> => ({
  latest: settings,
  base: settings,
  draft: settings,
});

export const useSettingsDraft = (read: ResearchSettings) => {
  const [state, setState] = useState<DraftState>(() => ({
    read,
    ...fresh(read),
  }));
  let now = state;
  if (differs(state.read, read)) {
    // A newer read: a draft without edits follows it, one with edits stays.
    now = differs(state.draft, state.base)
      ? { ...state, read, latest: read }
      : { read, ...fresh(read) };
    setState(now);
  }
  const { latest, base, draft } = now;
  const changed = differs(draft, base);
  /** Saved settings changed after the draft's edits began. */
  const stale = changed && differs(base, latest);
  return {
    settings: draft,
    base,
    latest,
    changed,
    stale,
    change: (next: Partial<ResearchSettings>) => {
      setState((current) => {
        // Edits start from the newest saved settings when there are none yet.
        const start = differs(current.draft, current.base)
          ? current
          : { ...current, ...fresh(current.latest) };
        return { ...start, draft: { ...start.draft, ...next } };
      });
    },
    /** Saved settings found newer than the draft's base, from a read of its own. */
    found: (settings: ResearchSettings) => {
      setState((current) => ({ ...current, latest: settings }));
    },
    /** What was just saved: the draft and its base, before the page reads it back. */
    saved: (settings: ResearchSettings) => {
      setState((current) => ({ ...current, ...fresh(settings) }));
    },
    /** Keeps the edits, on top of the newer saved settings. */
    keep: () => {
      setState((current) => ({
        ...current,
        base: current.latest,
        draft: rebase(current.draft, current.base, current.latest),
      }));
    },
    discard: () => {
      setState((current) => ({ ...current, ...fresh(current.latest) }));
    },
  };
};
