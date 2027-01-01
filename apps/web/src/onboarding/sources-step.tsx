import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { SetupChoices } from "@grasp-os/shared/onboarding-choices";
import type { ContextWords } from "@grasp-os/shared/onboarding-context";
import { Button } from "@grasp-os/ui/components/button";
import { CheckIcon, FileIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ConnectDialog } from "../connections/connect-dialog.tsx";
import { connectorsOf, stateOf } from "../connections/connectors.ts";
import type { Connector } from "../connections/connectors.ts";
import { logoGround } from "../connections/logo-ground.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore, notLoadedText } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { formatList } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { isLocale } from "../i18n.ts";
import { face } from "../interview/face.stylex.ts";
import { fits } from "../interview/talk.stylex.ts";
import { useConnectionReturn } from "./connection-return.ts";
import { ConnectorSearch } from "./connector-search.tsx";
import { pane } from "./pane.ts";
import { CardStep } from "./setup-card.tsx";
import { sourcesFor } from "./setup.ts";
import type { DocumentSource } from "./setup.ts";
import { namedPlaces, sourceLogo } from "./source-logos.ts";
import type { SetupData, StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { SupportLink } from "./support-link.tsx";

// Where the documents live: the places, those of the company's sign-in
// and those the kickoff named first, each a logo pressed to note it; where
// Grasp connects it through Connectors, its sign-in follows in the
// connect dialog. "Something else" opens a search over every app Grasp
// connects through Connectors; one picked there is noted by name and,
// where it can be, connected; a name the catalog lacks is asked for. Each
// choice goes to core, which counts it in how much Grasp knows. The places
// stand four in a row, each its own logo, whole, in its own colours, on a
// round of white, with a tick once it is noted, asked for or connected.

const styles = stylex.create({
  places: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    rowGap: { default: "12px", [fits.narrow]: "10px" },
    columnGap: { default: "6px", [fits.narrow]: 0 },
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  place: {
    display: "grid",
    justifyItems: "center",
    alignContent: "start",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    paddingBlock: "3px",
    paddingInline: 0,
    borderWidth: 0,
    borderRadius: "24px",
    backgroundColor: "transparent",
    color: face.ink,
    fontFamily: font.sans,
    fontSize: { default: "0.90625rem", [fits.narrow]: "0.8125rem" },
    lineHeight: 1.3,
    textAlign: "center",
    overflowWrap: "anywhere",
  },
  pressed: { cursor: "pointer", touchAction: "manipulation" },
  round: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: { default: "74px", [fits.narrow]: "62px" },
    height: { default: "74px", [fits.narrow]: "62px" },
    borderRadius: "50%",
    backgroundColor: {
      default: "rgb(255 255 255 / 0.86)",
      [media.forcedColors]: "Canvas",
    },
    fontSize: "26px",
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: "translateY(-3px)",
      },
      [media.reducedMotion]: "none",
    },
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: "300ms",
    transitionTimingFunction: "cubic-bezier(0.3, 1.7, 0.5, 1)",
  },
  roundOn: {
    boxShadow: `inset 0 0 0 2px ${face.pill}`,
    backgroundColor: { default: "#ffffff", [media.forcedColors]: "Canvas" },
  },
  // A logo whole, never cut to its round: Notion's corners went missing so.
  logo: {
    display: "block",
    width: "34px",
    height: "34px",
    objectFit: "contain",
  },
  tick: {
    position: "absolute",
    insetBlockStart: "-1px",
    insetInlineEnd: "-3px",
    display: "grid",
    placeItems: "center",
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    color: { default: "#ffffff", [media.forcedColors]: "HighlightText" },
    backgroundColor: { default: face.pill, [media.forcedColors]: "Highlight" },
    fontSize: "15px",
  },
});

const Logo = ({ src }: { src: string }) => (
  <img alt="" src={src} {...stylex.props(styles.logo)} />
);

/**
 * An app's logo as it is served (`Connector.logo`): one it has none for,
 * or that doesn't load, makes way for the file icon.
 */
const ServedLogo = ({ src }: { src: string | null }) => {
  const [missing, setMissing] = useState<string>();
  return src === null || src === missing ? (
    <Icon icon={FileIcon} />
  ) : (
    <img
      alt=""
      onError={() => {
        setMissing(src);
      }}
      src={src}
      {...stylex.props(styles.logo, logoGround.bare)}
    />
  );
};

/**
 * One place: its logo on a round, its name under it, and once something
 * came of it (`state`, said to a screen reader after its name) its tick.
 * Without `onPress`, as once it is connected, it is not a button.
 */
