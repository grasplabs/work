import type { HeldAppCall, HeldCallNamed } from "@grasp-os/shared/chat-held";
import { visitedHosts } from "@grasp-os/shared/held-actions";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import type { HeldStart } from "@grasp-os/shared/held-starts";
import { shownVisibly } from "@grasp-os/shared/visible-text";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { toolWords } from "../../connections/tool-choices.ts";
import { formatList } from "../../format.ts";
import type { SourceName } from "../thread/sources.tsx";
import type { CallState, CardCall } from "./approval-parts.tsx";
import type { Makes } from "./call-products.ts";
import { chatDraftOf } from "./held-drafts.ts";
import { draftSummaryOf, summaryOf } from "./held-summary.ts";

// What waits for the person's OK (approvals.tsx), each held call as its card
// shows it: what it does, where, and what of it may be shown now.

/**
 * What the page keeps of a step's call once connect gave it, to say how
 * it stands when its content can't be shown: the tool's name and title
 * (`describe`'s, fixed for the tool), where it acts and when it ends,
 * never what its input says.
 */
export interface Kept {
  action: string;
  /** The tool's own title, the same for every call of it. */
  title?: string;
  /** What the tool makes, the same for every call of it. */
  makes?: Makes;
  visit: boolean;
  connectionId: string;
  connectionName: string | null;
  endsAt?: string;
}

/** What a held call makes, as its tool says, in a spread. */
const makesOf = (makes: Makes | undefined): { makes?: Makes } =>
  makes === undefined ? {} : { makes };

export const keptOf = (action: PendingAction): Kept => ({
  action: action.action,
  ...(action.description === undefined
    ? {}
    : { title: action.description.title }),
  ...makesOf(action.description?.shows?.kind),
  visit: action.visits !== undefined,
  connectionId: action.connectionId,
  connectionName: action.connectionName,
  ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
});

/**
 * What connect's record names a step's call by (`ChatHeldStep`), as the
 * page keeps it: the same tool's name and title, and connection, as the
 * call it held showed, so a decided one says what was decided on any page.
 */
export const keptOfRecord = ({
  action,
  title,
  makes,
  connectionId,
  connectionName,
}: HeldCallNamed): Kept => ({
  action,
  ...(title === undefined ? {} : { title }),
  ...makesOf(makes),
  visit: false,
  connectionId,
  connectionName,
});

/** Where a held call acts, as the chat names its connections; never by an ID alone. */
const whereOf = (
  kept: Kept | undefined,
  sourceNames: ReadonlyMap<string, SourceName>,
  unnamed: string
): CardCall["where"] => {
  const source =
    kept === undefined ? undefined : sourceNames.get(kept.connectionId);
  return {
    name: shownVisibly(source?.name ?? kept?.connectionName ?? unnamed),
    provider: source?.provider ?? kept?.connectionName ?? "",
    logo: source?.logo ?? null,
  };
};

/** Words of a held call: what it does and its plain name, a visit by its hosts. */
export const useWords = () => {
  const { t } = useLingui();
  return {
    unnamed: t`A connection`,
    removedApp: t`an app that was removed`,
    someApp: t({ message: "an app", context: "a held write's App, unnamed" }),
    unknown: t`Do something outside Grasp`,
    aVisit: t`Open a web page`,
    visit: (hosts: readonly string[]) => {
      const where = formatList(hosts.map(shownVisibly));
      const count = hosts.length;
      return t`${plural(count, {
        one: `Open a web page on ${where}`,
        other: `Open web pages on ${where}`,
      })}`;
    },
    app: (kind: string, name: string) =>
      kind === "mutation" ? t`Update ${name}` : t`Run an action in ${name}`,
    start: (name: string) => t`Start ${name}?`,
  };
};

export type Words = ReturnType<typeof useWords>;

/**
 * A call the step holds, as the card shows it while connect returns it,
 * standing as `state`; `failure`: why a decision of it didn't go through.
 */
