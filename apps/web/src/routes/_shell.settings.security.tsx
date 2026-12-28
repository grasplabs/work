import type { OwnSession, SessionDevice } from "@grasp-os/shared/sign-in";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Icon, LaptopIcon, SmartphoneIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import {
  createFileRoute,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../core/change-then-refresh.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { formatDateTime } from "../format.ts";
import { BrandChrome, BrandFirefox, BrandSafari } from "../frame/brands.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { ChatAppsSection } from "../settings/chat-accounts.tsx";
import type { ChatAccounts } from "../settings/chat-accounts.tsx";
import { pendingChatLink } from "../settings/chat-link.ts";
import {
  SettingsError,
  SettingsGroup,
  TitleLine,
} from "../settings/section.tsx";
import { useHeldDialog } from "../workflows/held-dialog.ts";

// Settings › Security, as the library's Settings pattern has it: the
// Chat apps card, and the devices the person is signed in on, each with its
// kind's icon, this one marked. Each device but this one can be signed out
// here; this one signs out from the person menu. Core names no place a
// session signed in from. How they sign in isn't shown here: the
// organization sets that up (Settings › Company).
//
// The Chat apps card (settings/chat-accounts.tsx) holds the chat accounts
// linked to the person, as quiet rows when there are any, and deleting the
// person's conversations with Stephen in chat apps. A link a chat app sent,
// which lands here (routes/chat-link.tsx), stands above it while one waits
// in this tab. Devices show the newest ten, and all on a press.

/** What a session signed in on, in the page's language: "Chrome on macOS". */
const useDeviceName = ({ browser, system }: SessionDevice): string => {
  const { t } = useLingui();
  if (browser !== null && system !== null) {
    return t`${browser} on ${system}`;
  }
  return browser ?? system ?? t`Unknown device`;
};

/**
 * The browsers with a mark of their own, by the name core gives them
 * (core's http/user-agent.ts); any other (Edge, Opera) keeps the device's icon.
 */
const browserMarks: Partial<Record<string, IconData>> = {
  Chrome: BrandChrome,
  Firefox: BrandFirefox,
  Safari: BrandSafari,
};

const browserMark = (browser: string | null): IconData | undefined =>
  browser === null ? undefined : browserMarks[browser];

/** One device the person is signed in on, and a way to sign it out, after a yes, unless it is this one. */
const DeviceRow = ({ session }: { session: OwnSession }) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const time = formatDateTime(session.signedInAt);
  const device = useDeviceName(session.device);
  const mark = browserMark(session.device.browser);
  const dialog = useHeldDialog();
  const signOut = async (): Promise<void> => {
    // Gone either way once core answers: ended now, or ended already.
    // `sync` waits for the loader, so the row goes with its session.
    await changeThenRefresh(
      async () => {
        await core.withSession(
          async ({ sessions }) => await sessions.end(session.id)
        );
      },
      async () => {
        await router.invalidate({ sync: true });
      }
    );
  };
  return (
    <Item size="xs">
      {/* A mark stands in the row's middle; a bare icon on the title's line. */}
      <ItemMedia align={mark === undefined ? "start" : "center"}>
        {mark === undefined ? (
          <Icon icon={session.device.mobile ? SmartphoneIcon : LaptopIcon} />
        ) : (
          <BrandIcon
            decorative
            logo={mark}
            name={session.device.browser ?? ""}
            tile={false}
          />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <TitleLine>
            {device}
            {session.current ? <Badge size="sm">{t`This device`}</Badge> : null}
          </TitleLine>
        </ItemTitle>
        <ItemDescription>{t`Signed in ${time}`}</ItemDescription>
      </ItemContent>
      {session.current ? null : (
        <ItemActions>
          <AlertDialog
            onOpenChange={dialog.handleOpenChange}
            open={dialog.open}
          >
            <AlertDialogTrigger asChild>
              <Button
                aria-label={t`Sign out ${device}, signed in ${time}`}
                size="sm"
                variant="ghost"
              >
                {t`Sign out`}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t`Sign out this device?`}</AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel />
                <Button
                  errorText={t`Not signed out`}
                  onClick={async () => {
                    await dialog.hold(signOut);
                  }}
                  variant="destructive"
                >
                  {t`Sign out`}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </ItemActions>
      )}
    </Item>
  );
};

/** How many devices show before "Show all": the newest. */
const shownAtFirst = 10;

/** The devices the person is signed in on, latest active first, this one marked. */
const Devices = ({ sessions }: { sessions: Loaded<OwnSession[]> }) => {
  const { t } = useLingui();
  const [showAll, setShowAll] = useState(false);
  if (sessions.state !== "ready") {
    return (
      <SettingsGroup title={t`Devices`}>
        <NotLoadedState heading="h3" page={sessions} />
      </SettingsGroup>
    );
  }
  const devices = sessions.data.length;
  const newest = sessions.data.slice(0, shownAtFirst);
  const here = sessions.data.find(({ current }) => current);
  // This device stands in the list whenever it is signed in, however old.
  const shown =
    showAll || devices <= shownAtFirst
      ? sessions.data
      : [
          ...newest,
          ...(here === undefined || newest.includes(here) ? [] : [here]),
        ];
  // This device first: it is the one a person looks for, and can't sign out.
  const ordered =
    here === undefined
      ? shown
      : [here, ...shown.filter((session) => session !== here)];
  return (
    <SettingsGroup
      flush
      footer={
        shown.length < devices ? (
          <Button
            onClick={() => {
              setShowAll(true);
            }}
            size="sm"
            variant="ghost"
          >
            {t`Show all ${devices}`}
          </Button>
        ) : undefined
      }
      title={t`Devices`}
    >
      <ItemGroup separated aria-label={t`Devices`}>
        {ordered.map((session) => (
          <DeviceRow key={session.id} session={session} />
        ))}
      </ItemGroup>
    </SettingsGroup>
  );
};

const Security = () => {
  const { sessions, chat, waiting } = Route.useLoaderData();
  return (
    <>
      {/* Grasp's staff link no chat account: core refuses them one. */}
      {chat === undefined ? null : (
        <ChatAppsSection chat={chat} waiting={waiting} />
      )}
      <Devices sessions={sessions} />
    </>
  );
};

/** The person's linked chat accounts, and the link a chat app sent them while one waits in this tab. */
const chatAccounts = async (
  core: Pick<CoreConnection, "withSession">,
  secret: string | undefined
): Promise<Loaded<ChatAccounts>> =>
  await loadFromCore(core, async (session) => {
    const [accounts, preview] = await Promise.all([
      session.channelAccounts.list(),
      secret === undefined
        ? undefined
        : session.channelAccounts.preview(secret),
    ]);
    return {
      accounts,
      ...(secret === undefined || preview === undefined
        ? {}
        : { pending: { secret, preview } }),
    };
  });

/** The Chat apps card (for non-staff), then the devices, as many as fill the first screen. */
const SecurityPending = () => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  return (
    <PageSkeletonSettings
      sections={[
        ...(identity.staff ? [] : [{ rows: 1, title: t`Chat apps` }]),
        { rows: 10, title: t`Devices`, variant: "items" as const },
      ]}
    />
  );
};

export const Route = createFileRoute("/_shell/settings/security")({
  pendingComponent: SecurityPending,
  errorComponent: SettingsError,
  component: Security,
  loader: async ({ context: { core, identity } }) => {
    const secret = pendingChatLink();
    const [sessions, chat] = await Promise.all([
      loadFromCore(core, async (session) => await session.sessions.list()),
      identity.staff ? undefined : chatAccounts(core, secret),
    ]);
    return {
      sessions,
      chat,
      waiting: secret !== undefined,
    };
  },
});
