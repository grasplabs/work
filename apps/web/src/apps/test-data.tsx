import type { TestDataEmptied as Emptied } from "@grasp-os/shared/app-review";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, SparklesIcon } from "@grasp-os/ui/lib/icons";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactElement } from "react";

import { useGlobalChat } from "../chat/global-chat.tsx";
import { formatList } from "../format.ts";
import { useCoreRead } from "./use-core-read.ts";

// The test data of an App's draft preview, beyond its records: it starts
// empty, and Add test data asks the App's chat for some, as Fix with
// Grasp asks it to fix something (fix-with-grasp.ts), its agent adding
// them through the App's own functions; and the notice, above the preview
// and in Data, that a change of the data model emptied it (core's
// app-preview.ts `testStore`), which this browser remembers once closed;
// and the band above the preview while it has none (`NoTestData`).

/**
 * Asking the App's chat for test data (true once it was sent), and why it
 * can't be asked now, in the chat box's own words, if so.
 */
export const useAskForTestData = (): {
  onAsk: () => Promise<boolean>;
  unavailable: string | undefined;
} => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const why = chat.modelsUnavailable;
  return {
    onAsk: async () =>
      await chat.ask(
        t`Add realistic test data to the App, a few records for each table, so I can try it.`
      ),
    unavailable:
      why?.why === "provider"
        ? t`Connect an AI provider to start asking`
        : why?.text,
  };
};

/**
 * Add test data (`onAsk`): not while the chat's agent works (`running`),
 * nor from a press until its turn shows as running or the question wasn't
 * sent; and, saying why in its tooltip, not while `unavailable` says so.
 */
export const AddTestData = ({
  running,
  unavailable,
  onAsk,
}: {
  running: boolean;
  unavailable: string | undefined;
  onAsk: () => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const [asking, setAsking] = useState(false);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (running) {
      setAsking(false);
    }
  }
  return (
    <Button
      disabled={running || asking || unavailable !== undefined}
      focusableWhenDisabled={unavailable !== undefined}
      onClick={() => {
        setAsking(true);
        void (async () => {
          if (!(await onAsk())) {
            setAsking(false);
          }
        })();
      }}
      size="sm"
      tooltip={unavailable}
      variant="outline"
    >
      <Icon icon={SparklesIcon} />
      {t`Add test data`}
    </Button>
  );
};

/**
 * How many turns of the chat's agent ended since the component mounted
 * (`running` going false): each may have added test records, so the test
 * data and its notice are read again then, wherever they show.
 */
export const useTurnsEnded = (running: boolean): number => {
  const [turns, setTurns] = useState({ running, ended: 0 });
  if (turns.running !== running) {
    setTurns({ running, ended: turns.ended + (running ? 0 : 1) });
  }
  return turns.ended;
};

/** Where this browser keeps the last notice closed for `app`. */
const closedKey = (app: string): string => `grasp:test-data-emptied:${app}`;

/** Whether the notice `id` of `app` was closed in this browser. */
const isClosed = (app: string, id: string): boolean => {
  try {
    return localStorage.getItem(closedKey(app)) === id;
  } catch {
    return false;
  }
};

/** Remembers that the notice `id` of `app` was closed, in this browser. */
const close = (app: string, id: string): void => {
  try {
    localStorage.setItem(closedKey(app), id);
  } catch {
    // No storage: it shows again on the next visit.
  }
};

/**
 * That the test data of `app`'s preview was emptied as its data model
 * changed, naming the tables: read again at each revision of the draft
 * and each time the test data may have changed besides (`reads`); until
 * closed, or test data was added again (core forgets it then). A band
 * across the top of where it stands (`style`), never over the App; Add
 * test data stands under the empty table. In its place, once read and
 * not shown, `otherwise`: one band at a time.
 */
export const TestDataEmptied = ({
  app,
  revision,
  reads = 0,
  style,
  otherwise = null,
}: {
  app: string;
  revision: number;
  reads?: number;
  style?: LayoutStyle;
  otherwise?: ReactElement | null;
}) => {
  const { t } = useLingui();
  const read = useCoreRead(
    `${app}/${revision}/${reads}`,
    async (session) => await session.apps.preview.testDataEmptied(app),
    // The last read stays while the next is read: nothing blinks away.
    app
  );
  const [closed, setClosed] = useState<string>();
  const emptied: Emptied | null | undefined =
    read?.state === "ready" ? read.data : undefined;
  if (emptied === undefined) {
    return null;
  }
  if (emptied === null || closed === emptied.id || isClosed(app, emptied.id)) {
    return otherwise;
  }
  const tables = formatList(emptied.tables);
  return (
    <Alert
      appearance="banner"
      onClose={() => {
        close(app, emptied.id);
        setClosed(emptied.id);
      }}
      {...(style === undefined ? {} : { style })}
      variant="warning"
    >
      <AlertTitle>{t`Test data emptied`}</AlertTitle>
      <AlertDescription>
        {t`The change to ${tables} couldn't keep the test data, so it is empty again. The live data isn't touched.`}
      </AlertDescription>
    </Alert>
  );
};

/**
 * That the preview runs on test data and has none yet, so the App shows
 * empty, with Add test data: one band across the top of where it stands
 * (`style`), never over the App, while every table of the test data is
 * empty. Read again at each revision of the draft and each time the test
 * data may have changed besides (`reads`), the last read kept meanwhile,
 * so it never blinks away at a write. Only a first read landing before
 * the preview shows (`shows`) lets it come: one landing later would push
 * the page down under the person's pointer.
 */
export const NoTestData = ({
  app,
  revision,
  reads,
  running,
  shows,
  style,
}: {
  app: string;
  revision: number;
  reads: number;
  /** Whether the chat's agent is at work: Add test data waits for it. */
  running: boolean;
  /** Whether the preview shows already. */
  shows: boolean;
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const { onAsk, unavailable } = useAskForTestData();
  const read = useCoreRead(
    `${app}/${revision}/${reads}`,
    async (session) => await session.apps.preview.tables(app),
    app
  );
  const tables = read?.state === "ready" ? read.data : undefined;
  const empty =
    tables !== undefined &&
    tables.length > 0 &&
    tables.every(({ records }) => records === 0);
  // Whether it may show at all, decided by the first read: before the
  // preview shows, or never.
  const [comes, setComes] = useState<boolean>();
  if (comes === undefined && tables !== undefined) {
    setComes(empty && !shows);
  }
  if (comes !== true || !empty) {
    return null;
  }
  return (
    <Alert appearance="banner" {...(style === undefined ? {} : { style })}>
      <AlertDescription>
        {t`Your version runs on test data, and there is none yet.`}
      </AlertDescription>
      <AlertAction>
        <AddTestData
          onAsk={onAsk}
          running={running}
          unavailable={unavailable}
        />
      </AlertAction>
    </Alert>
  );
};
