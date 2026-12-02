import type {
  ConnectionToolChoice,
  ListedConnection,
  ToolChoice,
} from "@grasp-os/shared/connect";
import { isMemberAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { RowAlert } from "./app/rows.tsx";
import { useChange } from "./use-change.ts";

// What each tool of a connection to a connector or to Google Workspace or
// Microsoft 365 may do in chats (GRA-2383): Never, Read (a tool that only
// reads, run without asking) or Write (each use waits for its person).
// Its admin chooses for a shared connection, its owner for their own; a
// tool an admin blocked can't be allowed. Every tool starts on Never, so
// a connection none of whose tools is allowed says so, and every tool
// that only reads can be allowed as Read in one go. Core and connect
// decide who may and check each choice; the card shows what core has now.

const styles = stylex.create({
  // The section's name in the card's flush rows, on their inset, as the
  // card's other sections have it (brain-audience.tsx).
  head: {
    marginInline: space["4"],
    marginBlockStart: space["3"],
    marginBlockEnd: space["1"],
  },
  allow: {
    marginInline: space["4"],
    marginBlockEnd: space["3"],
  },
});

/**
 * Whether `identity` chooses what `connection`'s tools may do in chats:
 * a connector's or a native suite's, its admin's for a shared one, its
 * owner's for their own, never Grasp staff's.
 */
export const choosesTools = (
  connection: Pick<
    ListedConnection,
    "source" | "scope" | "ownerUserId" | "status"
  >,
  identity: Identity
): boolean =>
  (connection.source === "connector" || connection.source === "native") &&
  connection.status !== "disconnected" &&
  !identity.staff &&
  (connection.scope === "shared"
    ? isMemberAdmin(identity)
    : connection.ownerUserId === identity.userId);

/** `connection`'s tools with their choices, as core has them now. */
const readChoices = async (
  core: CoreConnection,
  connectionId: string,
  signal?: AbortSignal
): Promise<Loaded<ConnectionToolChoice[]>> =>
  await loadFromCore(
    core,
    async (session) =>
      await session.connections.connectionToolChoices(connectionId),
    signal
  );

/** What a tool may do in chats, for its admin or owner to choose. */
const ChoiceRow = ({
  tool,
  own,
  busy,
  onChoose,
}: {
  tool: ConnectionToolChoice;
  /** A person's own connection: a read of theirs is Read or Never. */
  own: boolean;
  busy: boolean;
  onChoose: (choice: ToolChoice) => void;
}) => {
  const { t } = useLingui();
  const { name } = tool;
  const choices = [
    { value: "never", label: t`Never` },
    ...(tool.readOnly ? [{ value: "read", label: t`Read` }] : []),
    ...(tool.readOnly && own ? [] : [{ value: "write", label: t`Write` }]),
  ];
  let kind = tool.readOnly ? t`Reads` : t`Changes`;
  if (tool.blocked) {
    kind = t`Blocked by an admin`;
  }
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{kind}</ItemDescription>
        {tool.description === null ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            {tool.description}
          </Text>
        )}
      </ItemContent>
      <ItemActions>
        <Select
          disabled={busy || tool.blocked}
          items={choices}
          onValueChange={(value: string | null) => {
            if (value === "never" || value === "read" || value === "write") {
              onChoose(value);
            }
          }}
          value={tool.blocked ? "never" : (tool.choice ?? "never")}
        >
          <SelectTrigger aria-label={t`What ${name} may do in chats`} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
      </ItemActions>
    </Item>
  );
};

/** What each of `connection`'s tools may do in chats, for its admin or owner. */
export const ToolChoices = ({
  connection,
  label,
}: {
  connection: ListedConnection;
  label: string;
}) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const { busy, failure, change } = useChange();
  const [read, setRead] = useState<Loaded<ConnectionToolChoice[]>>();
  const { id } = connection;
  useEffect(() => {
    const left = new AbortController();
    const load = async (): Promise<void> => {
      const answer = await readChoices(core, id, left.signal);
      if (!left.signal.aborted) {
        setRead(answer);
      }
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, id]);
  if (read === undefined) {
    return null;
  }
  const title = t`Tools in chats`;
  if (read.state !== "ready") {
    return (
      <section>
        <SectionHeader style={styles.head} size="sm" title={title} />
        <RowAlert variant="destructive">
          {notLoadedText(read, i18n) ?? ""}
        </RowAlert>
      </section>
    );
  }
  const tools = read.data;
  // A change, then what core has now, never a copy of the choice.
  const changed = (make: Parameters<typeof change>[0]): void => {
    void (async () => {
      await change(make);
      setRead(await readChoices(core, id));
    })();
  };
  const allowed = tools.filter(
    ({ choice, blocked }) =>
      !blocked && (choice === "read" || choice === "write")
  );
  const reads = tools.filter(
    ({ readOnly, blocked, choice }) => readOnly && !blocked && choice === null
  ).length;
  return (
    <section>
      <SectionHeader
        description={t`What the assistant may do with each tool of ${label} in a chat. Read runs without asking; each use of Write waits for its person to confirm.`}
        size="sm"
        style={styles.head}
        title={title}
      />
      {tools.length > 0 && allowed.length === 0 ? (
        <RowAlert variant="warning">
          {t`Nothing in ${label} can be used in chats yet: every tool is on Never until it is allowed here.`}
        </RowAlert>
      ) : null}
      {reads > 0 ? (
        <Button
          disabled={busy}
          onClick={() => {
            changed(async (session) => {
              await session.connections.allowReadTools(id);
            });
          }}
          size="sm"
          style={styles.allow}
          variant="outline"
        >
          {t`${plural(reads, { one: "Allow the # tool that only reads", other: "Allow the # tools that only read" })}`}
        </Button>
      ) : null}
      {tools.length === 0 ? (
        <RowAlert>{t`Its tools show here once its list is read.`}</RowAlert>
      ) : (
        <ItemGroup separated>
          {tools.map((tool) => (
            <ChoiceRow
              busy={busy}
              key={tool.name}
              own={connection.scope === "personal"}
              onChoose={(choice) => {
                changed(async (session) => {
                  await session.connections.setToolChoice({
                    connectionId: id,
                    tool: tool.name,
                    choice,
                  });
                });
              }}
              tool={tool}
            />
          ))}
        </ItemGroup>
      )}
      {failure === undefined ? null : (
        <RowAlert variant="destructive">{failure}</RowAlert>
      )}
    </section>
  );
};
