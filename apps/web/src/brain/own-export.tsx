import { Button } from "@grasp-os/ui/components/button";
import { Link } from "@grasp-os/ui/components/link";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useCoreRead } from "../apps/use-core-read.ts";
import { changeThenRefresh } from "../core/change-then-refresh.ts";
import { notLoadedText } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
import {
  ownExportFileHref,
  readOwnExport,
  startOwnExport,
} from "./own-export-route.ts";
import type { OwnExport } from "./own-export-route.ts";

// Brain › Sources: the person's own export of what only they may read
// (GRA-1839). Their own store writes it on its own alarm, a part a minute
// or so. While it may be being written (the last read said so, or core
// took a start) the page reads it again a few seconds after each read has
// landed, never over one still under way, through reads that failed to
// reach core, until one says otherwise; never on its own while the page is
// hidden, and once when it is seen again (a person's click reads at once). A refusal from core stops it. What is
// shown is always the latest read: a start is followed by a read
// (`changeThenRefresh`), its button off until that read is back, and a
// start's failure is said only while the read on screen is the one that
// followed it. Each file is a plain link the browser downloads on the
// person's session (core's route checks it).

/** How long after a read has landed the page reads again, while it is written. */
export const followEveryMs = 5000;

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  // Damsko's Heading at `2xs`, on an h2 of its own: Heading takes no ref
  // or tabIndex. Focused when the button pressed went (`start`), so it
  // draws no ring.
  landing: {
    margin: 0,
    color: colors.foreground,
    overflowWrap: "break-word",
    textWrap: "balance",
    fontFamily: font.sans,
    fontWeight: font.weightMedium,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    letterSpacing: font.trackingUi,
    outline: "none",
  },
  files: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  writing: { display: "flex", alignItems: "center", gap: space["2"] },
  start: { alignSelf: "flex-start" },
});

/** A done export's files, each a download. */
const Files = ({ shown }: { shown: OwnExport }) => {
  const { t } = useLingui();
  return (
    <Text as="div" size="sm">
      <ul aria-label={t`Your export's files`} {...stylex.props(styles.files)}>
        {shown.files.map((file) => (
          <li key={file}>
            <Link
              download
              href={ownExportFileHref(shown.id, file)}
              variant="plain"
            >
              {file}
            </Link>
          </li>
        ))}
      </ul>
    </Text>
  );
};

/** What the section says of the latest read: announced as it changes. */
const Said = ({
  read,
  shown,
}: {
  read: Loaded<OwnExport | null> | undefined;
  shown: OwnExport | null | undefined;
}) => {
  if (read === undefined) {
    return <Trans>Checking on your export…</Trans>;
  }
  if (shown?.state === "writing") {
    return (
      <span {...stylex.props(styles.writing)}>
        <Spinner />
        <Trans>
          Grasp is writing your export. It takes a minute or two; it shows here
          as soon as it is ready, and you can leave this page meanwhile.
        </Trans>
      </span>
    );
  }
  if (shown?.state === "done") {
    return shown.files.length <= 1 ? (
      <Trans>
        The Brain keeps nothing that only you may read yet, so your export holds
        nothing.
      </Trans>
    ) : (
      <Trans>Your export is ready. Download each of its files:</Trans>
    );
  }
  if (shown?.state === "erased") {
    return (
      <Trans>
        Something your export held was erased since, so the export was deleted
        with it. Make a new one.
      </Trans>
    );
  }
  if (shown?.state === "failed") {
    return (
      <Trans>Your export couldn’t be finished. Try making it again.</Trans>
    );
  }
  return null;
};

