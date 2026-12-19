import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  word: { display: "inline-block", maxWidth: "100%", overflowWrap: "anywhere" },
});

/** Lay the whole text out once. Only the ink arrives word by word (`inkWords`, speech-cloud.ts). */
export const WordsInCloud = ({ text }: { text: string }) =>
  Array.from(text.matchAll(/\S+/gu), ({ index, 0: word }) => (
    <span key={index}>
      {index === 0 ? "" : " "}
      <span data-word="" {...stylex.props(styles.word)}>
        {word}
      </span>
    </span>
  ));
