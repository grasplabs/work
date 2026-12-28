/**
 * An alert's words (src/alerts/alert.ts), built once for every channel:
 * a card of what happened and why, what happens next and whether someone
 * must act, and a few fields, which mail writes out as text and Discord
 * lays out (src/alerts/discord.ts). Changes of one kind told in the same
 * run share one card, a line each. A test alert builds its samples here
 * too (src/alerts/channels.ts), so it shows what a real one does.
 *
 * What a card may carry is what the event does (src/alerts/alert.ts):
 * identifiers, codes, counts and times, an organization's name as the
 * admin keeps it, and an import's error message, redacted and cut short.
 * Nothing anyone wrote in Grasp. Each channel writes the times its own
 * way (`AlertTime`): mail in UTC, saying so, Discord in each reader's
 * own zone.
 */
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import {
  notStartedWords,
  operationErrorWords,
} from "@grasp-os/shared/deployer/stop-reasons";

import { importRefusalWords } from "../releases/import-refusals.ts";
import { isPlatformFault } from "../rollout/plan.ts";
import type { AlertEvent } from "./alert.ts";

/** The organization an alert is about, as the deployer keeps it. */
export interface AlertOrganization {
  name: string;
}

/** One alert: what changed, to what, when, and where to look. */
export interface AlertFacts {
  event: AlertEvent;
  /** Null for a release, or an organization the admin doesn't hold. */
  organization: AlertOrganization | null;
  /** When it changed: when it failed, or recovered. */
  at: Date;
  /** When it's told: up to a day later, for a channel that was down. */
  toldAt: Date;
  /** The admin's page for it, in full; null while the admin has no hostname. */
  link: string | null;
  stage: string;
  /** A sample, sent by hand: nothing happened. */
  test: boolean;
}

/** One field of a card: a code or an id is shown as code. */
export interface AlertField {
  name: string;
  value: string;
  code: boolean;
}

/** One alert on a card: what it's about (text from outside), and its line saying when and why. */
export interface AlertItem {
  about: string;
  line: AlertWords;
}

/**
 * What a channel tells of one or more alerts of a kind: `what` happened
 * (said of one, and of several), to what and why, an item each, what
 * happens next, and the fields they share.
 */
export interface AlertCard {
  what: readonly [string, string];
  items: readonly AlertItem[];
  next: AlertWords[];
  fields: AlertField[];
  link: string | null;
  /** A failure, its recovery, a change staff made to Stable, or a sample. */
  tone: "failure" | "recovery" | "change" | "test";
  /** How many more of its kind wait beyond its items, told by count (mail's bounded list); 0 for none. */
  more: number;
}

/**
 * One message as a channel sends it: a subject line and its text, as
 * mail has them, the admin's page for it, and its cards, for Discord.
 */
export interface AlertMessage {
  subject: string;
  text: string;
  /** The admin's page for it, in full; null while the admin has no hostname. */
  link: string | null;
  cards: readonly AlertCard[];
}

