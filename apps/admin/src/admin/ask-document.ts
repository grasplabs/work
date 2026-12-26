/**
 * What Ask Grasp's model reads (src/admin/ask.ts): the admin's document,
 * written in the page from the organizations it shows, as the prototype
 * writes it (`adminDocument`): the digest, then every organization in
 * numbers, never what anyone said.
 */
import { adminDocument } from "@grasp-os/shared/admin/admin-tools";

import type { ListedAdmin } from "../clients/admin.ts";
import { askedAppsForTools } from "./apps-asked.ts";
import { organizationsOf, unansweredNote } from "./views.ts";

/**
 * The admin's document: every organization whose core answered, on
 * `today`, the apps the companies asked for, and how many cores did not
 * answer, so the model doesn't count those out in silence.
 */
export const documentOf = (
  admins: readonly ListedAdmin[],
  today: string
): string => {
  const organizations = organizationsOf(admins);
  const views = organizations.flatMap(({ view }) =>
    view === null ? [] : [view]
  );
  const unanswered = organizations.length - views.length;
  const document = adminDocument(views, today, askedAppsForTools(admins));
  return unanswered === 0
    ? document
    : `${document}\n\n${unansweredNote(unanswered)}`;
};
