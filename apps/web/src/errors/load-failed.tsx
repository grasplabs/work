import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  // The one line and its button, in the middle of the window.
  noWords: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["4"],
    minHeight: "100svh",
    padding: space["6"],
    textAlign: "center",
  },
});

/**
 * When not even English's words, the page's own code or a lean page's
 * stylesheet could be fetched (the connection dropped as Grasp loaded),
 * there is one thing left to say, and only English to say it in.
 */
export const NoWords = () => (
  <main {...stylex.props(styles.noWords)}>
    <Text color="muted" size="sm">
      Grasp could not load. Check your connection and try again.
    </Text>
    <Button
      onClick={() => {
        window.location.reload();
      }}
      variant="outline"
    >
      Try again
    </Button>
  </main>
);
