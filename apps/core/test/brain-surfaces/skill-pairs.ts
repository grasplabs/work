import type { Reach } from "../../src/brain/index.ts";
import { twinOf } from "./asked.ts";
import type { Answer } from "./probe.ts";
import { answer } from "./probe.ts";

// Skills asked of in pairs: a hidden one, and its twin no one wrote.

/**
 * `call` for each of someone else's own skills (`hidden`, each a marker)
 * and for its twin, a skill no one wrote: each pair compared, so the
 * hidden one must answer exactly as its twin.
 */
export const pairedOverSkills = async (
  hidden: readonly string[] | undefined,
  call: (name: string) => Promise<unknown>,
  kind = "someone else's own skill"
): Promise<Answer[]> => {
  const ask = async (like: string, name: string, about: Answer["about"]) =>
    await answer(like, async () => await call(name), about, like);
  const answers: Answer[] = [];
  for (const [index, name] of (hidden ?? []).entries()) {
    const like = `${kind} ${index}`;
    const pair = [
      [name, "hidden"],
      [twinOf(name), "nothing"],
    ] as const;
    // One call site for both, so a stack differs in nothing but what was
    // asked.
    for (const [asked, about] of pair) {
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      answers.push(await ask(like, asked, about));
    }
  }
  return answers;
};

/**
 * Each of `hidden`, a team's skill the reader isn't in, then its twin, a
 * skill of the same team no one wrote, asked of alike by `call`: both
 * must answer exactly the same.
 */
export const pairedOverTeamSkills = async (
  hidden: readonly { team: string; name: string }[] | undefined,
  call: (team: string, name: string) => Promise<unknown>
): Promise<Answer[]> => {
  const answers: Answer[] = [];
  for (const [index, { team, name }] of (hidden ?? []).entries()) {
    const like = `a team's skill ${index}`;
    const pair = [
      [name, "hidden"],
      [twinOf(name), "nothing"],
    ] as const;
    // One call site for both, so a stack differs in nothing but what was
    // asked.
    for (const [asked, about] of pair) {
      // Each asked from a resumed call, the first too: a refusal thrown
      // before any I/O then has the same stack for both.
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      await Promise.resolve();
      const asking = async () => await call(team, asked);
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      const got = await answer(like, asking, about, like);
      answers.push(got);
    }
  }
  return answers;
};

/** How far the reader's skills go: as their own chat reads them, or as the rest of their conversation does. */
export const skillsReach = (personal: boolean): Reach =>
  personal ? "person" : "teams";
