import type { PublicEnrollment } from "@grasp-os/shared/interview-lab";
import { interviewKinds, interviewLocales } from "@grasp-os/shared/onboarding";
import type {
  InterviewKind,
  InterviewLocale,
} from "@grasp-os/shared/onboarding";

// What a sign-up form sends: only the fields its role takes. Someone who
// talks about their own work names themselves; someone who plays a
// fictional person sends no profile at all, since the Worker pins the person.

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

export const enrollmentOf = (
  form: FormData,
  role: Role,
  turnstileToken: string
): PublicEnrollment => {
  const locale: InterviewLocale = pick(
    interviewLocales,
    textOf(form, "locale"),
    "en"
  );
  const common = { email: textOf(form, "email"), locale, turnstileToken };
  if (role === "self") {
    const kind: InterviewKind = pick(
      interviewKinds,
      textOf(form, "kind"),
      "own"
    );
    return {
      ...common,
      role,
      name: textOf(form, "name"),
      kind,
      ...optional(form, "title"),
      ...optional(form, "company"),
      ...optional(form, "team"),
    };
  }
  if (role === "persona") {
    return { ...common, role, personaId: textOf(form, "personaId") };
  }
  return { ...common, role };
};