// Bidirectional overrides too, which would reorder a line's text.
const breaks = /[\s\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu;

/** `raw` with each run of whitespace, control and direction characters a space. */
export const spaced = (raw: string): string => raw.replaceAll(breaks, " ");

/** `raw` on one line, `spaced` and trimmed. */
export const oneLine = (raw: string): string => spaced(raw).trim();

/** What `card` says happened to `items`, and to what: its title. */
export const titleOf = (
  card: AlertCard,
  items: readonly AlertItem[] = card.items
): { what: string; about: string } => ({
  what: card.what[items.length === 1 ? 0 : 1],
  about: items.map(({ about }) => about).join(", "),
});

/** Place `path` in this stage's admin, by its own hostname, while it has one. */
const linkOf = (env: Env, path: string): string | null =>
  env.ADMIN_HOST === "" ? null : `https://${env.ADMIN_HOST}${path}`;

/** `subject` as this stage's admin sends it: staging's say so. */
const subjectFor = (env: Env, subject: string): string =>
  env.STAGE === "production" ? subject : `[${env.STAGE}] ${subject}`;

/** The admin's page for `event`: the organization's Setup, the channels for a rollout, or the releases. */
const pathOf = (event: AlertEvent): string => {
  if ("clientId" in event) {
    return `/organizations/${encodeURIComponent(event.clientId)}/setup`;
  }
  if (event.kind === "alerts_off") {
    return "/platform/maintenance";
  }
  if (event.kind === "stable_change") {
    return event.change.action === "channel.promote"
      ? "/platform"
      : `/organizations/${encodeURIComponent(event.change.clientId)}/setup?tab=releases`;
  }
  return event.kind === "rollout_halted" || event.kind === "rollout_blocked"
    ? "/platform"
    : "/platform/releases";
};

/**
 * `event`, which changed at `at` and is told at `toldAt`, with the
 * organization it's about and the admin's page for it (`path`, its own
 * unless a test's), as channels lay it out.
 */
export const factsOf = (
  env: Env,
  {
    event,
    organization,
    at,
    toldAt,
    test = false,
    path = pathOf(event),
  }: {
    event: AlertEvent;
    organization: AlertOrganization | null;
    at: Date;
    toldAt: Date;
    test?: boolean;
    path?: string;
  }
): AlertFacts => ({
  event,
  organization,
  at,
  toldAt,
  link: linkOf(env, path),
  stage: env.STAGE,
  test,
});

/** A minute, in milliseconds. */
const minute = 60_000;

/**
 * When an import's try due at `due` starts: the import runs on the cron,
 * at each minute, so at the first whole minute at or after it.
 */
const tryAt = (due: number): Date => new Date(Math.ceil(due / minute) * minute);

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

/**
 * A time in an alert's words, which each channel writes its own way:
 * mail in UTC, saying so, and Discord in each reader's own zone.
 */
export interface AlertTime {
  time: Date;
  /** Whether its date is written too, as a time alone could be any day's. */
  withDay: boolean;
}

/** An alert's words: its text, and the times in it. */
export type AlertWords = readonly (string | AlertTime)[];

/** How far from when it's told a time is written with its date, whatever the reader's zone. */
const sameDayMs = 12 * 60 * minute;

/** `date` in an alert told at `toldAt`: its time alone, unless that's over 12 hours away. */
const near = (date: Date, toldAt: Date): AlertTime => ({
  time: date,
  withDay: Math.abs(date.getTime() - toldAt.getTime()) > sameDayMs,
});

/** Any other time: with its date, as it may be another day for its reader. */
const dated = (date: Date): AlertTime => ({ time: date, withDay: true });

/** Words written as a template: its text, and the times put in it. */
const say = (
  text: TemplateStringsArray,
  ...values: readonly (string | number | AlertTime)[]
): AlertWords =>
  text.flatMap((part, index) => {
    const value = values[index];
    if (value === undefined) {
      return [part];
    }
    return [part, typeof value === "object" ? value : String(value)];
  });

/** `words` as mail writes them: each time in UTC, "07:33 UTC", or "27 Nov 22:10 UTC" on another day. */
export const utcText = (words: AlertWords): string =>
  words
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      const time = `${part.time.toISOString().slice(11, 16)} UTC`;
      return part.withDay ? `${dayFormat.format(part.time)} ${time}` : time;
    })
    .join("");

const units = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

/** `ms` in its two largest whole units, such as "3 hours 12 minutes". */
const durationWords = (ms: number): string => {
  const parts: string[] = [];
  let left = Math.max(0, ms);
  for (const [unit, size] of units) {
    const count = Math.floor(left / size);
    left -= count * size;
    if (count > 0 && parts.length < 2) {
      parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
    } else if (parts.length > 0) {
      break;
    }
  }
  return parts.length === 0 ? "under a minute" : parts.join(" ");
};

/** `count` of `noun`, its plural an `s` more. */
const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A code as a stable code is written: lower case and underscores, never an error's class name or a sentence. */
const codeShape = /^[a-z][a-z\d]*(?:_[a-z\d]+)*$/u;

const stageField = (stage: string): AlertField => ({
  name: "Stage",
  value: stage,
  code: false,
});

/** The code's field, for a code that is one, under `name`. */
const codeFields = (code: string | undefined, name = "Code"): AlertField[] =>
  code !== undefined && codeShape.test(code)
    ? [{ name, value: code, code: true }]
    : [];

