import { appLimits } from "@grasp-os/shared/app-limits";
import type {
  App,
  AppAnswerer,
  AppChanges,
  ViewedApp,
} from "@grasp-os/shared/apps";
import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle,
} from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon, LinkIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactElement } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { IntegrationRow } from "../connections/integration-row.tsx";
import { integrationsOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { timeoutMs, withTimeout } from "../core.ts";
import type { Session } from "../core.ts";
import { readPeople, readTeams } from "../directory.ts";
import { DraftHistory } from "../drafts/draft-history.tsx";
import { Sharing } from "../drafts/sharing.tsx";
import { StatusBadge } from "../drafts/status-badge.tsx";
import { formatDateTime, formatList } from "../format.ts";
import { PageBanner } from "../frame/page-banner.tsx";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { SavedField } from "../frame/saved-field.tsx";
import { decidesRequests } from "../inbox/waiting.ts";
import { InstructionFileEditor } from "../settings/instruction-file.tsx";
import { RowAlert, SettingRow, SettingsGroup } from "../settings/section.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { AppAccessRequests } from "./app-access-requests.tsx";
import { AppDataConfirmation } from "./app-data-confirmation.tsx";
import { ExportDefinition } from "./app-export.tsx";
import { AppIntegrations } from "./app-integrations.tsx";
import { AppLinkDialog, linkAddress } from "./app-own-link.tsx";
import { AppOwner } from "./app-owner.tsx";
import { RemoveApp, removesApp } from "./app-remove.tsx";
import { appSharingMode, buildsApp } from "./app-role.ts";
import { ArchiveDialog, useStatusMove, useStatusNote } from "./app-status.tsx";
import { AppWebhooks, WebhookList } from "./app-webhooks.tsx";
import { AppWorkflows } from "./app-workflows.tsx";
import { catalogOrNone, connectionsOrEmpty } from "./binding-connect.ts";
import { SaveAsBlueprint } from "./blueprints.tsx";
import { ResourceBindings } from "./resource-bindings.tsx";
import type { ResourcesPage } from "./resource-bindings.tsx";
import { settingsRail } from "./settings-rail.stylex.ts";
import { SettingsRail } from "./settings-rail.tsx";
import { shownSections } from "./settings-sections.ts";
import type { AppSettingsSection } from "./settings-sections.ts";
import { useAppRead } from "./use-app-read.ts";
import type { AppRead } from "./use-app-read.ts";

// Everything about an App besides the App itself, in one place, grouped
// plainly, a section at a time: what it is called and where it stands
// (General), whom it is shared with (Sharing), its History (unpublished
// changes and published versions), its connections (with the workflows it
// binds) and its webhooks. Its builders reach it beside the chat in
// the App's workspace (app-workspace.tsx); anyone else who opens the
// App, from the live App's bar (_shell.apps.$app_.settings.tsx). Each
// section reads what it shows as it opens (use-app-read.ts), so one
// that is slow or refused leaves the others; core checks every change.
// The sections stand one under the other beside the one open, as Grasp's
// own Settings list theirs (settings-rail.tsx), and General's groups are a
// Settings page's (settings/section.tsx): what can't be taken back on its
// own at the foot.

/**
 * That a section shows what was read before, a latest re-read of one of
 * its `reads` having failed: why, and a way to read every failed one
 * again. Nothing while none failed.
 */
const RefreshFailed = ({
  part,
  reads,
}: {
  /** Which part of the settings it is about, for its banner's cause. */
  part: string;
  reads: readonly (AppRead<unknown> | undefined)[];
}) => {
  const { t } = useLingui();
  const failed = reads.flatMap((read) => read?.refresh ?? []);
  return (
    <PageBanner
      cause={`app-refresh-failed:${part}`}
      shows={failed.length > 0}
      variant="warning"
    >
      <AlertTitle>{t`Couldn't refresh. This may be out of date.`}</AlertTitle>
      <AlertAction>
        <Button
          onClick={() => {
            for (const { retry } of failed) {
              retry();
            }
          }}
          size="xs"
          variant="outline"
        >
          {t`Try again`}
        </Button>
      </AlertAction>
    </PageBanner>
  );
};

/**
 * What a section shows of a read: a skeleton while it comes, why it
 * didn't, or `children` once it did, over a note while a re-read failed
 * unless the section notes that once for all its reads (`notedAbove`).
 */
export const Read = <T,>({
  part,
  read,
  notedAbove = false,
  children,
}: {
  /** Which part of the settings it reads, for its note's cause. */
  part: string;
  read: AppRead<T> | undefined;
  notedAbove?: boolean;
  children: (data: T) => ReactElement;
}) => {
  if (read === undefined) {
    return <LoadingLines />;
  }
  if (read.state !== "ready") {
    // The section reads again as the router does (useAppRead): Try again's own.
    return <NotLoadedState heading="h3" page={read} />;
  }
  return (
    <>
      {notedAbove ? null : <RefreshFailed part={part} reads={[read]} />}
      {children(read.data)}
    </>
  );
};

// How wide the open section grows in its pane: Damsko has no token for a
// settings page's measure.
const SETTINGS_MEASURE = "48rem";
const INTEGRATION_MIN = "20rem";

const styles = stylex.create({
  // The container the list of sections asks whether it has room beside
  // the open one (settings-rail.tsx).
  settings: {
    containerType: "inline-size",
    containerName: "settings",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // The stage split in two, edge to edge, as Code and Data split it: the
  // list of sections in its column at the start, the open one in what is
  // left; else the list a row over the section.
  layout: {
    display: "grid",
    flexGrow: 1,
    minHeight: 0,
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [settingsRail.beside]: `${settingsRail.width} minmax(0, 1fr)`,
    },
    gridTemplateRows: {
      default: "auto minmax(0, 1fr)",
      [settingsRail.beside]: "minmax(0, 1fr)",
    },
  },
  // What scrolls: the open section, to the card's edge, the list staying.
  pane: { minHeight: 0, minWidth: 0, overflowY: "auto" },
  // The open section in the pane's middle, its groups a step apart, as a
  // Settings page's. In from the pane's edges as the reference's app shell
  // sets every page in (28px under the bar, 24px at the sides), with its
  // usual room at its end.
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space[8],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: `calc(${SETTINGS_MEASURE} + 2 * ${space[6]})`,
    marginInline: "auto",
    paddingTop: `calc(${space[7]} + ${space[2]})`,
    paddingInline: space[6],
    paddingBottom: space[10],
  },
  // A settings page has its way back above it, with its own room.
  columnPageTop: { paddingTop: space[3] },
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[3],
    minWidth: 0,
  },
  // A fact's value, or the link and its button, from the start of the
  // row's control column, as the reference's fact rows stand: a Field's
  // row puts a narrower control at the column's end.
  value: { justifySelf: "stretch" },
  sections: { display: "flex", flexDirection: "column", gap: space[8] },
  // Two columns once there is room for both: Damsko has no token for a
  // list item's measure.
  integrations: {
    display: "grid",
    gridTemplateColumns: `repeat(auto-fill, minmax(min(${INTEGRATION_MIN}, 100%), 1fr))`,
    columnGap: space[10],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

// --- General -------------------------------------------------------------

/** Nobody in particular, as the "Made for" picker's value. */
const nobody = "nobody";

/** A member reference as one picker value: `person:<id>` or `team:<id>`. */
const refValue = ({ type, id }: { type: string; id: string }): string =>
  `${type}:${id}`;

/** Archive (asking first) or Restore, as a row of what puts it away, for its builders. */
const PuttingAway = ({ app }: { app: App }) => {
  const { t } = useLingui();
  const { busy, failure, move } = useStatusMove(app.id);
  const [archiving, setArchiving] = useState(false);
  const { archived } = app;
  const restoreHelp =
    app.currentVersion === null
      ? t`This App will return as a draft. Only its builders with access to all its data sources can open it.`
      : t`Restoring brings the published version back online and enables its triggers. People it’s shared with can use it again if they still have access to all its data sources.`;
  return (
    <SettingRow
      error={failure}
      help={
        archived
          ? restoreHelp
          : t`Archiving takes this App offline, stops its triggers and cancels unfinished runs.`
      }
      label={archived ? t`Restore` : t`Archive`}
    >
      {archived ? (
        <Button
          disabled={busy}
          onClick={() => {
            move("restore");
          }}
          size="sm"
          variant="outline"
        >
          {t`Restore`}
        </Button>
      ) : (
        <Button
          disabled={busy}
          onClick={() => {
            setArchiving(true);
          }}
          size="sm"
          variant="outline"
        >
          <Icon icon={ArchiveIcon} />
          {app.currentVersion === null
            ? t`Archive`
            : t`Archive and take offline`}
        </Button>
      )}
      <ArchiveDialog
        name={app.name}
        onArchive={() => {
          setArchiving(false);
          move("archive");
        }}
        onOpenChange={setArchiving}
        open={archiving}
      />
    </SettingRow>
  );
};

/** What General reads: whom it is shared with, names, and who may answer for it. */
interface GeneralRead {
  members: SubjectMember[];
  people: ReadonlyMap<string, string>;
  /**
   * Who may answer for it, as core decides (`apps.answerers`); null when
   * that couldn't be read in time, never an empty list mistaken for
   * nobody else.
   */
  answerers: AppAnswerer[] | null;
}

const answerersOrFailed = async (
  session: Session,
  app: string
): Promise<AppAnswerer[] | null> => {
  try {
    return await withTimeout(session.apps.answerers(app), timeoutMs);
  } catch {
    return null;
  }
};

/** General's read; everyone's names only for an admin, who may list members. */
const readGeneral =
  (admin: boolean) =>
  async (session: Session, app: string): Promise<GeneralRead> => {
    const [members, people, answerers] = await Promise.all([
      session.apps.members.list(app),
      admin ? readPeople(session) : Promise.resolve(new Map<string, string>()),
      answerersOrFailed(session, app),
    ]);
    return { members, people, answerers };
  };

const readGeneralAsAdmin = readGeneral(true);
const readGeneralAsMember = readGeneral(false);

/** The App's own address, and setting it, for its builders. */
const OwnLink = ({ app }: { app: App }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <div {...stylex.props(styles.line, styles.value)}>
      <Text as="span" size="sm" color="muted">
        {app.link === null ? t`None yet` : linkAddress(app.link)}
      </Text>
      <Button
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={LinkIcon} />
        {t`Set the link`}
      </Button>
      <AppLinkDialog app={app} onOpenChange={setOpen} open={open} />
    </div>
  );
};

/** The App's instruction file, as its builders read it to edit. */
const readAppInstructions = async (session: Session, app: string) =>
  await session.instructions.read({ scope: "app", appId: app });

/** What chats about the App start with, for its builders to change. */
const AppInstructions = ({ app }: { app: ViewedApp }) => {
  const { t } = useLingui();
  const read = useAppRead(app.id, readAppInstructions);
  return (
    <SettingsGroup
      description={t`What a builder’s chat about this App starts with. Only its builders read and change it.`}
      title={t`Instructions`}
    >
      <Read part="instructions" read={read}>
        {(saved) => (
          <InstructionFileEditor
            description={t`How this App is built and what to keep in mind when changing it.`}
            file={{ scope: "app", appId: app.id }}
            label={t`Instructions for this App`}
            labelHidden
            saved={saved}
          />
        )}
      </Read>
    </SettingsGroup>
  );
};

/** Its definition as a file and its version as a blueprint, once it has a version. */
const Copies = ({ app, identity }: { app: ViewedApp; identity: Identity }) => {
  const { t } = useLingui();
  const { currentVersion } = app;
  return (
    <SettingsGroup
      description={t`Its definition to keep or move, and a blueprint others can start from.`}
      flush={currentVersion !== null}
      title={t`Copies`}
    >
      {currentVersion === null ? (
        <Text size="sm" color="muted">
          {t`Once it has a version, it can be copied.`}
        </Text>
      ) : (
        <FieldGroup>
          <SettingRow
            help={t`Its current version and the workflows it uses, in one file to keep or move.`}
            label={t({
              message: "Definition",
              context: "an app's definition, exported as a file",
            })}
          >
            <ExportDefinition app={app} />
          </SettingRow>
          {canBuild(identity.role) ? (
            <SettingRow
              help={t`New apps can start from its current version, with none of its data.`}
              label={t({
                message: "Blueprint",
                context: "an app's version that new apps start from",
              })}
            >
              <SaveAsBlueprint
                app={app.id}
                name={app.name}
                version={currentVersion}
              />
            </SettingRow>
          ) : null}
        </FieldGroup>
      )}
    </SettingsGroup>
  );
};

/**
 * What can't be taken back, or puts the App away, at the foot of General
 * on its own: an admin's reset of its data, archiving it, deleting it.
 */
const DangerZone = ({
  app,
  identity,
}: {
  app: ViewedApp;
  identity: Identity;
}) => {
  const { t } = useLingui();
  return (
    <SettingsGroup flush title={t`Danger zone`}>
      <FieldGroup>
        {app.archived || !isAdmin(identity.role) ? null : (
          <SettingRow
            help={t`Only an admin resets an App’s data: every record goes for good, and its current version runs again with no records.`}
            label={t`Its data`}
          >
            <AppDataConfirmation action="reset" app={app} />
          </SettingRow>
        )}
        <PuttingAway app={app} />
        {removesApp(app, identity) ? (
          <SettingRow
            help={t`It is gone for good, with its pages, versions and members.`}
            label={t`Delete`}
          >
            <RemoveApp app={app} identity={identity} />
          </SettingRow>
        ) : null}
      </FieldGroup>
    </SettingsGroup>
  );
};

/** What only its builders do with the App: its instructions, copies of it, and what can't be taken back. */
const ForBuilders = ({
  app,
  identity,
}: {
  app: ViewedApp;
  identity: Identity;
}) => (
  <>
    {/* Archived, it is read-only: its file waits for a restore. */}
    {app.archived ? null : <AppInstructions app={app} />}
    <Copies app={app} identity={identity} />
    <DangerZone app={app} identity={identity} />
  </>
);

/** Where an App's settings are: beside the chat in its workspace, or on their own page. */
type SettingsWithin = "workspace" | "page";

/** How many of whom it is shared with are named before the rest are counted. */
const NAMED = 3;

/**
 * Who opens the App, at a glance, as one row: where it stands (a badge,
 * and what that means while it is a draft or archived), whom it is shared
 * with, a few by name and the rest counted, and the way to Sharing, which
 * keeps the chat, the environment and the preview's width in the
 * workspace.
 */
const AccessRow = ({
  app,
  members,
  nameOf,
  within,
}: {
  app: ViewedApp;
  members: readonly SubjectMember[];
  nameOf: (member: SubjectMember) => string;
  within: SettingsWithin;
}) => {
  const { t } = useLingui();
  const note = useStatusNote(app);
  const named = members.slice(0, NAMED).map((member) => {
    if (member.type === "person") {
      return nameOf(member);
    }
    const team = nameOf(member);
    return t`${team} (team)`;
  });
  const rest = members.length - named.length;
  const who =
    rest === 0
      ? named
      : [...named, t`${plural(rest, { one: "# more", other: "# more" })}`];
  // The badge names whom it is shared with once a version is live, as the
  // App's bar says it; before then, or archived, the names stand beside it.
  const live = app.currentVersion !== null && !app.archived;
  let summary: string | undefined;
  if (members.length === 0) {
    summary = t`Not shared yet`;
  } else if (!live) {
    summary = formatList(who);
  }
  const label = buildsApp(app) ? t`Manage` : t`See all`;
  return (
    <Field orientation="responsive">
      <FieldContent>
        <FieldTitle>{t`Access`}</FieldTitle>
        <FieldDescription>
          {note ??
            t`Even owners and admins can lose access to this App when a data source is restricted.`}
        </FieldDescription>
      </FieldContent>
      <div {...stylex.props(styles.line, styles.value)}>
        <StatusBadge
          archived={app.archived}
          live={app.currentVersion}
          who={who}
        />
        {summary === undefined ? null : (
          <Text as="span" size="sm">
            {summary}
          </Text>
        )}
        <Button asChild size="sm" variant="outline">
          {within === "workspace" ? (
            <Link
              params={{ app: app.id }}
              replace
              search={(held) => ({
                chat: held.chat,
                env: held.env,
                width: held.width,
                view: "settings",
                section: "sharing",
              })}
              to="/apps/$app"
            >
              {label}
            </Link>
          ) : (
            <Link
              params={{ app: app.id }}
              replace
              search={{ section: "sharing" }}
              to="/apps/$app/settings"
            >
              {label}
            </Link>
          )}
        </Button>
      </div>
    </Field>
  );
};

const GeneralForm = ({
  app,
  read,
  identity,
  builds,
  within,
}: {
  app: ViewedApp;
  read: GeneralRead;
  identity: Identity;
  builds: boolean;
  within: SettingsWithin;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  // Which card the last change was made in, where its failure shows.
  const [changedIn, setChangedIn] = useState<"about" | "access">("about");
  const { members, people, answerers: eligible } = read;
  const change = (changes: AppChanges): void => {
    setChangedIn(
      "name" in changes || "description" in changes ? "about" : "access"
    );
    void run(async (session) => {
      await changeThenRefresh(
        async () => await session.apps.update(app.id, changes),
        async () => {
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  // Names from whom it is shared with, who may answer for it, and, for an
  // admin, everyone's.
  const names = new Map(people);
  for (const member of members) {
    if (member.type === "person" && member.name !== null) {
      names.set(member.id, member.name);
    }
  }
  for (const { id, name } of eligible ?? []) {
    names.set(id, name);
  }
  const personName = (userId: string): string => names.get(userId) ?? userId;
  const nameOf = (member: SubjectMember): string =>
    member.name ??
    (member.type === "person" ? personName(member.id) : member.id);
  // Whom it may be made for: a person or team it is shared with.
  const current = app.audience === null ? nobody : refValue(app.audience);
  const audiences = [
    { value: nobody, label: t`Nobody in particular` },
    ...members.map((member) => ({
      value: refValue(member),
      label: nameOf(member),
    })),
  ];
  // One it is made for that it is no longer shared with, as named.
  if (
    !audiences.some(({ value }) => value === current) &&
    app.audience !== null
  ) {
    audiences.push({
      value: current,
      label:
        app.audience.type === "team"
          ? t`A team it is no longer shared with`
          : t`Someone it is no longer shared with`,
    });
  }
  const disabled = !builds || busy;
  const person = names.get(app.owner);
  const date = formatDateTime(app.createdAt);
  const failed = (card: "about" | "access") =>
    failure === undefined || changedIn !== card ? null : (
      <RowAlert variant="destructive">{failure}</RowAlert>
    );
  return (
    <>
      {/* Who made it and when, under the group's title, not loose on the
          page over it. */}
      <SettingsGroup
        description={
          person === undefined
            ? t`Made on ${date}.`
            : t`Made by ${person} on ${date}.`
        }
        flush
        title={t`About`}
      >
        <FieldGroup>
          <SettingRow label={t`Name`}>
            <SavedField
              maxLength={appLimits.nameLength}
              onSave={(name) => {
                // A name can't be emptied.
                if (name !== null) {
                  change({ name });
                }
              }}
              readOnly={!builds || busy}
              value={app.name}
            />
          </SettingRow>
          <SettingRow
            help={
              builds
                ? t`Describe what it does in one sentence of 5–7 words.`
                : undefined
            }
            label={t({
              message: "What it is for",
              context: "what an app is for, in a sentence",
            })}
          >
            <SavedField
              maxLength={appLimits.descriptionLength}
              multiline
              onSave={(description) => {
                change({ description: description ?? "" });
              }}
              readOnly={!builds || busy}
              value={app.description}
            />
          </SettingRow>
          {builds && !app.archived ? (
            <Field orientation="responsive">
              <FieldContent>
                <FieldTitle>{t`Link`}</FieldTitle>
              </FieldContent>
              <OwnLink app={app} />
            </Field>
          ) : null}
          {failed("about")}
        </FieldGroup>
      </SettingsGroup>
      <SettingsGroup flush title={t`Access and ownership`}>
        <FieldGroup>
          <AccessRow
            app={app}
            members={members}
            nameOf={nameOf}
            within={within}
          />
          <Field orientation="responsive">
            <FieldContent>
              <FieldTitle>
                {t({
                  message: "Owner",
                  context: "who answers for an app",
                })}
              </FieldTitle>
              <FieldDescription>
                {t`Who answers for the App: who is asked about it and decides what changes.`}
              </FieldDescription>
            </FieldContent>
            {/* The platform's one owner control, as a workflow's line has it. */}
            <AppOwner
              // Not read for someone who doesn't build it, who only looks.
              answerers={builds ? eligible : (eligible ?? [])}
              disabled={disabled}
              onPick={(responsible) => {
                change({ responsible });
              }}
              onRetry={() => {
                void router.invalidate();
              }}
              owner={{
                id: app.responsible,
                name: personName(app.responsible),
              }}
            />
          </Field>
          <SettingRow
            help={t`Shown with the App. It opens the App to nobody: who may use it is who it is shared with.`}
            label={t`Made for`}
          >
            <Select
              disabled={disabled}
              items={audiences}
              onValueChange={(value: unknown) => {
                if (typeof value !== "string") {
                  return;
                }
                const member = members.find((each) => refValue(each) === value);
                change({
                  audience:
                    member === undefined
                      ? null
                      : { type: member.type, id: member.id },
                });
              }}
              value={current}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
          </SettingRow>
          {failed("access")}
        </FieldGroup>
      </SettingsGroup>
      {builds ? (
        <ForBuilders app={app} identity={identity} />
      ) : (
        <Text size="sm" color="muted">
          {t`Only its builders change these settings.`}
        </Text>
      )}
    </>
  );
};

const General = ({
  app,
  identity,
  builds,
  within,
}: {
  app: ViewedApp;
  identity: Identity;
  builds: boolean;
  within: SettingsWithin;
}) => {
  const read = useAppRead(
    app.id,
    isAdmin(identity.role) ? readGeneralAsAdmin : readGeneralAsMember
  );
  return (
    <Read part="general" read={read}>
      {(loaded) => (
        <GeneralForm
          app={app}
          builds={builds}
          identity={identity}
          read={loaded}
          within={within}
        />
      )}
    </Read>
  );
};

// --- Sharing -------------------------------------------------------------

/** Only controls that work without reading the App or any of its versions. */
export const AppManagement = ({
  app,
  identity,
}: {
  app: ViewedApp;
  identity: Identity;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const loading = useRouterState({ select: (state) => state.isLoading });
  return (
    <div {...stylex.props(styles.pane)}>
      <div {...stylex.props(styles.column, styles.columnPageTop)}>
        <Alert variant="warning">
          <AlertTitle>{app.name}</AlertTitle>
          <AlertDescription>
            {t`You can manage this App, but Grasp can’t confirm access to all its data sources. Try again, then check your teams and connected accounts.`}
          </AlertDescription>
          <AlertAction>
            <Button
              onClick={() => {
                void router.invalidate({ sync: true });
              }}
              size="xs"
              status={loading ? "loading" : "idle"}
              variant="outline"
            >
              {t`Try again`}
            </Button>
          </AlertAction>
        </Alert>
        <Sharing
          identity={identity}
          owner={app.owner}
          subject={{ kind: "app", id: app.id }}
          mode="remove"
        />
        <DangerZone app={app} identity={identity} />
      </div>
    </div>
  );
};

// --- Connections ---------------------------------------------------------

/**
 * The integrations the App uses: those of the connections it asked to use
 * or may use now (its permissions), each with only those connections, so
 * its state is the App's, not the viewer's. A connection the App holds
 * that the viewer can't see (someone else's personal one, or one since
 * disconnected) isn't listed: core has no read of it for them.
 */
const readUsed = async (
  session: Session,
  app: string
): Promise<Integration[]> => {
  const [permissions, connections, catalog] = await Promise.all([
    session.permissions.list({ type: "app", appId: app }),
    session.connections.list(),
    // Only for names: a catalog slow to answer, or refused, leaves the
    // integrations by their IDs.
    catalogOrNone(session),
  ]);
  const used = new Set<string>(
    permissions.flatMap(({ object, status }) =>
      object.type === "connection" && status !== "revoked"
        ? [object.connectionId]
        : []
    )
  );
  return integrationsOf(catalog ?? [], connections)
    .map((integration) => ({
      ...integration,
      connections: integration.connections.filter(({ id }) => used.has(id)),
    }))
    .filter(({ connections: held }) => held.length > 0);
};

const readDeclared = async (session: Session, app: string) => {
  const [integrations, catalog] = await Promise.all([
    session.apps.integrations.list(app),
    // Only for names and what may be added: a catalog slow to answer, or
    // refused, leaves integrations by their IDs and nothing to add.
    catalogOrNone(session),
  ]);
  return { integrations, catalog };
};

/** The App's declared resources and their approvals, the teams to name them by, and for an admin what waits. */
const readResources =
  (decides: boolean) =>
  async (session: Session, app: string): Promise<ResourcesPage> => {
    const [review, pending, teams, connections, catalog] = await Promise.all([
      session.bindingApprovals.review(app),
      decides
        ? session.bindingApprovals.pendingOf({ type: "app", id: app })
        : [],
      readTeams(session),
      connectionsOrEmpty(session),
      catalogOrNone(session),
    ]);
    return { review, pending, teams, connections, catalog };
  };

const readResourcesAsAdmin = readResources(true);
const readResourcesAsBuilder = readResources(false);

const Connections = ({
  app,
  identity,
  builds,
}: {
  app: ViewedApp;
  identity: Identity;
  builds: boolean;
}) => {
  const { t } = useLingui();
  const decides = decidesRequests(identity);
  const declared = useAppRead(app.id, readDeclared);
  const used = useAppRead(app.id, readUsed);
  const resources = useAppRead(
    app.id,
    decides ? readResourcesAsAdmin : readResourcesAsBuilder
  );
  return (
    <div {...stylex.props(styles.sections)}>
      <RefreshFailed part="connections" reads={[declared, used, resources]} />
      <Read notedAbove part="connections" read={declared}>
        {({ integrations, catalog }) => (
          <AppIntegrations
            app={app}
            builds={builds}
            catalog={catalog}
            integrations={integrations}
          />
        )}
      </Read>
      {/* A card as the sections round it are, not a heading on the page. */}
      <Card size="sm" asChild>
        <section aria-label={t`Connected accounts in use`}>
          <CardHeader>
            <CardTitle level={3}>
              <Trans>Connected accounts in use</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Read notedAbove part="connections" read={used}>
              {(integrations) =>
                integrations.length === 0 ? (
                  <Text size="sm" color="muted">
                    <Trans>This App doesn&apos;t use a connection yet.</Trans>
                  </Text>
                ) : (
                  <div>
                    <ul {...stylex.props(styles.integrations)}>
                      {integrations.map((integration) => (
                        <IntegrationRow
                          identity={identity}
                          integration={integration}
                          key={integration.key}
                        />
                      ))}
                    </ul>
                  </div>
                )
              }
            </Read>
          </CardContent>
        </section>
      </Card>
      <AppAccessRequests app={app} decides={decides} />
      <Read notedAbove part="connections" read={resources}>
        {(page) => (
          <ResourceBindings builds={builds} decides={decides} page={page} />
        )}
      </Read>
      <AppWorkflows app={app} />
    </div>
  );
};

// --- Webhooks ------------------------------------------------------------

const readWebhooks = async (session: Session, app: string) =>
  await session.apps.webhooks.list(app);

const Webhooks = ({
  app,
  identity,
}: {
  app: ViewedApp;
  identity: Identity;
}) => {
  const read = useAppRead(app.id, readWebhooks);
  return (
    <AppWebhooks app={app.id}>
      <Read part="webhooks" read={read}>
        {(listed) => <WebhookList identity={identity} webhooks={listed} />}
      </Read>
    </AppWebhooks>
  );
};

// --- The settings --------------------------------------------------------

const SectionBody = ({
  section,
  app,
  identity,
  builds,
  within,
}: {
  section: AppSettingsSection;
  app: ViewedApp;
  identity: Identity;
  builds: boolean;
  within: SettingsWithin;
}) => {
  if (section === "general") {
    return (
      <General app={app} builds={builds} identity={identity} within={within} />
    );
  }
  if (section === "sharing") {
    return (
      <Sharing
        identity={identity}
        owner={app.owner}
        subject={{ kind: "app", id: app.id }}
        mode={appSharingMode(app)}
      />
    );
  }
  if (section === "history") {
    return (
      <DraftHistory
        builds={builds && !app.archived}
        identity={identity}
        live={app.currentVersion}
        subject={{ kind: "app", id: app.id }}
      />
    );
  }
  if (section === "connections") {
    return <Connections app={app} builds={builds} identity={identity} />;
  }
  return <Webhooks app={app} identity={identity} />;
};

/**
 * An App's settings: the sections `identity` sees as a list, and the one
 * open (`section`, or General) beside it, `within` the App's workspace or
 * on its settings page.
 */
export const AppSettings = ({
  app,
  identity,
  section: asked,
  within,
}: {
  app: ViewedApp;
  identity: Identity;
  section: AppSettingsSection | undefined;
  within: SettingsWithin;
}) => {
  const builds = buildsApp(app);
  const sections = shownSections(app, identity);
  // A section asked for by an address: there for whoever opens it;
  // anything else opens General.
  const section = asked ?? "general";
  return (
    <div {...stylex.props(styles.settings)}>
      <div {...stylex.props(styles.layout)}>
        <SettingsRail
          app={app.id}
          section={section}
          sections={sections}
          within={within}
        />
        <div {...stylex.props(styles.pane)}>
          <div
            {...stylex.props(
              styles.column,
              within === "page" && styles.columnPageTop
            )}
          >
            <SectionBody
              app={app}
              builds={builds}
              identity={identity}
              key={`${app.id}/${section}`}
              section={section}
              within={within}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