const Place = ({
  name,
  state = null,
  asked,
  onPress,
  children: logo,
}: {
  name: string;
  state?: string | null;
  /** Whether it is asked for, on one a press turns on and off. */
  asked?: boolean;
  onPress?: (() => void) | undefined;
  children: ReactNode;
}) => {
  const on = state !== null;
  const shown = (
    <>
      <span
        aria-hidden="true"
        {...stylex.props(styles.round, on && styles.roundOn)}
      >
        {logo}
        {on ? (
          <span {...stylex.props(styles.tick)}>
            <Icon icon={CheckIcon} />
          </span>
        ) : null}
      </span>
      <span>{name}</span>
      {on ? <span {...stylex.props(visuallyHidden)}>, {state}</span> : null}
    </>
  );
  return (
    <li>
      {onPress === undefined ? (
        <div {...stylex.props(styles.place)}>{shown}</div>
      ) : (
        <button
          {...(asked !== undefined && { "aria-pressed": asked })}
          onClick={onPress}
          type="button"
          {...stylex.props(
            stylex.defaultMarker(),
            styles.place,
            styles.pressed,
            focusRing
          )}
        >
          {shown}
        </button>
      )}
    </li>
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

/** Reads the connectors Grasp offers here into `shown`, or why it can't into `failed`, unless `signal` stops it first. */
const readConnectors = async (
  core: CoreConnection,
  i18n: I18n,
  signal: AbortSignal,
  shown: (connectors: Connector[]) => void,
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
    shown(connectorsOf(catalog.entries, connections));
    failed();
  } else {
    failed(notLoadedText(loaded, i18n));
  }
};

/**
 * The connectors Grasp offers here, with what is connected, as connect lists them: null until
 * connect has answered, and while it can't (then `failure` says why, and `retry` reads them again).
 */
export const useConnectors = (): {
  connectors: Connector[] | null;
  failure: string | undefined;
  retry: () => Promise<void>;
} => {
  const core = useCore();
  const { i18n } = useLingui();
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [failure, setFailure] = useState<string>();
  // The read under way: a newer one, or the page leaving, stops it.
  const reading = useRef<AbortController | null>(null);
  const read = async (): Promise<void> => {
    reading.current?.abort();
    const left = new AbortController();
    reading.current = left;
    // Said again should it fail again: the same words put anew, not kept closed as the press put them.
    setFailure(undefined);
    await readConnectors(core, i18n, left.signal, setConnectors, setFailure);
  };
  useEffect(() => {
    const left = new AbortController();
    reading.current = left;
    void readConnectors(core, i18n, left.signal, setConnectors, setFailure);
    return () => {
      reading.current?.abort();
    };
  }, [core, i18n]);
  return { connectors, failure, retry: read };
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
  const { connectors, failure: notRead, retry } = useConnectors();
  // The app whose sign-in is open, and what is kept of the choice once that sign-in starts.
  const [connecting, setConnecting] = useState<{
    connector: Connector;
    onLeaving: () => Promise<void>;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const noted = choices.sources;
  const listed = sourcesFor(signIn, data.view.context, noted);
  const wanted = choices.sourcesWanted;
  const connectorOf = (source: DocumentSource) =>
    connectors?.find(
      ({ source: kind, id }) =>
        kind === source.connector.source && id === source.connector.id
    );
  const isConnected = (source: DocumentSource): boolean => {
    const connector = connectorOf(source);
    if (connector === undefined) {
      return false;
    }
    const state = stateOf(connector);
    return state === "shared" || state === "personal";
  };
  // A suite's places connect only through the company's own sign-in.
  const connectable = (source: DocumentSource): Connector | undefined => {
    const connector = connectorOf(source);
    if (
      connector === undefined ||
      isConnected(source) ||
      (source.suite !== null && !signIn.includes(source.suite)) ||
      !canConnect(connector, identity)
    ) {
      return undefined;
    }
    return connector;
  };
  const answer = useAnswer([connectAnswer]);
  // Nothing is pressed before connect has said what connects here.
  const press = async (source: DocumentSource) => {
    if (busy || connectors === null) {
      return;
    }
    const toConnect = connectable(source);
    // One that connects opens its sign-in, and is noted only once that starts: closed unfinished,
    // it is as it was.
    if (toConnect !== undefined) {
      answer(connectAnswer);
      setConnecting({
        connector: toConnect,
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
  // Asked for by name beyond the places offered.
  const typed = wanted.filter(
    (each) =>
      !namedPlaces.some(({ name }) => name.toLowerCase() === each.toLowerCase())
  );
  // An app asked for by name that the catalog holds: its logo, and its sign-in where it connects.
  const connectorNamed = (name: string): Connector | undefined =>
    connectors?.find(
      (each) => each.name.toLocaleLowerCase() === name.toLocaleLowerCase()
    );
  const connectableNamed = (name: string): Connector | undefined => {
    const connector = connectorNamed(name);
    return connector === undefined ||
      stateOf(connector) === "shared" ||
      stateOf(connector) === "personal" ||
      !canConnect(connector, identity)
      ? undefined
      : connector;
  };
  // Pointed somewhere they shared from, pointed somewhere, or nowhere yet: said as the next step arrives.
  const sharedSomewhere =
    listed.some((source) => noted.includes(source.id) && isConnected(source)) ||
    wanted.some((name) => {
      const connector = connectorNamed(name);
      return (
        connector !== undefined &&
        (stateOf(connector) === "shared" || stateOf(connector) === "personal")
      );
    });
  let left: MessageDescriptor | null = sourcesLeft.none;
  if (sharedSomewhere) {
    left = sourcesLeft.shared;
  } else if (noted.length > 0 || wanted.length > 0) {
    left = null;
  }
  useLeaving(left);
  // What became of a place, said to a screen reader after its name; its tick comes with it. One
  // Grasp connects here is ticked only once connect lists it connected: noted as it was pressed, its
  // sign-in may never have finished (the window closed, the way back taken), and it is pressed
  // again to try again. Nothing is ticked before connect said what it has.
  const stateOfRow = (source: DocumentSource): string | null => {
    if (!noted.includes(source.id) || connectors === null) {
      return null;
    }
    if (isConnected(source)) {
      return t({ context: "setup", message: "connected" });
    }
    return connectable(source) === undefined ? t`noted` : null;
  };
  return (
    <CardStep
      body={t`I only read what you share.`}
      end={
        <Button
          onClick={() => {
            void onward();
          }}
          size="lg"
        >
          {noted.length === 0 && wanted.length === 0
            ? t`Skip for now`
            : t`Continue`}
        </Button>
      }
      spoken={t`Next, let’s connect the tools where your team stores files, notes, and internal docs—like shared drives, wikis, or chat channels. Select what you use; I’ll only read what you explicitly share with me.`}
      title={t`Where do you keep your files?`}
    >
      <ul
        aria-label={t`Where your documents live`}
        {...stylex.props(styles.places)}
      >
        {listed.map((source) => {
          const logo = sourceLogo(source);
          return (
            <Place
              key={source.id}
              name={source.name}
              onPress={
                noted.includes(source.id) && isConnected(source)
                  ? undefined
                  : () => {
                      void press(source);
                    }
              }
              state={stateOfRow(source)}
            >
              {logo === null ? <Icon icon={FileIcon} /> : <Logo src={logo} />}
            </Place>
          );
        })}
        {namedPlaces.map(({ name, logo }) => (
          <Place
            asked={isAsked(name)}
            key={name}
            name={name}
            onPress={() => {
              void toggleAsked(name);
            }}
            state={isAsked(name) ? t`requested` : null}
          >
            <Logo src={logo} />
          </Place>
        ))}
        {typed.map((name) => {
          const connector = connectorNamed(name);
          const toConnect = connectableNamed(name);
          // Connected already: nothing to press, as a place offered once it is.
          const connected =
            connector !== undefined &&
            (stateOf(connector) === "shared" ||
              stateOf(connector) === "personal");
          // Asked for, it is ticked as asked for; one that connects here, only once it is connected.
          let state: string | null = null;
          if (connected) {
            state = t({ context: "setup", message: "connected" });
          } else if (connectors !== null && toConnect === undefined) {
            state = t`requested`;
          }
          return (
            <Place
              key={name}
              name={name}
              // Not connected, pressed again, it is no longer asked for: one whose sign-in came back
              // unfinished too, which is picked again under "Something else" to try again.
              onPress={
                connected
                  ? undefined
                  : () => {
                      if (connectors !== null) {
                        void toggleAsked(name);
                      }
                    }
              }
              state={state}
            >
              <ServedLogo src={connector?.logo ?? null} />
            </Place>
          );
        })}
        <Place
          name={t`Something else`}
          onPress={() => {
            // Nothing to search before connect has said what it offers.
            if (connectors !== null) {
              setSearching(true);
            }
          }}
        >
          <Icon icon={PlusIcon} />
        </Place>
      </ul>
      <span {...stylex.props(pane.aside)}>
        <SupportLink page="documents">{t`More about these connections`}</SupportLink>
      </span>
      <TopError>{failure}</TopError>
      <TopError action={{ label: t`Try again`, run: retry }}>
        {notRead ?? null}
      </TopError>
      <ConnectorSearch
        connectors={connectors ?? []}
        onAsk={async (name) => {
          await ask(name);
        }}
        onOpenChange={setSearching}
        onPick={async (connector) => {
          const toConnect =
            stateOf(connector) !== "shared" &&
            stateOf(connector) !== "personal" &&
            canConnect(connector, identity);
          // One that connects is asked for only once its sign-in starts: closed unfinished, nothing
          // is left of it.
          if (toConnect) {
            answer(connectAnswer);
            setConnecting({
              connector,
              onLeaving: async () => {
                await ask(connector.name);
              },
            });
          } else {
            await ask(connector.name);
          }
        }}
        open={searching}
        placeholder={t`Search apps, for example Dropbox`}
      />
      <TopError
        // Nothing to search before connect has said what it offers.
        {...(connectors === null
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
          connector={connecting.connector}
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
    </CardStep>
  );
};