/**
 * Why a deploy stopped, in a sentence: the Setup page's words for its
 * code (a code with its detail, `store_secret_missing: <name>` or
 * `attempt_lost: <step>`, as those words name it), never anything else it
 * stopped with word for word.
 */
const deployWhy = (code: string, detail?: string): string =>
  operationErrorWords(
    codeShape.test(code.split(":")[0] ?? "") ? code : "unexpected",
    detail
  );

/** What happens next, when nobody needs to act. */
const nothingToDo = "Nobody needs to do anything.";

/** What a deploy that failed for a reason in it needs. */
const retryOnSetup =
  "Someone needs to retry it on its Setup page once what stopped it is fixed.";

/**
 * What to do about a change to Stable nobody meant, one sentence for every
 * kind of it, so changes told together share it once, however many.
 */
const stableUndo =
  "Nobody needs to do anything if this was planned. If nobody at Grasp meant to, change it back (Stable on the Platform page, an organization on its Setup page) and check who can sign in to the admin.";

/** One alert's parts, before alerts of a kind are put together. */
interface Parts {
  /** What happened, said of one, and of several. */
  what: readonly [string, string];
  about: string;
  line: AlertWords;
  next: AlertWords;
  fields: AlertField[];
}

/** What the alert of a change to Stable says: who changed what, and what to do if nobody at Grasp meant it. */
const stableChangeParts = (
  event: Extract<AlertEvent, { kind: "stable_change" }>,
  organization: AlertOrganization | null,
  when: AlertTime,
  stage: string
): Parts => {
  const { change } = event;
  const by = event.by === "system" ? "Grasp, by itself," : event.by;
  const { stable } = channelWords;
  // One title for every change to Stable: changes waiting together go as
  // one message, a line each.
  const what = ["Stable changed", "Stable changed"] as const;
  if (change.action === "channel.promote") {
    const from =
      change.fromReleaseId === null ? "" : ` from ${change.fromReleaseId}`;
    return {
      what,
      about: change.releaseId,
      line: say`${by} moved ${stable}${from} to ${change.releaseId} at ${when}. Its organizations take it a few at a time.`,
      next: [stableUndo],
      fields: [stageField(stage)],
    };
  }
  const name = organization?.name ?? change.clientId;
  const fields = [
    { name: "Organization ID", value: change.clientId, code: true },
    stageField(stage),
  ];
  const undo = stableUndo;
  if (change.action === "client.pin") {
    const line =
      change.releaseId === null
        ? say`${by} unpinned ${name}, on ${stable}, at ${when}: it takes ${stable}'s release again.`
        : say`${by} pinned ${name}, on ${stable}, to ${change.releaseId} at ${when}: new releases skip it until someone unpins it.`;
    return { what, about: name, line, next: [undo], fields };
  }
  if (change.action === "client.outside_window") {
    return {
      what,
      about: name,
      line: change.redeploy
        ? say`${by} let ${name}, on ${stable}, deploy ${change.releaseId} again outside its maintenance window at ${when}, for its new shared secrets: it deploys now, while its people may be at work.`
        : say`${by} let ${name}, on ${stable}, take ${change.releaseId} outside its maintenance window at ${when}: it deploys now, while its people may be at work.`,
      next: [undo],
      fields,
    };
  }
  return {
    what,
    about: name,
    line: say`${by} moved ${name} from ${channelWords[change.channel]} to ${channelWords[change.toChannel]} at ${when}.`,
    next: [undo],
    fields,
  };
};

/** What the alert of an alert channel switched off says: who did it, and what to do if nobody meant it. */
const channelOffParts = (
  event: Extract<AlertEvent, { kind: "alerts_off" }>,
  when: AlertTime,
  stage: string
): Parts => {
  const name = event.channel === "mail" ? "Mail" : "Discord";
  return {
    what: ["Alerts switched off", "Alerts switched off"],
    about: name,
    line: say`${event.by} switched off Grasp's alerts to ${name} at ${when}. This is the last alert ${name} gets until someone switches it on again.`,
    next: [
      "Nobody needs to do anything if this was planned. If nobody at Grasp meant to, switch it on again on the Maintenance page and check who can sign in to the admin.",
    ],
    fields: [stageField(stage)],
  };
};

