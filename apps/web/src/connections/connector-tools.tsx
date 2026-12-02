import type { ConnectorToolView, ToolClass } from "@grasp-os/shared/connect";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";

import type { Session } from "../core.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { SectionCard } from "./section-card.tsx";
import { useChange } from "./use-change.ts";

// A connector made from a URL, or Google Workspace or Microsoft 365
// (GRA-2383), as an admin sees its tools (GRA-2347): each
// by the name its server lists it under, what kind of tool it is by its
// class, the server's own description (its words, shown as text alone and
// cut to a line), and a switch that lets it through or blocks it. A
// blocked tool is offered to nobody and refused at the call; connect
// checks the role and audits the change, and the page is read again
// (`useChange`).

/** What kind of tool a class is, in plain words; null for a name no list holds now. */
const useKindOf = () => {
  const { t } = useLingui();
  return (toolClass: ToolClass | null): string => {
    switch (toolClass) {
      case "read-own":
      case "read-company":
      case "read-others": {
        return t`Reads`;
      }
      case "change-own":
      case "change-company": {
        return t`Changes`;
      }
      case "reach-others": {
        return t`Reaches other people`;
      }
      case "never": {
        return t`Grasp never runs it`;
      }
      case null: {
        return t`Not listed now`;
      }
      default: {
        return toolClass satisfies never;
      }
    }
  };
};

/** Blocks `tool`, or lets it through again, as the signed-in admin. */
type Block = (
  session: Session,
  tool: string,
  blocked: boolean
) => Promise<void>;

/** One tool: its name, its kind and description, and whether Grasp may use it. */
const ToolRow = ({
  block,
  tool,
  busy,
  change,
}: {
  block: Block;
  tool: ConnectorToolView;
  busy: boolean;
  change: ReturnType<typeof useChange>["change"];
}) => {
  const { t } = useLingui();
  const kindOf = useKindOf();
  const { name } = tool;
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{kindOf(tool.class)}</ItemDescription>
        {tool.description === null ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            {tool.description}
          </Text>
        )}
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={t`Let Grasp use ${name}`}
          checked={!tool.blocked}
          disabled={busy}
          onCheckedChange={(on) => {
            void change(
              async (session) => {
                await block(session, name, !on);
              },
              (reason) => {
                toast.error(reason);
              }
            );
          }}
        />
      </ItemActions>
    </Item>
  );
};

/** A connector's tools for an admin, each to block or let through; nothing for anyone else. */
export const ConnectorTools = ({
  connector,
  suite = false,
  signInHost,
  tools,
}: {
  /** The connector's id, or a suite's provider (`google`, `microsoft`). */
  connector: string;
  /**
   * Google Workspace or Microsoft 365, whose tools are this release's
   * (connect's `suite_blocked_tools`): blocked by its provider.
   */
  suite?: boolean;
  /** Where its people sign in (`CatalogEntry.signInHost`), seen as soon as it is added. */
  signInHost: string | undefined;
  /** The read of its tools; none for someone who isn't an admin. */
  tools: Loaded<ConnectorToolView[]> | undefined;
}) => {
  const { t } = useLingui();
  const { busy, change } = useChange();
  if (tools === undefined) {
    return null;
  }
  const block: Block = async (session, tool, blocked) => {
    await (suite
      ? session.connections.blockSuiteTool({
          provider: connector,
          tool,
          blocked,
        })
      : session.connections.blockConnectorTool({ connector, tool, blocked }));
  };
  const title = suite ? t`Its tools` : t`Tools its server lists`;
  const host = signInHost;
  const signsInAt =
    host === undefined ? undefined : t`People sign in at ${host}.`;
  // Where people sign in shows even when its tools can't be read.
  if (tools.state !== "ready") {
    return (
      <>
        {signsInAt === undefined ? null : (
          <Text color="muted" size="sm">
            {signsInAt}
          </Text>
        )}
        <PartNotLoaded page={tools} what={title} />
      </>
    );
  }
  const blocking = suite
    ? t`Turn a tool off to block it on every connection, a person's own too: nobody can allow it in chats, and Grasp refuses every call to it. Turned on again, it stays on Never on each connection until someone allows it there.`
    : t`Turn a tool off to block it: Grasp offers it to nobody and refuses every call to it. Turned on again, it stays on Never on each connection until someone allows it there.`;
  const description =
    signsInAt === undefined ? blocking : `${signsInAt} ${blocking}`;
  if (tools.data.length === 0) {
    return (
      <SectionCard description={description} title={title}>
        <Text color="muted" size="sm">
          {t`Its tools show here once someone connects it.`}
        </Text>
      </SectionCard>
    );
  }
  return (
    <SectionCard description={description} flush title={title}>
      <ItemGroup separated>
        {tools.data.map((tool) => (
          <ToolRow
            block={block}
            busy={busy}
            change={change}
            key={tool.name}
            tool={tool}
          />
        ))}
      </ItemGroup>
    </SectionCard>
  );
};
