import { designOf } from "@grasp-os/souls/design";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useCore } from "../core/use-core.ts";
import { readySouls } from "./ready-souls.ts";
import { SoulInARow } from "./souls-in-a-row.tsx";
import { lookOf, newPlace, readyPlace, unsaidAt } from "./told.ts";
import type { Told } from "./told.ts";
import { keep, useAllKept } from "./unsent-drafts.ts";

/** The Souls somebody began to make and hasn't added, among their own: each is a press away, or goes. */
export const Unfinished = ({ you }: { you: string }) => {
  const { t } = useLingui();
  const core = useCore();
  const kept = useAllKept();
  return [
    { place: newPlace(you), ready: undefined },
    ...readySouls.map(({ id }) => ({ place: readyPlace(you, id), ready: id })),
  ].map(({ place, ready }) => {
    // SAFETY: nothing else is ever kept at these places (creator.tsx).
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const told = kept.get(place) as Told | undefined;
    // One that core is making now is on its way to be theirs.
    if (told === undefined || told.asked === "waits") {
      return null;
    }
    const [name = ""] = told.answers;
    // One without a name yet was never begun.
    if (name === "") {
      return null;
    }
    return (
      <SoulInARow
        corner={
          <Button
            aria-label={t`Throw away ${name}`}
            onClick={() => {
              keep(core, place);
              keep(core, unsaidAt(place));
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        }
        design={designOf(lookOf(told))}
        key={place}
        line={t`Not finished yet`}
        name={name}
        news
        state="begun"
        to={{ to: "/souls", search: { view: "new", ready } }}
      />
    );
  });
};