/** An alert of an organization's setup: that it needs a person, or that it's set up. */
type SetupEvent = Extract<
  AlertEvent,
  { kind: "setup_needs_person" | "set_up" }
>;

const isSetup = (event: AlertEvent): event is SetupEvent =>
  event.kind === "setup_needs_person" || event.kind === "set_up";

/**
 * What an alert of an organization's setup says: that it needs a person,
 * by why, or that it's set up after that. How long it has been stuck is
 * counted to when it's told, as it still is.
 */
const setupParts = (
  event: SetupEvent,
  name: string,
  { at, toldAt, when }: { at: Date; toldAt: Date; when: AlertTime },
  fieldsOf: (code?: string) => AlertField[]
): Parts => {
  if (event.kind === "set_up") {
    const after =
      event.failedAt === undefined
        ? "after needing a person"
        : `after needing a person for ${durationWords(at.getTime() - event.failedAt)}`;
    return {
      what: ["Set up", "Set up"],
      about: name,
      line: say`${name} was set up at ${when}, ${after}.`,
      next: [nothingToDo],
      fields: fieldsOf(),
    };
  }
  const fields = fieldsOf(event.code);
  const what: Parts["what"] = ["Setup needs a person", "Setups need a person"];
  const why = event.code === undefined ? "" : ` ${deployWhy(event.code)}`;
  if (event.reason === "not_started") {
    return {
      what,
      about: name,
      line: say`${name} hasn't started being set up since ${dated(new Date(event.since))}.`,
      next: [notStartedWords(event.code ?? null)],
      fields,
    };
  }
  if (event.reason === "release") {
    return {
      what,
      about: name,
      line: say`Setting up ${name} stopped at ${when}: its release can't go there.${why}`,
      next: [
        "It resumes by itself once a release that fixes this reaches its channel.",
      ],
      fields,
    };
  }
  if (event.reason === "needs_person") {
    return {
      what,
      about: name,
      line: say`Setting up ${name} stopped at ${when} for something Grasp can't fix by itself.${why}`,
      next: [
        "Someone needs to fix what its Setup page says, then press Retry now.",
      ],
      fields,
    };
  }
  return {
    what,
    about: name,
    line: say`${name} still isn't set up, ${durationWords(toldAt.getTime() - event.since)} after it was last started.${why}`,
    next: [
      "Grasp keeps trying by itself. Someone needs to look at its Setup page.",
    ],
    fields,
  };
};

/** How long something failed before it recovered at `at`, in words; `unknown` when it's not known. */
const failedFor = (
  failedAt: number | undefined,
  at: Date,
  unknown: string
): string =>
  failedAt === undefined
    ? unknown
    : `after failing for ${durationWords(at.getTime() - failedAt)}`;

/**
 * Why a release didn't import: its refusal's words, or its error's
 * message. For a proof that doesn't hold, also which of its claims
 * failed, or why its signature did: nothing of the token but what GitHub
 * writes in its claims, which isn't secret, so staff can act without the
 * log.
 */
const importFailureWhy = (
  event: Extract<AlertEvent, { kind: "import_failed" | "import_refused" }>
): string => {
  if (event.code === undefined) {
    return `It failed with this error: ${event.message}`;
  }
  const { why } = importRefusalWords[event.code];
  return event.code === "proof_invalid"
    ? `${why} What failed: ${event.message}.`
    : why;
};

/**
 * What someone may need to do while a release that didn't import is tried
 * again, where its refusal says (`fix`), after a space; else nothing.
 */
const importFailureFix = (
  event: Extract<AlertEvent, { kind: "import_failed" }>
): string => {
  if (event.code === undefined) {
    return "";
  }
  const words = importRefusalWords[event.code];
  return "fix" in words ? ` ${words.fix}` : "";
};

/** A failed deploy of an organization's: restored or not, or whose restore was refused or failed. */
type FailedDeploy = Extract<
  AlertEvent,
  { kind: "deploy_failed" | "restore_refused" | "restore_failed" }
>;

