import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { GraspMark } from "../frame/grasp-mark.ts";
import { TeammateAvatar } from "../teammates/teammate-avatar.tsx";
import type { HomeItem } from "./home-items.ts";

// Where an item on Home comes from: the connection it is about, by its
// catalog entry's mark (logo or first letter), whatever the
// vendor, or Grasp's own mark for what Grasp itself asks: on a tile beside a
// row's title and a card's. The mark itself is decorative.

/** The item's source mark, on a 32px tile. */
export const HomeSourceBadge = ({
  source,
}: {
  source: HomeItemSource | undefined;
}) =>
  source === undefined ? (
    <BrandIcon decorative logo={GraspMark} name="Grasp" size="sm" />
  ) : (
    <ProviderMark id={source.id} logo={source.logo} name={source.name} />
  );

/** What stands beside an item's title, as large for each: a teammate's own face for its draft or itself, else where it comes from. */
export const ItemBadge = ({
  item: { source, subject },
}: {
  item: HomeItem;
}) => {
  if (subject.kind === "teammateHandover") {
    return <TeammateAvatar look={subject.teammate} mood="paused" size="pick" />;
  }
  return subject.kind === "teammateDraft" ? (
    <TeammateAvatar
      look={subject.draft}
      mood={subject.draft.state === "writing" ? "working" : "needs_yes"}
      size="pick"
    />
  ) : (
    <HomeSourceBadge source={source} />
  );
};
