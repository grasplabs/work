import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { SetupChoices } from "@grasp-os/shared/onboarding-choices";
import type { ContextWords } from "@grasp-os/shared/onboarding-context";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemGrid,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { FileIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { ConnectDialog } from "../connections/connect-dialog.tsx";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { logoGround } from "../connections/logo-ground.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore, notLoadedText } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { isLocale } from "../i18n.ts";
import { CalmStep } from "./calm-frame.tsx";
import { useConnectionReturn } from "./connection-return.ts";
import { ConnectorSearch } from "./connector-search.tsx";
import { sourcesFor } from "./setup.ts";
import type { DocumentSource } from "./setup.ts";
import { namedPlaces, sourceLogo } from "./source-logos.ts";
import type { SetupData, StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { SupportLink } from "./support-link.tsx";

// Where the documents live: the places, those of the company's sign-in
// and those the kickoff named first, each a tile pressed to note it; where
// Grasp connects it through Integrations, its sign-in follows in the
// connect dialog. "Something else" opens a search over every app Grasp
// connects through Integrations; one picked there is noted by name and,
// where it can be, connected; a name the catalog lacks is asked for. Each
// choice goes to core, which counts it in how much Grasp knows. The places
// stand as tiles, three in a row, each with its own logo, whole, in its
// own colours.

const styles = stylex.create({
  stack: { display: "grid", gap: space[3] },
  // A logo whole, at the tile's size, never cut to a rounded square: Notion's corners went missing so.
  logo: {
    display: "block",
    width: size.controlDefault,
    height: size.controlDefault,
    objectFit: "contain",
  },
});

/** A place's logo, whole, on the middle of its tile. */
export const Logo = ({ src }: { src: string }) => (
  <ItemMedia align="center">
    <img alt="" src={src} {...stylex.props(styles.logo)} />
  </ItemMedia>
);

/**
 * An app's logo as it is served (`Integration.logo`), on the middle of
 * its tile: one it has none for, or that doesn't load, makes way for the
 * file icon.
 */
const ServedLogo = ({ src }: { src: string | null }) => {
  const [missing, setMissing] = useState<string>();
  if (src === null || src === missing) {
    return (
      <ItemMedia variant="icon">
        <Icon icon={FileIcon} />
      </ItemMedia>
    );
  }
  return (
    <ItemMedia align="center">
      <img
        alt=""
        onError={() => {
          setMissing(src);
        }}
        src={src}
        {...stylex.props(styles.logo, logoGround.bare)}
      />
    </ItemMedia>
  );
};

/** Keeps what the admin chose, and reads core again so every step shows it. */
export const useSaveChoices = () => {
  const router = useRouter();
  const { run, busy, failure } = useCoreAction();
  const save = async (next: SetupChoices): Promise<boolean> => {
    const kept = await run(
      async (session) => await session.onboarding.saveChoices(next)
    );
    if (kept === undefined) {
      return false;
    }
    await router.invalidate({ sync: true });
    return true;
  };
  return { save, busy, failure };
};

/** Reads the integrations Grasp offers here into `shown`, or why it can't into `failed`, unless `signal` stops it first. */
const readIntegrations = async (
  core: CoreConnection,
  i18n: I18n,
  signal: AbortSignal,
  shown: (integrations: Integration[]) => void,
  failed: (failure?: string) => void
): Promise<void> => {
  const loaded = await loadFromCore(
    core,
    async (session) =>
      await Promise.all([
        session.connections.catalog(),
        session.connections.list(),
      ]),
    signal
  );
  if (signal.aborted) {
    return;
  }
  if (loaded.state === "ready") {
    const [catalog, connections] = loaded.data;
    shown(integrationsOf(catalog.entries, connections));
    failed();
  } else {
    failed(notLoadedText(loaded, i18n));
  }
};

/**
 * The integrations Grasp offers here, with what is connected, as connect lists them: null until
 * connect has answered, and while it can't (then `failure` says why, and `retry` reads them again).
 */
export const useIntegrations = (): {
  integrations: Integration[] | null;
  failure: string | undefined;
  retry: () => Promise<void>;
} => {
  const core = useCore();
  const { i18n } = useLingui();
  const [integrations, setIntegrations] = useState<Integration[] | null>(null);
  const [failure, setFailure] = useState<string>();
  // The read under way: a newer one, or the page leaving, stops it.
  const reading = useRef<AbortController | null>(null);
  const read = async (): Promise<void> => {
    reading.current?.abort();
    const left = new AbortController();
    reading.current = left;
    // Said again should it fail again: the same words put anew, not kept closed as the press put them.
    setFailure(undefined);
    await readIntegrations(
      core,
      i18n,
      left.signal,
      setIntegrations,
      setFailure
    );
  };
  useEffect(() => {
    const left = new AbortController();
    reading.current = left;
    void readIntegrations(core, i18n, left.signal, setIntegrations, setFailure);
    return () => {
      reading.current?.abort();
    };
  }, [core, i18n]);
  return { integrations, failure, retry: read };
};

/** Where the setup goes back to once a connection's sign-in is done. */
const sourcesReturn = "/setup?step=sources";

/** What the kickoff told about the company, in the language the page is in. */
export const useContextWords = (data: SetupData): ContextWords | undefined => {
  const { i18n } = useLingui();
  return data.view.context.words[isLocale(i18n.locale) ? i18n.locale : "en"];
};

/** The kinds of documents the company's work runs on, as a list that starts a sentence; null where the kickoff named none. */
export const kindsOf = (words: ContextWords | undefined): string | null => {
  const kinds = words?.documents ?? [];
  if (kinds.length === 0) {
    return null;
  }
  const list = formatList(kinds);
  return `${list.charAt(0).toLocaleUpperCase()}${list.slice(1)}`;
};

/** What Stephen says of the places pointed to, as the next step arrives. */
// Stephen speaks only when it tells the admin something the screen doesn't (Ruben: "noted" is
// fluff): a place picked shows as picked, so he says nothing of it; one to connect now opens its
// sign-in, and he says why.
const sourcesLeft = {
  shared: msg`Thanks. I’ll only read what you’ve shared with me there.`,
  none: msg`No tools for now, that’s fine. You can always connect them later.`,
};

/** What Stephen answers as a place is pointed to that connects now. */
const connectAnswer = msg`Good, let’s connect it.`;

export const SourcesStep = ({ data, onward }: StepProps) => {
  const { t } = useLingui();
  const { choices, signIn, identity } = data;
  const { save, busy, failure } = useSaveChoices();
  // An app's sign-in that came back without connecting: said over the step, with the way on.
  const returned = useConnectionReturn();
  const [returnClosed, setReturnClosed] = useState(false);
  const { integrations, failure: notRead, retry } = useIntegrations();
  // The app whose sign-in is open, and what is kept of the choice once that sign-in starts.
  const [connecting, setConnecting] = useState<{
    integration: Integration;
    onLeaving: () => Promise<void>;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const kinds = kindsOf(useContextWords(data));
  const noted = choices.sources;
  const listed = sourcesFor(signIn, data.view.context, noted);
  const wanted = choices.sourcesWanted;
  const integrationOf = (source: DocumentSource) =>
    integrations?.find(
      ({ source: kind, id }) =>
        kind === source.integration.source && id === source.integration.id
    );
  const isConnected = (source: DocumentSource): boolean => {
    const integration = integrationOf(source);
    if (integration === undefined) {
      return false;
    }
    const state = stateOf(integration);
    return state === "shared" || state === "personal";
  };
  // A suite's places connect only through the company's own sign-in.
  const connectable = (source: DocumentSource): Integration | undefined => {
    const integration = integrationOf(source);
    if (
      integration === undefined ||
      isConnected(source) ||
      (source.suite !== null && !signIn.includes(source.suite)) ||
      !canConnect(integration, identity)
    ) {
      return undefined;
    }
    return integration;
  };
  const answer = useAnswer([connectAnswer]);
  // Nothing is pressed before connect has said what connects here.
  const press = async (source: DocumentSource) => {
    if (busy || integrations === null) {
      return;
    }
    const toConnect = connectable(source);
    // One that connects opens its sign-in, and is noted only once that starts: closed unfinished,
    // it is as it was.
    if (toConnect !== undefined) {
      answer(connectAnswer);
      setConnecting({
        integration: toConnect,
        onLeaving: async () => {
          if (!noted.includes(source.id)) {
            await save({ ...choices, sources: [...noted, source.id] });
          }
        },
      });
      return;
    }
    // Noted with nothing to connect, pressed again: no longer noted, as a named place pressed again
    // is no longer asked for (a tile pressed by mistake).
    if (noted.includes(source.id)) {
      await save({
        ...choices,
        sources: noted.filter((id) => id !== source.id),
      });
      // Pressed away again before he answered it: nothing to answer.
      answer(null);
      return;
    }
    await save({ ...choices, sources: [...noted, source.id] });
  };
  const isAsked = (name: string): boolean =>
    wanted.some((each) => each.toLowerCase() === name.toLowerCase());
  // Asked for by name, noted.
  const ask = async (name: string) => {
    if (!isAsked(name)) {
      await save({ ...choices, sourcesWanted: [...wanted, name] });
    }
  };
  // A named place pressed again is no longer asked for.
  const toggleAsked = async (name: string) => {
    if (busy) {
      return;
    }
    if (isAsked(name)) {
      await save({
        ...choices,
        sourcesWanted: wanted.filter(
          (each) => each.toLowerCase() !== name.toLowerCase()
        ),
      });
      // Pressed away again before he answered it: nothing to answer.
      answer(null);
      return;
    }
    await ask(name);
  };
  // Asked for by name beyond the places offered as tiles.
  const typed = wanted.filter(
    (each) =>
      !namedPlaces.some(({ name }) => name.toLowerCase() === each.toLowerCase())
  );
  // An app asked for by name that the catalog holds: its logo, and its sign-in where it connects.
  const integrationNamed = (name: string): Integration | undefined =>
    integrations?.find(
      (each) => each.name.toLocaleLowerCase() === name.toLocaleLowerCase()
    );
  const connectableNamed = (name: string): Integration | undefined => {
    const integration = integrationNamed(name);
    return integration === undefined ||
      stateOf(integration) === "shared" ||
      stateOf(integration) === "personal" ||
      !canConnect(integration, identity)
      ? undefined
      : integration;
  };
  // Pointed somewhere they shared from, pointed somewhere, or nowhere yet: said as the next step arrives.
  const sharedSomewhere =
    listed.some((source) => noted.includes(source.id) && isConnected(source)) ||
    wanted.some((name) => {
      const integration = integrationNamed(name);
      return (
        integration !== undefined &&
        (stateOf(integration) === "shared" ||
          stateOf(integration) === "personal")
      );
    });
  let left: MessageDescriptor | null = sourcesLeft.none;
  if (sharedSomewhere) {
    left = sourcesLeft.shared;
  } else if (noted.length > 0 || wanted.length > 0) {
    left = null;
  }
  useLeaving(left);
  // What became of a place, said to a screen reader after its name; its tile glows with it. One
  // Grasp connects here glows only once connect lists it connected: noted as it was pressed, its
  // sign-in may never have finished (the window closed, the way back taken), and it is pressed
  // again to try again. Nothing glows before connect said what it has.
  const stateOfRow = (source: DocumentSource): string | null => {
    if (!noted.includes(source.id) || integrations === null) {
      return null;
    }
    if (isConnected(source)) {
      return t({ context: "setup", message: "connected" });
    }
    return connectable(source) === undefined ? t`noted` : null;
  };
  return (
    <CalmStep
      body={
        kinds === null
          ? t`Pick the drives, wikis and chats your company uses. I only read what you share.`
          : t`${kinds}. Pick where your company keeps them. I only read what you share.`
      }
      also={
        <SupportLink page="documents">{t`More about these connections`}</SupportLink>
      }
      end={
        <Button
          onClick={() => {
            void onward();
          }}
          size="lg"
        >
          {t`Continue`}
        </Button>
      }
      spoken={t`Next, let’s connect the tools where your team stores files, notes, and internal docs—like shared drives, wikis, or chat channels. Select what you use; I’ll only read what you explicitly share with me.`}
      title={t`Where does your company’s knowledge live?`}
    >
      <div {...stylex.props(styles.stack)}>
        <ItemGrid
          aria-label={t`Where your documents live`}
          columns={3}
          tileSize="sm"
        >
          {listed.map((source) => {
            const state = stateOfRow(source);
            const done = noted.includes(source.id) && isConnected(source);
            const logo = sourceLogo(source);
            return (
              <Item
                size="sm"
                status={state === null ? undefined : "complete"}
                statusText={state ?? undefined}
                key={source.id}
                {...(done
                  ? {}
                  : {
                      onClick: () => {
                        void press(source);
                      },
                    })}
                variant="outline"
              >
                {logo === null ? null : <Logo src={logo} />}
                <ItemContent>
                  <ItemTitle>{source.name}</ItemTitle>
                </ItemContent>
              </Item>
            );
          })}
          {namedPlaces.map(({ name, logo }) => {
            const asked = isAsked(name);
            return (
              <Item
                size="sm"
                aria-pressed={asked}
                status={asked ? "complete" : undefined}
                statusText={t`requested`}
                key={name}
                onClick={() => {
                  void toggleAsked(name);
                }}
                variant="outline"
              >
                <Logo src={logo} />
                <ItemContent>
                  <ItemTitle>{name}</ItemTitle>
                </ItemContent>
              </Item>
            );
          })}
          {typed.map((name) => {
            const integration = integrationNamed(name);
            const toConnect = connectableNamed(name);
            // Connected already: nothing to press, as a place offered as a tile once it is.
            const connected =
              integration !== undefined &&
              (stateOf(integration) === "shared" ||
                stateOf(integration) === "personal");
            // Asked for, it glows as asked for; one that connects here, only once it is connected.
            let state: string | null = null;
            if (connected) {
              state = t({ context: "setup", message: "connected" });
            } else if (integrations !== null && toConnect === undefined) {
              state = t`requested`;
            }
            return (
              <Item
                size="sm"
                status={state === null ? undefined : "complete"}
                statusText={state ?? undefined}
                key={name}
                // Not connected, pressed again, it is no longer asked for: one whose sign-in came back
                // unfinished too, which is picked again under "Something else" to try again.
                {...(connected
                  ? {}
                  : {
                      onClick: () => {
                        if (integrations !== null) {
                          void toggleAsked(name);
                        }
                      },
                    })}
                variant="outline"
              >
                <ServedLogo src={integration?.logo ?? null} />
                <ItemContent>
                  <ItemTitle>{name}</ItemTitle>
                </ItemContent>
              </Item>
            );
          })}
          <Item
            size="sm"
            onClick={() => {
              // Nothing to search before connect has said what it offers.
              if (integrations !== null) {
                setSearching(true);
              }
            }}
            variant="outline"
          >
            <ItemMedia variant="icon">
              <Icon icon={PlusIcon} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t`Something else`}</ItemTitle>
            </ItemContent>
          </Item>
        </ItemGrid>
        <TopError>{failure}</TopError>
        <TopError action={{ label: t`Try again`, run: retry }}>
          {notRead ?? null}
        </TopError>
      </div>
      <ConnectorSearch
        integrations={integrations ?? []}
        onAsk={async (name) => {
          await ask(name);
        }}
        onOpenChange={setSearching}
        onPick={async (integration) => {
          const toConnect =
            stateOf(integration) !== "shared" &&
            stateOf(integration) !== "personal" &&
            canConnect(integration, identity);
          // One that connects is asked for only once its sign-in starts: closed unfinished, nothing
          // is left of it.
          if (toConnect) {
            answer(connectAnswer);
            setConnecting({
              integration,
              onLeaving: async () => {
                await ask(integration.name);
              },
            });
          } else {
            await ask(integration.name);
          }
        }}
        open={searching}
        placeholder={t`Search apps, for example Dropbox`}
      />
      <TopError
        // Nothing to search before connect has said what it offers.
        {...(integrations === null
          ? {}
          : {
              action: {
                label: t`Choose an app again`,
                run: () => {
                  setSearching(true);
                },
              },
            })}
        onClose={() => {
          setReturnClosed(true);
        }}
        title={t`The app didn't connect`}
      >
        {returnClosed ? null : (returned?.said ?? null)}
      </TopError>
      {connecting === null ? null : (
        <ConnectDialog
          identity={identity}
          integration={connecting.integration}
          onLeaving={async () => {
            await connecting.onLeaving();
          }}
          onOpenChange={(open) => {
            if (!open) {
              setConnecting(null);
            }
          }}
          open
          returnTo={sourcesReturn}
        />
      )}
    </CalmStep>
  );
};
