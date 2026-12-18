import type { AuditDetailValue, AuditEvent } from "@grasp-os/shared/audit";
import type { AuditRecord } from "@grasp-os/shared/audit-log";
import { chatPlatformName } from "@grasp-os/shared/chat";
import { Inspector } from "@grasp-os/ui/blocks/inspector-01/inspector-01";
import type { InspectorSection } from "@grasp-os/ui/blocks/inspector-01/inspector-01";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  SearchIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { AppDataConfirmation } from "../apps/app-data-confirmation.tsx";
import { appName, personName } from "../directory.ts";
import type { Directory } from "../directory.ts";
import { JsonBlock } from "../inbox/json-block.tsx";
import { actorIcon, actorOf, entryWords } from "./audit-entry.ts";
import { typeLabels } from "./type-labels.ts";

// One audit event's details, in a sheet over Settings › Audit trail, on
// the library's Inspector pattern, for whoever has to account for it
// (an auditor, an incident's investigator): everything the event recorded,
// in a calm order. What happened and when, to the second, in the viewer's
// time and in UTC; who did it, for whom and through what; what it was
// about; every detail it recorded; and its place in the tamper-evident
// chain. Each identifier is set in the mono face, to copy. At the foot,
// folded, the record itself as JSON, as an export holds it; the head
// copies it in one press. Newer and Older step through the page's events
// without closing.

/** A detail's key as words: `records_read` and `recordsRead` read "Records read", `filter.actorId` "Filter › actor ID". */
export const keyWords = (key: string): string => {
  const words = key
    .split(".")
    .map((part) =>
      part
        .replaceAll("_", " ")
        .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
        .toLowerCase()
        .replaceAll(/\bid\b/gu, "ID")
    )
    .join(" › ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Whether a recorded value is an identifier to set in mono and copy: one word, long enough to mistype. */
const isIdentifier = (value: string): boolean =>
  value.length >= 12 && !/\s/u.test(value);

/**
 * The record as the JSON export holds it (core's audit-rpc.ts
 * `jsonRecord`): its event only as `eventJson`, the bytes that were
 * hashed, never read and written again, so a copy checks as the export
 * does.
 */
const recordValue = ({
  event: _parsed,
  ...exported
}: AuditRecord): Omit<AuditRecord, "event"> => exported;

/** The detail keys that say how the event ended, the first one recorded said once as its outcome. */
const outcomeKeys = ["outcome", "ok", "result"] as const;

const styles = stylex.create({
  // Fill the Sheet viewport so SidePanel's internal scroller overflows and scrolls.
  panel: {
    flexGrow: 1,
    minHeight: 0,
    height: "100%",
  },
  // The record as JSON, folded at the foot, inset as the sections are.
  raw: {
    display: "grid",
    gap: space["2"],
    paddingInline: space.sidePanelPadding,
    paddingBlock: space["4"],
  },
  steps: { display: "inline-flex", gap: space["1"] },
});

/** One fact, set in mono and copyable where it is an identifier. */
const fact = (
  id: string,
  label: string,
  value: ReactNode,
  options: { mono?: boolean; copyable?: boolean } = {}
): KeyValueItem => ({
  id,
  label,
  value,
  ...(options.mono === true ? { mono: true } : {}),
  ...(options.copyable === true ? { copyable: true } : {}),
});

/** An identifier: mono, to copy. */
const idFact = (id: string, label: string, value: string): KeyValueItem =>
  fact(id, label, value, { mono: true, copyable: true });

/** A moment to the second, with the viewer's time zone named. */
const fullTime = (iso: string): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));

/** The words for a recorded value: yes or no, a number as recorded, an identifier in mono. */
const useValueWords = () => {
  const { t } = useLingui();
  return (id: string, label: string, value: AuditDetailValue): KeyValueItem => {
    if (typeof value === "boolean") {
      return fact(id, label, value ? t`Yes` : t`No`);
    }
    if (value === null) {
      return fact(id, label, "");
    }
    const text = String(value);
    return typeof value === "string" && isIdentifier(text)
      ? idFact(id, label, text)
      : fact(id, label, text, { mono: typeof value === "string" });
  };
};

/** What happened and when, and how it is filed: the facts an auditor asks first. */
const useEventFacts = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return (record: AuditRecord): KeyValueItem[] => {
    const { event } = record;
    const facts: KeyValueItem[] = [];
    if (event !== null) {
      facts.push(
        fact("when", t`When`, fullTime(event.at)),
        idFact("utc", t`When, in UTC`, event.at)
      );
    }
    facts.push(
      idFact("logged", t`Logged, in UTC`, record.receivedAt),
      fact(
        "type",
        t`Type`,
        record.type === null ? t`Other` : i18n._(typeLabels[record.type])
      )
    );
    if (event === null) {
      return facts;
    }
    facts.push(idFact("action", t`Action`, event.action));
    const outcome = outcomeKeys.find((key) => key in event.detail);
    if (outcome !== undefined) {
      const value = event.detail[outcome] ?? null;
      facts.push(
        typeof value === "boolean"
          ? fact("outcome", t`Outcome`, value ? t`Succeeded` : t`Failed`)
          : valueWords("outcome", t`Outcome`, value)
      );
    }
    facts.push(
      fact(
        "source",
        t`Recorded by`,
        event.source === "connect" ? t`Connections service` : t`Platform`
      ),
      idFact("event", t`Event ID`, event.id)
    );
    if (event.requestId !== undefined) {
      facts.push(idFact("request", t`Request ID`, event.requestId));
    }
    return facts;
  };
};

