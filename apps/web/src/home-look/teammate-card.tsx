import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { arrival } from "../home/collapsible-section.tsx";
import { Why } from "../why-tooltip.tsx";
import { EnvelopeGrid, EnvelopeRows, EnvelopeStrip } from "./envelope.tsx";
import type { Action, Teammate } from "./fixtures.ts";
import { approveBlock } from "./look-state.ts";
import type { Look, Verdict } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import {
  ApproveAll,
  ChangeBody,
  SeatPrompt,
  TeammateOrb,
  VerdictMark,
  verdictWords,
} from "./parts.tsx";

// A teammate's work in directions 1, 2 and 4: who made it, one block for
// each thing that waits, and one press for all of it. What goes out stands
// on the same ground as the person's own reply there, under the same
// envelope, and is written in the same way: press in it and type. The desk
// (3) has a checklist of its own.

export type Manner = "tray" | "split" | "sheet";

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    paddingBlockStart: space["4"],
    paddingInline: space["4"],
  },
  change: { marginBlockStart: space["3"], marginInline: space["2"] },
  words: { paddingBlock: space["3"], paddingInline: space["4"] },
  settled: {
    display: "flex",
    alignItems: "center",
    flexDirection: "row",
    gap: space["3"],
    minHeight: size.controlLg,
    paddingInline: space["4"],
  },
  bar: { flexDirection: "row", paddingBlock: space["3"] },
});

const envelopes = {
  tray: EnvelopeStrip,
  split: EnvelopeRows,
  sheet: EnvelopeGrid,
};

const SettledAction = ({
  look,
  action,
  verdict,
}: {
  look: Look;
  action: Action;
  verdict: Verdict;
}) => (
  <div
    {...stylex.props(
      surface.block,
      surface.raised,
      styles.settled,
      arrival.fade
    )}
  >
    <VerdictMark verdict={verdict} />
    <Text
      as="span"
      color="muted"
      size="sm"
      style={[layout.grow, layout.inline]}
      truncate
    >
      {action.title}
    </Text>
    <Text as="span" color="muted" size="xs">
      {verdictWords[verdict]}
    </Text>
    {verdict === "skipped" ? (
      <Button
        onClick={() => {
          look.change({ do: "unjudge", id: action.id });
        }}
        size="xs"
        variant="ghost"
      >
        Undo
      </Button>
    ) : null}
  </div>
);

const OpenAction = ({
  look,
  teammate,
  action,
  manner,
}: {
  look: Look;
  teammate: Teammate;
  action: Action;
  manner: Manner;
}) => {
  const why = approveBlock(look, teammate, action);
  const Envelope = envelopes[manner];
  const { change } = action;
  return (
    <section
      aria-label={action.title}
      {...stylex.props(
        surface.block,
        manner === "sheet" ? surface.recessed : surface.raised
      )}
    >
      <div {...stylex.props(styles.head)}>
        <ProviderMark
          id={action.app.id}
          logo={null}
          name={action.app.name}
          size="xs"
        />
        <div {...stylex.props(layout.grow)}>
          <Text color="default" size="sm" weight="medium">
            {action.title}
          </Text>
          <Text color="muted" size="xs">
            {`“${action.quote}” ${action.said}`}
          </Text>
        </div>
      </div>
      <div
        {...stylex.props(
          surface.block,
          surface.writable,
          manner === "tray" ? surface.outgoing : surface.raised,
          manner === "sheet" && surface.lifted,
          styles.change
        )}
      >
        {change.kind === "stage" ? null : (
          <Envelope id={action.id} look={look} ready={change.envelope} />
        )}
        <ChangeBody action={action} look={look} style={styles.words} />
      </div>
      <div {...stylex.props(layout.foot)}>
        <Why why={why}>
          <Button
            aria-label={`Approve: ${action.title}`}
            disabled={why !== undefined}
            focusableWhenDisabled
            onClick={() => {
              look.change({
                do: "judge",
                ids: [action.id],
                verdict: "approved",
              });
            }}
            size="sm"
            variant="outline"
          >
            Approve
          </Button>
        </Why>
        <Button
          onClick={() => {
            look.change({ do: "judge", ids: [action.id], verdict: "skipped" });
          }}
          size="sm"
          variant="ghost"
        >
          Skip
        </Button>
      </div>
    </section>
  );
};

export const TeammateCard = ({
  look,
  teammate,
  manner,
}: {
  look: Look;
  teammate: Teammate;
  manner: Manner;
}) => {
  const [seat, setSeat] = useState(false);
  const yours = look.state.seat === "you";
  return (
    <>
      <div
        {...stylex.props(
          surface.block,
          surface.padded,
          manner === "sheet" ? surface.recessed : surface.raised
        )}
      >
        <div {...stylex.props(layout.row)}>
          <span {...stylex.props(layout.orb)}>
            <TeammateOrb live look={look} teammate={teammate} />
          </span>
          <div {...stylex.props(layout.grow)}>
            <Heading level={2} size="xs">
              {`${teammate.name} · ${teammate.role}`}
            </Heading>
            <Text color="muted" size="sm">
              {`${teammate.about}, ready for your sign-off`}
            </Text>
          </div>
          {yours || seat ? null : (
            <Button
              onClick={() => {
                setSeat(true);
              }}
              size="sm"
              variant="outline"
            >
              {`Step in for ${teammate.name}`}
            </Button>
          )}
        </div>
        <SeatPrompt
          look={look}
          onClose={() => {
            setSeat(false);
          }}
          open={seat}
          teammate={teammate}
        />
      </div>
      {teammate.actions.map((action) => {
        const verdict = look.state.verdicts[action.id];
        return verdict === undefined ? (
          <OpenAction
            action={action}
            key={action.id}
            look={look}
            manner={manner}
            teammate={teammate}
          />
        ) : (
          <SettledAction
            action={action}
            key={action.id}
            look={look}
            verdict={verdict}
          />
        );
      })}
      <div
        {...stylex.props(
          layout.foot,
          manner === "split" && [
            surface.block,
            surface.raised,
            surface.lifted,
            styles.bar,
          ]
        )}
      >
        <ApproveAll look={look} teammate={teammate} />
        <Text as="span" color="muted" size="xs" style={layout.atEnd}>
          Nothing goes out before you approve
        </Text>
      </div>
    </>
  );
};
