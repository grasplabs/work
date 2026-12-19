import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent } from "react";
import type { ReactNode } from "react";

import { usePagePanelShown } from "../frame/page-panel.tsx";
import { layout, surface } from "../home/home-mail-styles.ts";
import { useCore } from "../use-core.ts";
import type { Writer } from "./checking.tsx";
import { Composer, useAnew } from "./composer.tsx";
import { Writing } from "./draft-body.tsx";
import type { Thread } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { letGo, send } from "./sending.ts";
import type { Sending } from "./sending.ts";
import { Asked, Head } from "./work.tsx";

// A request between the box it was written in and the list core keeps: on
// its way, or held back, with what can still be done about that where it
// stands, so nothing written next is in its way.

const styles = stylex.create({
  anew: { gap: space["2"], padding: space["2"] },
  foots: { flexWrap: "wrap" },
  work: { gap: space["3"] },
});

/** Core's refusals that asking the very same again can't change. */
const settledRefusals = new Set([
  "teammate.excluded",
  "teammate.file_limit",
  "teammate.forbidden",
  "teammate.invalid",
  "teammate.not_found",
  "teammate.outside_off",
]);
/** And of those, the ones no other words for it would change either. */
const finalRefusals = new Set(["teammate.forbidden", "teammate.not_found"]);

/** One that couldn't be sent: why, and what can still be done with it, in its own place. */
const NotSent = ({
  sending: { request, failure },
  teammate,
  threads,
  onCalendars,
  onOpen,
}: {
  sending: Sending;
  teammate: OpenTeammate;
  threads: readonly Thread[];
  onCalendars: () => void;
  onOpen: (draftId: string) => void;
}) => {
  const core = useCore();
  const [changing, change] = useAnew(request);
  const { generation, rights } = teammate;
  const code = failure?.code ?? "";
  if (changing) {
    return (
      <div {...stylex.props(look.stack, styles.anew)}>
        <Composer
          instead={request}
          onCalendars={onCalendars}
          onOpen={(draftId) => {
            letGo(core, request);
            onOpen(draftId);
          }}
          onSent={() => {
            letGo(core, request);
          }}
          teammate={teammate}
          threads={threads}
        />
        <span>
          <Button
            onClick={() => {
              change(false);
            }}
            size="sm"
            variant="ghost"
          >
            <Trans>Cancel</Trans>
          </Button>
        </span>
      </div>
    );
  }
  return (
    <>
      <div {...stylex.props(layout.edge)}>
        <Failed why={failure?.why} />
      </div>
      <div {...stylex.props(layout.foot, styles.foots)}>
        {settledRefusals.has(code) || !rights.includes("assign") ? null : (
          <Button
            onClick={() => {
              // To the teammate as it is now: it may have changed since.
              void send(core, { ...request, generation });
            }}
            size="sm"
          >
            <Trans>Try again</Trans>
          </Button>
        )}
        {finalRefusals.has(code) || !rights.includes("assign") ? null : (
          <Button
            onClick={() => {
              change(true);
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Change it</Trans>
          </Button>
        )}
        <Button
          onClick={() => {
            letGo(core, request);
          }}
          size="sm"
          variant="ghost"
        >
          <Trans>Discard</Trans>
        </Button>
      </div>
    </>
  );
};

/** A request on its way, where its draft will open. */
export const OnItsWay = ({
  sending,
  teammate,
  threads,
  writer,
  onOpen,
  children,
}: {
  sending: Sending;
  teammate: OpenTeammate;
  threads: readonly Thread[];
  writer: Writer;
  onOpen: (draftId: string) => void;
  /** What stands there in place of "is writing". */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const { show } = usePagePanelShown();
  const { request, at, status } = sending;
  const { to: whom } = request;
  return (
    <div {...stylex.props(look.stack, styles.work)}>
      <Asked at={at} text={request.task} who={t`You asked`} />
      <article aria-label={t`Reply to ${whom}`} {...stylex.props(surface.tray)}>
        <div {...stylex.props(surface.block, surface.raised)}>
          <Head contact={request.to} end={null} subject={request.subject} />
          {status === "failed" ? (
            <NotSent
              onCalendars={() => {
                show(true);
              }}
              onOpen={onOpen}
              sending={sending}
              teammate={teammate}
              threads={threads}
            />
          ) : (
            (children ?? <Writing writer={writer} />)
          )}
        </div>
      </article>
    </div>
  );
};

/**
 * What of `sending` core doesn't list yet (`known`); what it lists is
 * core's to show, and let go of. One it had already is said, and opened.
 */
export const useUnder = (
  sending: readonly Sending[],
  known: ReadonlySet<string>,
  name: string,
  onExisting?: (draftId: string) => void
) => {
  const { t } = useLingui();
  const core = useCore();
  const landed = sending.filter(
    ({ made }) =>
      made !== undefined &&
      (made.existing || known.has(made.draftId ?? "") || known.has(made.id))
  );
  const take = useEffectEvent((keys: readonly string[]) => {
    for (const { request, made } of landed) {
      if (keys.includes(request.key)) {
        if (made?.existing === true) {
          toast.info(t`${name} already has this request.`);
          if (made.draftId !== null) {
            onExisting?.(made.draftId);
          }
        }
        letGo(core, request);
      }
    }
  });
  const keys = landed.map(({ request }) => request.key).join(" ");
  useEffect(() => {
    if (keys !== "") {
      take(keys.split(" "));
    }
  }, [keys]);
  return sending.filter((each) => !landed.includes(each));
};