/** The words for who did it, by their kind. */
const useKindWord = () => {
  const { t } = useLingui();
  return (event: AuditEvent): string => {
    switch (event.actor.type) {
      case "person": {
        return t`Person`;
      }
      case "staff": {
        return t`Grasp staff`;
      }
      case "agent":
      case "teammate": {
        return t`Agent`;
      }
      case "app": {
        return t`App`;
      }
      case "workflow": {
        return t`Workflow run`;
      }
      case "system": {
        return t`Grasp itself`;
      }
      default: {
        return event.actor satisfies never;
      }
    }
  };
};

/** Who did it, of what kind, by their ID, and for whom, through what and in which App or run. */
const useWhoFacts = () => {
  const { t } = useLingui();
  const kindWord = useKindWord();
  return (event: AuditEvent, directory: Directory): KeyValueItem[] => {
    const { actor } = event;
    const { label, id } = actorOf(actor, directory);
    const facts: KeyValueItem[] = [
      fact("actor", t`Actor`, label),
      fact("kind", t`Kind`, kindWord(event)),
    ];
    if (id !== undefined) {
      facts.push(idFact("actor-id", t`Actor ID`, id));
    }
    if (actor.type === "agent") {
      facts.push(
        fact("for", t`On behalf of`, personName(directory, actor.onBehalfOf)),
        idFact("for-id", t`On behalf of, by ID`, actor.onBehalfOf)
      );
    }
    if (actor.type === "person" || actor.type === "agent") {
      const { via } = actor;
      if (via !== undefined) {
        facts.push(fact("via", t`Through`, chatPlatformName(via)));
      }
    }
    if (actor.type === "staff" && actor.via === "console") {
      facts.push(fact("via", t`Through`, t`Grasp's admin`));
    }
    if ("appId" in actor) {
      const app = actor.appId;
      facts.push(
        fact(
          "app",
          t`App`,
          <TextLink asChild>
            <Link params={{ app }} to="/apps/$app">
              {appName(directory, app)}
            </Link>
          </TextLink>
        )
      );
    }
    if (actor.type === "workflow") {
      const workflow = actor.workflowId;
      facts.push(
        fact(
          "workflow",
          t`Workflow`,
          <TextLink asChild>
            <Link params={{ workflow }} to="/workflows/$workflow">
              {workflow}
            </Link>
          </TextLink>,
          { mono: true }
        ),
        idFact("run", t`Run ID`, actor.runId)
      );
      if (actor.rootRunId !== undefined) {
        facts.push(idFact("root-run", t`Started by run`, actor.rootRunId));
      }
    }
    return facts;
  };
};

/** Every detail the event recorded, its model call and cost, and what it read from. */
const useDetailFacts = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return (event: AuditEvent): KeyValueItem[] => {
    // The outcome is said with what happened, once.
    const outcome = outcomeKeys.find((key) => key in event.detail);
    const facts: KeyValueItem[] = Object.entries(event.detail)
      .filter(([key]) => key !== outcome)
      .map(([key, value]) => valueWords(`detail-${key}`, keyWords(key), value));
    if (event.model !== undefined) {
      const { provider, model, inputTokens, outputTokens } = event.model;
      const input = new Intl.NumberFormat(i18n.locale).format(inputTokens);
      const output = new Intl.NumberFormat(i18n.locale).format(outputTokens);
      facts.push(
        fact("model", t`Model`, `${provider} ${model}`, { mono: true }),
        fact("tokens", t`Tokens`, t`${input} in, ${output} out`)
      );
    }
    if (event.cost !== undefined) {
      facts.push(
        fact(
          "cost",
          t`Cost`,
          new Intl.NumberFormat(i18n.locale, {
            style: "currency",
            currency: event.cost.currency,
          }).format(event.cost.amount)
        )
      );
    }
    for (const [at, resource] of event.provenance.entries()) {
      facts.push(idFact(`read-${at}`, t`Read from`, resource));
    }
    return facts;
  };
};

/** Its place in the tamper-evident chain: whether it checks out, where it stands, and its hashes. */
const useIntegrity = () => {
  const { t } = useLingui();
  return (record: AuditRecord): KeyValueItem[] => [
    fact(
      "verified",
      t`Verified`,
      record.verified
        ? t`Yes: it is unchanged and links to the event before it.`
        : t`No: it was changed, or doesn't link to the event before it.`
    ),
    fact("position", t`Position`, String(record.seq), { mono: true }),
    fact("version", t`Hash format`, String(record.version), { mono: true }),
    idFact("hash", t`Hash`, record.hash),
    idFact("previous", t`Previous hash`, record.prevHash),
  ];
};