export const connectCall = (
  action: PendingAction,
  state: CallState,
  failure: string | undefined,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall => {
  const where = whereOf(keptOf(action), sourceNames, words.unnamed);
  const { visits } = action;
  const draft = chatDraftOf(action, where.provider);
  const what =
    visits === undefined
      ? shownVisibly(
          action.description?.title ?? toolWords(action.action, where.provider)
        )
      : words.visit(visitedHosts(visits));
  const summary =
    draft === undefined
      ? summaryOf(
          action.input,
          action.description,
          (_key, value) =>
            typeof value === "string" && (visits?.includes(value) ?? false)
        )
      : draftSummaryOf(action.input, action.description, draft);
  return {
    id: action.id,
    where,
    what,
    ...makesOf(
      draft?.kind === "issue" || draft?.kind === "message"
        ? undefined
        : draft?.kind
    ),
    editable: visits === undefined && action.binding === null,
    ...(visits === undefined ? {} : { addresses: visits.map(shownVisibly) }),
    ...(action.paid === true ? { paid: true as const } : {}),
    ...(action.warning === undefined ? {} : { warning: action.warning }),
    ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
    ...(draft === undefined ? {} : { draft }),
    summary,
    exact: action.input,
    technical: shownVisibly(action.action),
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/**
 * A call the step holds whose content the last read didn't return, as one
 * line in the page's words: its tool's name (a visit's without its hosts),
 * or, never shown, that it does something outside Grasp. While it waits,
 * it can only be declined: `unread` says its content couldn't be read,
 * else connect withholds it now.
 */
export const keptCall = (
  id: string,
  kept: Kept | undefined,
  state: CallState,
  failure: string | undefined,
  unread: boolean,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall => {
  const where = whereOf(kept, sourceNames, words.unnamed);
  let what = words.unknown;
  if (kept !== undefined) {
    what = kept.visit
      ? words.aVisit
      : shownVisibly(kept.title ?? toolWords(kept.action, where.provider));
  }
  return {
    id,
    where,
    what,
    ...makesOf(kept?.makes),
    technical: "",
    ...(state.is === "waiting"
      ? { withheld: unread ? "unchecked" : "revoked" }
      : {}),
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/** The arguments of an App write's request, as the request holds them. */
const argsOf = (request: string): string => {
  try {
    const whole: unknown = JSON.parse(request);
    const args =
      typeof whole === "object" && whole !== null && "args" in whole
        ? whole.args
        : whole;
    return JSON.stringify(args);
  } catch {
    return request;
  }
};

/**
 * What the chat holds for its person to decide one by one, a write to an
 * App or a start of a workflow, as the page last saw it: what shows of it
 * without its content (`kept`: the write's kind, the workflow's name), and
 * the item itself while the last read listed it.
 */
export interface Listed<T> {
  id: string;
  kept: string;
  expiresAt: string;
  item?: T;
}

/**
 * A write to an App, as the card shows it, standing as `state`; `failure`:
 * why a decision of it didn't go through. Its App, its function and its
 * request only while core lists it: else one line in the page's words.
 */
export const appCall = (
  seen: Listed<HeldAppCall>,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => {
  const { item: call } = seen;
  const shown =
    call === undefined
      ? {
          where: { name: words.someApp, provider: "", logo: null },
          technical: "",
        }
      : {
          where: {
            name: shownVisibly(call.appName ?? words.removedApp),
            provider: call.appId,
            logo: null,
          },
          endsAt: call.expiresAt,
          summary: summaryOf(argsOf(call.request)),
          exact: call.request,
          technical: shownVisibly(call.function),
        };
  return {
    id: seen.id,
    what: words.app(seen.kept, shown.where.name),
    appWrite: true,
    // Held because the chat read what only its person may read, or what
    // others wrote (core's chat/private-reads.ts).
    warning: "privateOrOutside",
    ...shown,
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/**
 * A start of a workflow, as the card shows it, standing as `state`;
 * `failure`: why a decision of it didn't go through. What it starts with
 * only while core lists it.
 */
export const startCall = (
  { id, kept, item }: Listed<HeldStart>,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => ({
  id,
  what: words.start(shownVisibly(kept)),
  where: { name: shownVisibly(kept), provider: "", logo: null },
  technical: "",
  ...(item === undefined
    ? {}
    : {
        endsAt: item.expiresAt,
        summary: summaryOf(JSON.stringify(item.args)),
        exact: JSON.stringify(item.args),
      }),
  state,
  ...(failure === undefined ? {} : { failure }),
});