/** Where the person's own export is, and what they can do about it. */
export const OwnExportSection = () => {
  const { i18n } = useLingui();
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [reads, setReads] = useState(0);
  const read = useCoreRead(
    `own-export/${reads}`,
    async (_session, signal) => await readOwnExport(signal),
    "own-export"
  );
  const shown = read?.state === "ready" ? read.data : undefined;
  const writing = shown?.state === "writing";

  // One read at a time, owned here: every read (the first, the follow-up
  // coming due, the page seen again, Try again, the read after a start)
  // is asked for through `requestRead`. None starts while one is under way
  // (a new key would end it, `useCoreRead`); one asked for meanwhile is
  // remembered as due, once, and made when the read under way lands. A
  // read the page asks for on its own waits until the page is seen, here
  // too, whichever way it came due; one a person asked for (who can see
  // the page) is made at once. A read has landed when `read` changes:
  // `useCoreRead` keeps the last one while the next is under way.
  const underWay = useRef(true);
  /** The read due next, and who asked: a person's goes even while hidden. */
  const due = useRef<"none" | "page" | "person">("none");
  /** Who waits for a read under way, and who for the next one. */
  const waitingNow = useRef<(() => void)[]>([]);
  const waitingNext = useRef<(() => void)[]>([]);
  const readIfDue = (): void => {
    const waitsToBeSeen =
      due.current === "page" && document.visibilityState !== "visible";
    if (underWay.current || due.current === "none" || waitsToBeSeen) {
      return;
    }
    underWay.current = true;
    due.current = "none";
    waitingNow.current.push(...waitingNext.current.splice(0));
    setReads((before) => before + 1);
  };
  const requestRead = async (by: "page" | "person"): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<true>();
    waitingNext.current.push(() => {
      resolve(true);
    });
    if (by === "person" || due.current === "none") {
      due.current = by;
    }
    readIfDue();
    await promise;
  };
  const readIfDueNow = useEffectEvent(readIfDue);
  const askForRead = useEffectEvent((): void => {
    void requestRead("page");
  });
  useEffect(() => {
    const seen = (): void => {
      readIfDueNow();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);
  // Whoever waits for a read the page left before it landed holds up
  // nothing.
  useEffect(
    () => () => {
      for (const landed of [
        ...waitingNow.current.splice(0),
        ...waitingNext.current.splice(0),
      ]) {
        landed();
      }
    },
    []
  );

  // While the export may be being written, a read becomes due a few
  // seconds after each read lands (made once the page is seen,
  // `requestRead`). It may be being written while the last read that
  // reached core said so, or since a start was sent (core may have taken
  // it though its answer was lost); a read that failed to reach core (out
  // of reach, or slower than a read's deadline, as every read of the app)
  // changes neither, and a refusal from core stops it.
  const mayBeWriting = useRef(false);
  useEffect(() => {
    if (read !== undefined && underWay.current) {
      underWay.current = false;
      for (const landed of waitingNow.current.splice(0)) {
        landed();
      }
      readIfDueNow();
    }
    if (read?.state === "ready") {
      mayBeWriting.current = writing;
    }
    const following =
      read !== undefined &&
      (writing || (read.state === "offline" && mayBeWriting.current));
    const timer = following
      ? setTimeout(() => {
          askForRead();
        }, followEveryMs)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [read, writing]);

  const { busy, run } = useCoreAction();
  /** Two clicks in one tick, before `busy` turns the button off: one start. */
  const starting = useRef(false);
  /** A start's failure, with the read on screen when it was said. */
  const [failed, setFailed] = useState<{
    reason: string;
    after: Loaded<OwnExport | null> | undefined;
  }>();
  /** The read on screen now, for a failure said after an await. */
  const onScreen = useRef(read);
  useEffect(() => {
    onScreen.current = read;
  }, [read]);
  const start = async (): Promise<void> => {
    if (starting.current) {
      return;
    }
    starting.current = true;
    setFailed(undefined);
    await run(
      async () => {
        // Sent: core may take it though its answer is lost, so it may be
        // being written until a read that reaches core says otherwise.
        mayBeWriting.current = true;
        await changeThenRefresh(startOwnExport, async () => {
          await requestRead("person");
        });
      },
      (reason) => {
        setFailed({ reason, after: onScreen.current });
      }
    );
    starting.current = false;
    // The button the person pressed went with what replaced it, and their
    // focus with it: it goes to the section's heading, not to the top of
    // the page. Only when it was lost: if they moved on meanwhile, it stays
    // where they are. Not to the status, which, a live region, already
    // says what changed: focused, it would say it twice.
    const lost =
      document.activeElement === document.body ||
      document.activeElement === null;
    if (lost) {
      headingRef.current?.focus();
    }
  };
  // Said only while the read on screen is the one that followed it: a
  // start whose answer was lost shows as being written, and any later read
  // drops it. Once: not when the read on screen already says the same
  // (core out of reach, for both).
  const unread = read === undefined ? undefined : notLoadedText(read, i18n);
  const failure =
    failed !== undefined &&
    failed.after === read &&
    !writing &&
    failed.reason !== unread
      ? failed.reason
      : undefined;

  let controls: ReactNode = null;
  if (read !== undefined && read.state !== "ready") {
    controls = (
      <>
        <ErrorText>{notLoadedText(read, i18n)}</ErrorText>
        <Button
          disabled={busy}
          style={styles.start}
          onClick={() => {
            void requestRead("person");
          }}
          size="sm"
          variant="outline"
        >
          <Trans>Try again</Trans>
        </Button>
      </>
    );
  } else if (read !== undefined && !writing) {
    const again = shown !== null && shown !== undefined;
    controls = (
      <>
        {shown?.state === "done" ? <Files shown={shown} /> : null}
        <Button
          disabled={busy}
          style={styles.start}
          onClick={() => {
            void start();
          }}
          size="sm"
          variant="outline"
        >
          {again ? <Trans>Export again</Trans> : <Trans>Export</Trans>}
        </Button>
      </>
    );
  }

  return (
    <section aria-labelledby={heading} {...stylex.props(styles.section)}>
      {/* Heading's look on an h2 of its own: the part takes no ref, and a
          start whose button went moves focus here (`start`). */}
      <h2
        id={heading}
        ref={headingRef}
        tabIndex={-1}
        {...stylex.props(styles.landing)}
      >
        <Trans>Export what only you may read</Trans>
      </h2>
      <Text size="sm" color="muted">
        <Trans>
          A copy of everything the Brain keeps for you alone: your own sources
          and what it remembers from them. Only you can make it and download it,
          and it is deleted when your data is erased.
        </Trans>
      </Text>
      <output>
        <Text as="span" size="sm">
          <Said read={read} shown={shown} />
        </Text>
      </output>
      {controls}
      <ErrorText>{failure}</ErrorText>
    </section>
  );
};