/**
 * One event's details, on the library's Inspector panel, in a sheet over
 * the trail (`framed` off). `onClose` closes the sheet; `onNewer` and
 * `onOlder` step to the next event on the page, where there is one.
 */
export const EventInspector = ({
  record,
  directory,
  framed,
  onClose,
  onNewer,
  onOlder,
}: {
  record: AuditRecord;
  directory: Directory;
  framed: boolean;
  onClose?: () => void;
  onNewer?: () => void;
  onOlder?: () => void;
}) => {
  const { t, i18n: page } = useLingui();
  // A section's name inside the panel's own sentences, lower case as the
  // library has it, but for German, whose nouns keep their capital.
  const inSentence = (label: string): string =>
    page.locale === "de" ? label : label.toLocaleLowerCase(page.locale);
  const navigate = useNavigate();
  const eventFacts = useEventFacts();
  const whoFacts = useWhoFacts();
  const detailFacts = useDetailFacts();
  const integrity = useIntegrity();
  const { event } = record;
  const raw = recordValue(record);
  const sections: InspectorSection[] = [
    { id: "event", title: t`Event`, facts: eventFacts(record) },
  ];
  if (event !== null) {
    const { id } = actorOf(event.actor, directory);
    sections.push({
      id: "who",
      title: t`Who`,
      facts: whoFacts(event, directory),
      ...(id === undefined
        ? {}
        : {
            action: (
              <Button
                onClick={() => {
                  void navigate({
                    to: "/settings/audit",
                    search: { actor: id },
                  });
                }}
                size="xs"
                variant="ghost"
              >
                <Icon icon={SearchIcon} />
                {t`Their events`}
              </Button>
            ),
          }),
    });
    const { target } = event;
    if (target !== undefined) {
      sections.push({
        id: "about",
        title: t`About`,
        facts: [
          fact("target-type", t`Kind`, target.type, { mono: true }),
          idFact("target-id", t`ID`, target.id),
        ],
        action: (
          <Button
            onClick={() => {
              void navigate({
                to: "/settings/audit",
                search: { target: target.id },
              });
            }}
            size="xs"
            variant="ghost"
          >
            <Icon icon={SearchIcon} />
            {t`Events about this`}
          </Button>
        ),
      });
    }
    const details = detailFacts(event);
    sections.push({
      id: "details",
      title: t`Details`,
      ...(details.length === 0
        ? { text: t`This event recorded nothing more.` }
        : { facts: details }),
      action: (
        <Button
          onClick={() => {
            void navigate({
              to: "/settings/audit",
              search: { action: event.action },
            });
          }}
          size="xs"
          variant="ghost"
        >
          <Icon icon={SearchIcon} />
          {t`Find similar`}
        </Button>
      ),
    });
  }
  sections.push({
    id: "integrity",
    title: t`Integrity`,
    facts: integrity(record),
  });
  return (
    <Inspector
      actions={
        <>
          <span {...stylex.props(styles.steps)}>
            <Button
              aria-label={t`Newer event`}
              disabled={onNewer === undefined}
              onClick={onNewer}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={ChevronUpIcon} />
            </Button>
            <Button
              aria-label={t`Older event`}
              disabled={onOlder === undefined}
              onClick={onOlder}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={ChevronDownIcon} />
            </Button>
          </span>
          <CopyButton
            aria-label={t`Copy the record as the JSON export holds it`}
            size="icon-sm"
            value={() => JSON.stringify(raw)}
            variant="ghost"
          />
        </>
      }
      aria-label={t`Event details`}
      description={fullTime(record.receivedAt)}
      footer={
        <div {...stylex.props(styles.raw)}>
          {record.verified &&
          event?.source === "core" &&
          event.action === "app.removed" &&
          event.target?.type === "app" &&
          typeof event.detail.name === "string" &&
          event.detail.name !== "" ? (
            <AppDataConfirmation
              key={event.id}
              action="eraseRemoved"
              app={{ id: event.target.id, name: event.detail.name }}
            />
          ) : null}
          <Collapsible>
            <CollapsibleTrigger>{t`The record as JSON`}</CollapsibleTrigger>
            <CollapsibleContent>
              <JsonBlock title={t`As an export holds it`} value={raw} />
            </CollapsibleContent>
          </Collapsible>
        </div>
      }
      framed={framed}
      {...(event === null ? {} : { icon: actorIcon(event.actor) })}
      labels={{
        add: t({ message: "Add", context: "a panel section's action" }),
        addTo: (label) => {
          const section = inSentence(label);
          return t`Add ${section}`;
        },
        none: t`Not set`,
        remove: (name) => t`Remove ${name}`,
        showAll: (label) => {
          const section = inSentence(label);
          return t`Show all the ${section}`;
        },
        views: t`Views`,
      }}
      sections={sections}
      style={styles.panel}
      title={entryWords(event)}
      {...(onClose === undefined ? {} : { onClose })}
    />
  );
};