/**
 * What the alert of a failed deploy says: why it failed, in its own words
 * where it has them, and, for a restore that didn't put the release
 * before back, the restore's own reason.
 */
const failedDeployParts = (
  event: FailedDeploy,
  name: string,
  when: AlertTime,
  fields: (code?: string, restoreCode?: string) => AlertField[]
): Parts => {
  if (event.kind === "restore_refused") {
    const refused =
      event.restoreCode === undefined ? "" : ` ${deployWhy(event.restoreCode)}`;
    return {
      what: [
        "Urgent: deploy failed, restore refused",
        "Urgent: deploys failed, restores refused",
      ],
      about: name,
      line: say`The deploy of ${event.releaseId} to ${name} failed at ${when}. ${deployWhy(event.code, event.detail)} Going back to the previous release was refused.${refused}`,
      next: [
        "It was left as the failed deploy left it and may serve errors. Someone needs to release a fix to it now.",
      ],
      fields: fields(event.code, event.restoreCode),
    };
  }
  if (event.kind === "restore_failed") {
    const restoreWhy =
      event.restoreCode === undefined
        ? ""
        : ` ${deployWhy(event.restoreCode, event.restoreDetail)}`;
    const why = deployWhy(event.code, event.detail);
    // Urgent only while it may serve nothing; otherwise it still runs the
    // release before, which nobody needs to rescue. Its card is a failure's
    // either way, as every failed deploy's is.
    return {
      about: name,
      ...(event.runs === undefined
        ? {
            what: [
              "Urgent: deploy and restore failed",
              "Urgent: deploys and restores failed",
            ],
            line: say`The deploy of ${event.releaseId} to ${name} failed at ${when}. ${why} Putting the previous release back failed too.${restoreWhy}`,
            next: [
              "It may serve nothing. Someone needs to look at its Setup page now.",
            ],
          }
        : {
            what: [
              "Deploy failed, previous release kept",
              "Deploys failed, previous releases kept",
            ],
            line: say`The deploy of ${event.releaseId} to ${name} failed at ${when}. ${why} Putting the previous release back was refused too, so ${name} still runs ${event.runs}.${restoreWhy}`,
            next: [retryOnSetup],
          }),
      fields: fields(event.code, event.restoreCode),
    };
  }
  const why = deployWhy(event.code, event.detail);
  // A rollout tries a platform fault again by itself (src/rollout/plan.ts).
  const platform = isPlatformFault(event.code)
    ? "It failed for a reason in the platform, not in the release: the rollout tries it again by itself, and sets it aside, with an alert of its own, if it keeps failing. Nobody needs to do anything yet."
    : undefined;
  if (event.restored === true) {
    const runs = event.runs ?? "the previous release";
    return {
      what: [
        "Deploy failed, previous release back",
        "Deploys failed, previous releases back",
      ],
      about: name,
      line: say`The deploy of ${event.releaseId} to ${name} failed at ${when}, and Grasp put ${runs} back. ${why}`,
      next: [
        platform ??
          "It runs the previous release, so nobody needs to act for it now. Someone needs to find out why the release failed. Later releases still go to it as usual.",
      ],
      fields: fields(event.code),
    };
  }
  return {
    what: ["Deploy failed", "Deploys failed"],
    about: name,
    line: say`The deploy of ${event.releaseId} to ${name} failed at ${when}. ${why}`,
    next: [platform ?? retryOnSetup],
    fields: fields(event.code),
  };
};

