import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import { serializeSkillDoc } from "./skill-card/parse-skill-doc.ts";
import type { Composer, Read } from "./skill-doc-dialog.tsx";

// What writing a skill takes wherever it is written: on the skills page
// (skills-page.tsx), and over the chat's box (new-skill-dialog.tsx).

export type Skills = Session["skills"];

/**
 * What `call` answers on the person's session, or why not. Outside the
 * components, as the React Compiler can't compile `try`.
 */
export const callSkills = async <T>(
  core: CoreConnection,
  call: (skills: Skills) => Promise<T>
): Promise<Exclude<Read<T>, { state: "loading" }>> => {
  try {
    const data = await core.withSession(
      async (session) => await call(session.skills)
    );
    return { state: "ready", data };
  } catch (error) {
    return { state: "refused", message: changeFailureText(error) };
  }
};

/** A skill a composer starts with nothing of. */
export const emptyComposer: Composer = {
  editing: null,
  base: undefined,
  reading: false,
  name: "",
  description: "",
  body: "",
};

/** The `SKILL.md` a composer saves: the source as typed, or its fields written as one. */
export const composedText = (composer: Composer): string =>
  composer.raw ?? serializeSkillDoc(composer, composer.base);
