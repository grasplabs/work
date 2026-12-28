import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { ErrorText } from "../errors/error-text.tsx";

const styles = stylex.create({
  start: { alignSelf: "flex-start" },
});

/** "Show more" of a listing (`usePaged`), and why the last one failed. */
export const ShowMore = ({
  listing,
}: {
  listing: {
    next: unknown;
    busy: boolean;
    failure: string | undefined;
    showMore: () => void;
  };
}) => {
  const { t } = useLingui();
  return (
    <>
      <ErrorText>{listing.failure}</ErrorText>
      {listing.next === null ? null : (
        <Button
          disabled={listing.busy}
          style={styles.start}
          onClick={() => {
            listing.showMore();
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t`Show more`}
        </Button>
      )}
    </>
  );
};