/** What `facts` says: what happened and why, what happens next, and its fields. */
const partsOf = ({
  event,
  organization,
  at,
  toldAt,
  stage,
}: AlertFacts): Parts => {
  const stageOnly = [stageField(stage)];
  const when = near(at, toldAt);
  if (event.kind === "import_failed") {
    const why = importFailureWhy(event);
    const fix = importFailureFix(event);
    return {
      what: ["Release didn't import", "Releases didn't import"],
      about: event.releaseId,
      line: say`${event.releaseId} didn't import at ${when}. ${why}`,
      next: say`It is tried again automatically, from about ${near(tryAt(event.retryAt), toldAt)} and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it.${fix}`,
      fields: [...codeFields(event.code), ...stageOnly],
    };
  }
  if (event.kind === "import_refused") {
    return {
      what: ["Release won't import", "Releases won't import"],
      about: event.releaseId,
      line: say`${event.releaseId} didn't import at ${when}, and won't be tried again. ${importFailureWhy(event)}`,
      next: [importRefusalWords[event.code].next],
      fields: [...codeFields(event.code), ...stageOnly],
    };
  }
  if (event.kind === "imported") {
    const after =
      event.failedAt === undefined
        ? "after failing before"
        : `after failing for ${durationWords(at.getTime() - event.failedAt)}`;
    return {
      what: ["Release imported", "Releases imported"],
      about: event.releaseId,
      line: say`${event.releaseId} imported at ${when}, ${after}.`,
      next: [nothingToDo],
      fields: stageOnly,
    };
  }
  if (event.kind === "rollout_halted") {
    const channel = channelWords[event.channel];
    return {
      what: ["Rollout halted", "Rollouts halted"],
      about: `${channel} ${event.releaseId}`,
      line: say`The ${channel} rollout of ${event.releaseId} halted at ${when}: ${counted(event.failed, "organization")} failed on it since ${dated(new Date(event.since))}, and ${event.done} ${event.done === 1 ? "is" : "are"} done.`,
      next: say`Nothing new starts on ${channel} until someone resumes the rollout or promotes another release on the Platform page.`,
      fields: stageOnly,
    };
  }
  if (event.kind === "stable_change") {
    return stableChangeParts(event, organization, when, stage);
  }
  if (event.kind === "alerts_off") {
    return channelOffParts(event, when, stage);
  }
  if (event.kind === "rollout_blocked") {
    const over = event.until <= toldAt.getTime();
    return {
      what: ["Rollouts paused", "Rollouts paused"],
      about: "Cloudflare's rate limit",
      line: say`Cloudflare refused the deployer token at ${when} for making too many requests, so no organization ${over ? "started" : "starts"} deploying until ${dated(new Date(event.until))}.`,
      next: over
        ? [nothingToDo]
        : say`Deploys under way wait it out and go on by themselves. ${nothingToDo}`,
      fields: stageOnly,
    };
  }
  const name = organization?.name ?? event.clientId;
  const fields = (code?: string, restoreCode?: string): AlertField[] => [
    { name: "Organization ID", value: event.clientId, code: true },
    // The bare codes: a missing secret's name stays in their words alone.
    ...codeFields(code?.split(":", 1)[0]),
    ...codeFields(restoreCode?.split(":", 1)[0], "Restore code"),
    stageField(stage),
  ];
  if (event.kind === "deploy_set_aside") {
    return {
      what: ["Set aside from its rollout", "Set aside from their rollouts"],
      about: name,
      line: say`${name} was set aside from the rollout of ${event.releaseId} at ${when}: its deploys kept failing for a reason in the platform, not in the release. ${deployWhy(event.code)}`,
      next: [
        "The rollout goes on without it. Someone needs to retry it on its Setup page, or resume the rollout, once what stopped it is fixed.",
      ],
      fields: fields(event.code),
    };
  }
  if (
    event.kind === "restore_refused" ||
    event.kind === "restore_failed" ||
    event.kind === "deploy_failed"
  ) {
    return failedDeployParts(event, name, when, fields);
  }
  if (isSetup(event)) {
    return setupParts(event, name, { at, toldAt, when }, fields);
  }
  return {
    what: ["Deploy recovered", "Deploys recovered"],
    about: name,
    line: say`${name} deployed ${event.releaseId} at ${when}, ${failedFor(event.failedAt, at, "after a failed deploy")}.`,
    next: [nothingToDo],
    fields: fields(),
  };
};

/** `words` with each time in it left out: what the next steps of alerts share, whatever their times. */
const shapeOf = (words: AlertWords): string =>
  words.map((part) => (typeof part === "string" ? part : "\u0000")).join("");

/** The time of `words` first, as a number: its earliest, of those that share their shape. */
const firstTime = (words: AlertWords): number =>
  Math.min(
    ...words.flatMap((part) =>
      typeof part === "string" ? [] : [part.time.getTime()]
    )
  );

