import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { documentErrors } from "@grasp-os/shared/onboarding-documents";
import { Button } from "@grasp-os/ui/components/button";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";

import { CoreTimeoutError } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useHoldAlive, useHoldHeartbeat } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { TopError } from "../frame/top-error.tsx";
import { isLocale } from "../i18n.ts";
import { readable } from "./document-files.ts";
import { DocumentShelf } from "./document-shelf.tsx";
import type { Sending } from "./document-shelf.tsx";
import { CardStep } from "./setup-card.tsx";
import { kindsOf, useContextWords } from "./sources-step.tsx";
import { useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useLeaving } from "./step-voice.tsx";

// Documents that explain how they work, on Damsko's File upload: they are
// sent to core one at a time as they are added, and read there for real.
// Over the zone one list of what was shared, on this visit or an earlier
// one (document-shelf.tsx), each with Remove; a refusal said on its row
// with Try again. Where documents live (SharePoint and OneDrive) is
// connected on the step before, so it is not offered again here.

/** Every kind of file core reads, as the upload takes them. */
const accepted = readable.map((extension) => `.${extension}`);

/** Why core could not read a document, as its row says it. */
const useProblemOf = (): ((error: unknown) => string) => {
  const { t } = useLingui();
  return (error) => {
    if (error instanceof CoreTimeoutError) {
      return t`Not read: no connection`;
    }
    const code = documentErrors.codeOf(error);
    if (code === "document.too_large") {
      return t`Too large to read`;
    }
    if (code === "document.old_format" || code === "document.slides") {
      return t`An old format: save it as PDF or a newer file`;
    }
    if (
      code === "document.unsupported" ||
      code === "document.empty" ||
      code === "document.too_complex"
    ) {
      return t`I couldn’t read this one`;
    }
    return t`Not read: add it again`;
  };
};

/** What Stephen says of the documents shared, as the next step arrives. */
const documentsLeft = {
  none: msg`No documents for now, that’s fine. You can always upload them later.`,
  one: msg`Thanks for the document. I’ll review it before talking to anyone.`,
  some: msg`Thanks for the documents. I’ll review them before talking to anyone.`,
};

export const DocumentsStep = ({ data, onward }: StepProps) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const refresh = useRefresh();
  const { run, busy } = useCoreAction();
  const problemOf = useProblemOf();
  const kinds = kindsOf(useContextWords(data));
  const locale: InterviewLocale = isLocale(i18n.locale) ? i18n.locale : "en";
  const kept = data.documents;
  // The files on their way: sent in turn, and once read, one of the documents shared.
  const [coming, setComing] = useState<Sending[]>([]);
  // The way on waits for them: a refusal shows on this step alone.
  const sending = coming.some(({ problem }) => problem === null);
  // The last file's turn: they go one at a time, so a ping waits behind one at most.
  const turn = useRef<Promise<void>>(Promise.resolve());
  const holdAlive = useHoldAlive();
  const holdHeartbeat = useHoldHeartbeat();
  const [removeProblem, setRemoveProblem] = useState<string>();
  let left = documentsLeft.some;
  if (kept.length === 0) {
    left = documentsLeft.none;
  } else if (kept.length === 1) {
    left = documentsLeft.one;
  }
  useLeaving(left);
  let wayOn = t`Continue`;
  if (sending) {
    wayOn = t`One moment, I’m reading…`;
  } else if (kept.length === 0 && coming.length === 0) {
    wayOn = t`Skip for now`;
  }
  const change = (file: File, to: Partial<Sending> | null) => {
    setComing((now) =>
      to === null
        ? now.filter((each) => each.file !== file)
        : now.map((each) => (each.file === file ? { ...each, ...to } : each))
    );
  };
  const upload = async (file: File): Promise<void> => {
    // A connection that dies meanwhile is noticed, so the file says it wasn't
    // read; a ping that waits behind a large file going out is no dead one.
    const letHeartbeatGo = holdHeartbeat();
    const letAliveGo = holdAlive();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await core.withSession(
        async (session) =>
          await session.onboarding.shareDocument({
            locale,
            name: file.name,
            bytes,
          })
      );
      await refresh();
      // One of the documents shared from here on.
      change(file, null);
    } catch (error) {
      change(file, { problem: problemOf(error) });
    }
    letAliveGo();
    letHeartbeatGo();
  };
  const inTurn = (file: File): void => {
    const before = turn.current;
    turn.current = (async () => {
      await before;
      await upload(file);
    })();
  };
  const send = (files: File[]) => {
    setComing((now) => [
      ...now,
      ...files.map((file) => ({ file, problem: null })),
    ]);
    for (const file of files) {
      inTurn(file);
    }
  };
  const retry = (file: File) => {
    change(file, { problem: null });
    inTurn(file);
  };
  const remove = async (id: string): Promise<void> => {
    setRemoveProblem(undefined);
    const removed = await run(async (session) => {
      await session.onboarding.removeDocument(id);
      return true;
    }, setRemoveProblem);
    if (removed === true) {
      await refresh();
    }
  };
  return (
    <CardStep
      end={
        // While he reads, the way on is a quiet grey: the row of the file says what goes on.
        <Button
          disabled={sending}
          onClick={() => {
            void onward();
          }}
          variant={sending ? "secondary" : "default"}
        >
          {wayOn}
        </Button>
      }
      spoken={t`Do you have anything on paper about how you work? A process, an onboarding guide or a price list, for example. Drop it here and I’ll read it before I talk to your people. Then I don’t have to ask them what’s already written down.`}
      body={t`I read it before I talk to your people, so I don’t ask what’s already written down.`}
      title={t`What should I read first?`}
    >
      <TopError>{removeProblem}</TopError>
      <DocumentShelf
        busy={busy}
        coming={coming}
        kept={kept}
        onDismiss={(file) => {
          change(file, null);
        }}
        onRemove={(id) => {
          void remove(id);
        }}
        onRetry={retry}
      />
      <FileUpload
        accept={accepted}
        description={kinds ?? t`Procedures, price lists, work instructions`}
        multiple
        // Its own list stays empty: the files show in the list over it.
        onValueChange={send}
        value={[]}
      />
    </CardStep>
  );
};
