import { defineConnector } from "@grasp-os/sdk/connector";

import { calendarItems } from "./calendar-items.ts";
import { calendarTools } from "./calendar.ts";
import { chatTools } from "./chats.ts";
import { draftTools } from "./drafts.ts";
import { fileTools } from "./files.ts";
import { graphBase, graphErrors, graphHost } from "./graph.ts";
import { libraryItems } from "./library-items.ts";
import { listTools } from "./lists.ts";
import { mailItems } from "./mail-items.ts";
import { mailReplyTools } from "./mail-replies.ts";
import { mailSortingTools } from "./mail-sorting.ts";
import { mailTools } from "./mail.ts";
import { meetingTools } from "./meetings.ts";
import { onedriveItems } from "./onedrive-items.ts";
import { onenoteTools } from "./onenote.ts";
import { plannerTools } from "./planner.ts";
import { microsoftAuth } from "./sign-in.ts";
import { todoTools } from "./todo.ts";
import { workbookTools } from "./workbook.ts";

/**
 * Native Microsoft 365 connector, on Microsoft Graph: mail and calendars
 * of one mailbox per call, a person's own Microsoft To Do and OneNote,
 * files and Word documents' text in OneDrive and SharePoint, one drive per
 * call, drafts in the person's own OneDrive, SharePoint lists' items, one
 * site per call, a Planner plan's tasks, one plan per call, and the rows
 * of a named table in an Excel workbook, one workbook per call, and the
 * person's own Teams chats and the transcripts of meetings they were in.
 *
 * It syncs the person's own OneDrive for the Brain (onedrive-items.ts),
 * carried by `me.drive.items.content.download` on `Files.Read` for driveItem
 * delta, permissions and content. Their mailbox is a source per folder
 * (mail-items.ts), on `Mail.ReadWrite`, which covers listing messages,
 * their attachments and folders (`Mail.Read` at least). Their calendar
 * (calendar-items.ts) uses `Calendars.ReadWrite`, which
 * covers calendarView delta (`Calendars.Read`). On a shared connection it
 * reads the SharePoint document libraries an admin picked as the Brain's
 * items (library-items.ts), carried by `drives.items.content.download`, on
 * `Sites.ReadWrite.All` for finding sites (`Sites.Read.All` at least) and
 * `Files.ReadWrite.All` for a library's drive, delta and content.
 */
export default defineConnector({
  id: "microsoft-365",
  name: "Microsoft 365",
  domain: "microsoft.com",
  provider: "microsoft",
  // First mail and calendar to the people connecting it, whatever its
  // category would say.
  catalog: {
    category: "Email and calendar",
    tags: ["Productivity"],
    products: ["Outlook", "OneDrive", "SharePoint", "Microsoft Teams"],
  },
  auth: microsoftAuth,
  hosts: [graphHost],
  base: graphBase,
  errors: graphErrors,
  tools: {
    ...mailTools,
    ...mailReplyTools,
    ...mailSortingTools,
    ...calendarTools,
    ...fileTools,
    ...draftTools,
    ...listTools,
    ...workbookTools,
    ...todoTools,
    ...plannerTools,
    ...onenoteTools,
    ...chatTools,
    ...meetingTools,
  },
  events: {
    // The person's own calendar as the Brain's items (calendar-items.ts).
    calendar: calendarItems,
    // The person's own OneDrive, with each file's readers (onedrive-items.ts).
    drive: onedriveItems,
    // The picked SharePoint libraries as the Brain's items, under the
    // name the admins' picks are kept by (library-items.ts).
    libraries: libraryItems,
    // The person's own mail as the Brain's items, a source per folder
    // (mail-items.ts).
    mail: mailItems,
  },
});
