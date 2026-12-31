import { Button } from "@grasp-os/ui/components/button";
import { Trans, useLingui } from "@lingui/react/macro";

import { useCore } from "../core/use-core.ts";
import { lineIn } from "./answers.ts";
import { QuietRow, QuietRows, QuietSection } from "./quiet-rows.tsx";
import { readySouls } from "./ready-souls.ts";
import { lookOf, newPlace, readyPlace, unsaidAt } from "./told.ts";
import type { Told } from "./told.ts";
import { keep, useAllKept } from "./unsent-drafts.ts";

/** The Souls somebody began to make and hasn't added: each is a press away, or goes. */
export const Unfinished = ({ you }: { you: string }) => {
  const { t } = useLingui();
  const core = useCore();
  const kept = useAllKept();
  const begun = [
    { place: newPlace(you), ready: undefined },
    ...readySouls.map(({ id }) => ({ place: readyPlace(you, id), ready: id })),
  ].flatMap((one) => {
    // SAFETY: nothing else is ever kept at these places (creator.tsx).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const told = kept.get(one.place) as Told | undefined;
    // One that core is making now is on its way to be theirs; one without a name yet was never begun.
    return told === undefined ||
      told.asked === "waits" ||
      (told.answers[0] ?? "") === ""
      ? []
      : [{ ...one, told }];
  });
  return begun.length === 0 ? null : (
    <QuietSection name={t`Not finished yet`}>
      <QuietRows>
        {begun.map(({ place, ready, told }) => {
          const [name = "", what = ""] = told.answers;
          return (
            <QuietRow
              action={
                <Button
                  aria-label={t`Throw away ${name}`}
                  onClick={() => {
                    keep(core, place);
                    keep(core, unsaidAt(place));
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <Trans>Throw away</Trans>
                </Button>
              }
              key={place}
              meta={told.ready?.role ?? lineIn(what, 120)}
              mood="paused"
              name={name}
              roomy
              soul={lookOf(told)}
              to={{ to: "/teammates", search: { view: "new", ready } }}
              words={t`Not one of your Souls yet`}
            />
          );
        })}
      </QuietRows>
    </QuietSection>
  );
};