/**
 * The card of `alerts`, one or more of a kind about the same page: an
 * item each, what happens next once (of next steps that differ only in
 * their times, the earliest), and the fields they share.
 */
export const cardOf = (
  alerts: readonly [AlertFacts, ...AlertFacts[]]
): AlertCard => {
  const [facts] = alerts;
  const first = partsOf(facts);
  const parts = alerts.map(partsOf);
  const recovered =
    facts.event.kind === "imported" ||
    facts.event.kind === "deployed" ||
    facts.event.kind === "set_up";
  let tone: AlertCard["tone"] = recovered ? "recovery" : "failure";
  if (
    facts.event.kind === "stable_change" ||
    facts.event.kind === "alerts_off"
  ) {
    tone = "change";
  }
  if (facts.test) {
    tone = "test";
  }
  const next = new Map<string, AlertWords>();
  for (const part of parts) {
    const shape = shapeOf(part.next);
    const kept = next.get(shape);
    if (kept === undefined || firstTime(part.next) < firstTime(kept)) {
      next.set(shape, part.next);
    }
  }
  return {
    what: first.what,
    items: parts.map(({ about, line }) => ({ about, line })),
    next: [...next.values()],
    fields: first.fields.filter((field) =>
      parts.every(({ fields }) =>
        fields.some(
          ({ name, value }) => name === field.name && value === field.value
        )
      )
    ),
    link: facts.link,
    tone,
    more: 0,
  };
};

/** What a test says first. */
export const testLine =
  "A test, sent by hand from the admin dashboard: no organization is affected and nothing failed.";

/** `card` as mail's subject and text: its title, then its lines, what happens next, and its fields. */
const mailOf = (
  env: Env,
  card: AlertCard
): { subject: string; text: string } => {
  const test = card.tone === "test";
  const { what, about } = titleOf(card);
  return {
    // On one line: an organization's name is staff's, and a header's
    // line break would end it.
    subject: oneLine(
      subjectFor(env, `${test ? "Test: " : ""}${what}: ${about}`)
    ),
    text: [
      ...(test ? [testLine] : []),
      card.items.map(({ line }) => utcText(line)).join("\n"),
      ...(card.more === 0
        ? []
        : [
            `And ${card.more} more: every one is in Recent changes on the Platform page, and in the audit log.`,
          ]),
      card.next.map(utcText).join(" "),
      card.fields.map(({ name, value }) => `${name}: ${value}`).join("\n"),
    ].join("\n\n"),
  };
};

/** The message of `alerts`, one or more of a kind about the same page, told together. */
export const messageOf = (
  env: Env,
  alerts: readonly [AlertFacts, ...AlertFacts[]],
  more = 0
): AlertMessage => {
  const card = { ...cardOf(alerts), more };
  return { ...mailOf(env, card), link: card.link, cards: [card] };
};

/**
 * A test alert sent at `now`: an organization's deploy that failed a
 * while ago, and its recovery, as real alerts tell them, marked as tests
 * and linked to the Maintenance page; mail tells the failure, Discord
 * both, a card each. Nobody's: no organization of that id exists, and
 * nothing records them as alerts.
 */
export const testMessageOf = (env: Env, now: Date): AlertMessage => {
  const clientId = "sample-organization";
  const sample = {
    organization: { name: "Sample organization" },
    test: true,
  };
  const failedAt = new Date(now.getTime() - 12 * minute);
  const failure = cardOf([
    factsOf(env, {
      ...sample,
      event: {
        kind: "deploy_failed",
        clientId,
        releaseId: "26.11.7",
        code: "d1_migration_failed",
      },
      at: failedAt,
      toldAt: now,
      path: "/platform/maintenance#alerts",
    }),
  ]);
  const recovery = cardOf([
    factsOf(env, {
      ...sample,
      event: {
        kind: "deployed",
        clientId,
        releaseId: "26.11.8",
        failedAt: failedAt.getTime(),
      },
      at: now,
      toldAt: now,
      // Discord shows one card of those that share a link.
      path: "/platform/maintenance?sample=recovery#alerts",
    }),
  ]);
  return {
    ...mailOf(env, failure),
    link: failure.link,
    cards: [failure, recovery],
  };
};
