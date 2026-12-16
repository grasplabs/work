import type {
  InterviewChoice,
  PublicEnrollment,
} from "@grasp-os/shared/interview-lab";
import { interviewKinds, interviewLocales } from "@grasp-os/shared/onboarding";
import type {
  InterviewKind,
  InterviewLocale,
} from "@grasp-os/shared/onboarding";

// What a sign-up form, or a staff invitation's first screen, sends: only
// the fields its role takes. Someone who talks about their own work names
// themselves; someone who plays a fictional person sends no profile at all,
// since the Worker pins the person.

export type Role = PublicEnrollment["role"];

const textOf = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

const optional = (form: FormData, name: "title" | "company" | "team") => {
  const value = textOf(form, name);
  return value === "" ? {} : { [name]: value };
};

const pick = <T extends string>(
  options: readonly T[],
  value: string,
  fallback: T
): T => options.find((option) => option === value) ?? fallback;

/** The interview's language picked in the form: English for anything else. */
export const localeOf = (form: FormData): InterviewLocale =>
  pick(interviewLocales, textOf(form, "locale"), "en");

/**
 * Who someone will be in the interview, and its language, from the fields
 * their role shows: what a sign-up and a staff invitation's first screen
 * share.
 */
export const choiceOf = (
  form: FormData,
  role: Role
): Exclude<InterviewChoice, { role: "assigned" }> => {
  const locale = localeOf(form);
  if (role === "self") {
    const kind: InterviewKind = pick(
      interviewKinds,
      textOf(form, "kind"),
      "own"
    );
    return {
      locale,
      role,
      name: textOf(form, "name"),
      kind,
      ...optional(form, "title"),
      ...optional(form, "company"),
      ...optional(form, "team"),
    };
  }
  if (role === "persona") {
    return { locale, role, personaId: textOf(form, "personaId") };
  }
  return { locale, role };
};

export const enrollmentOf = (
  form: FormData,
  role: Role,
  turnstileToken: string
): PublicEnrollment => ({
  email: textOf(form, "email"),
  turnstileToken,
  ...choiceOf(form, role),
});
