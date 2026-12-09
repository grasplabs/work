import { withNativeSyncs } from "@grasp-os/runtime/connector";
import { auth, defineConnector, v } from "@grasp-os/sdk/connector";

import { calendarItems } from "./calendar-items.ts";
import { calendarSync } from "./calendar-sync.ts";
import { calendarTools } from "./calendar.ts";
import { draftTools } from "./drafts.ts";
import { sharedDriveItems } from "./drive-items.ts";
import { driveSync } from "./drive-sync.ts";
import { driveTools } from "./drive.ts";
import { googleErrors } from "./errors.ts";
import { gmailItems } from "./gmail-items.ts";
import { gmailSync } from "./gmail-sync.ts";
import { gmailTools } from "./gmail.ts";
import {
  apisHost,
  gmailHost,
  googleScope,
  sheetsHost,
  userinfoHost,
} from "./google.ts";
import { ownDriveItems } from "./own-drive-items.ts";
import { sharedDriveSync } from "./shared-drive-sync.ts";
import { sheetsTools } from "./sheets.ts";

/** The addresses the signed-in account may send as. */
const sendAsRoute = `${gmailHost}/gmail/v1/users/me/settings/sendAs`;

/** Gmail's list of them, as far as the reader of addresses goes. */
const SendAsList = v.object({
  sendAs: v
    .array(
      v.object({
        sendAsEmail: v.string(),
        isPrimary: v.boolean().nullable().optional(),
        verificationStatus: v.string().nullable().optional(),
      })
    )
    .nullable()
    .optional(),
});

/**
 * Google's sign-in: OpenID Connect with Grasp's Workspace app, pinned to
 * the organization's own hosted domain. Google can only hint at the domain
 * (`hd`), so the ID token's `hd` is what counts, with a verified address.
 * `access_type=offline` with `prompt=consent` is how Google gives a refresh
 * token every time. Revoking one token revokes the account's whole grant
 * with this client. Core names people by address in the reader lists it
 * copies (reader-groups), so the address counts only while each renewal
 * confirms it again: from the renewal's ID token, which Google returns
 * from a refresh, or else Google's userinfo endpoint.
 *
 * Asked by class (connect's provider-rights.ts):
 * - Always: the sign-in, and the groups the account is in, which core
 *   counts the person in a copied reader list's group by.
 * - Read own: reading their mailbox, their own primary calendar
 *   (`calendar.events.readonly`, and the calendar list that says whose it
 *   is), which the Brain's calendar sync reads, and the files they own in
 *   their own Drive (`drive.readonly`: Google has no narrower scope that
 *   reads a file's content and not every file the account can open, so
 *   the person's own files are held there by the code that reads them, as
 *   own-drive-items.ts says).
 * - Change own: labelling and drafting mail (`gmail.modify`), putting an
 *   event in their own calendar (`calendar.events`, and the calendar list
 *   that says which is theirs) and drafts in their own Drive (`drive.file`:
 *   only the files Grasp made).
 * - Read company: colleagues' and groups' calendars and the shared drives'
 *   files and spreadsheets. Nothing changes the company's or reads others'
 *   words.
 * - Reach others: `gmail.send`. Gmail can't split sending off modifying:
 *   `gmail.modify` sends too, so once Change own is on the grant can send
 *   whether Reach others is on or not. There Reach others is held by its
 *   class alone: core refuses sending before it signs a call for connect
 *   while the class is off for the person.
 */
const googleAuth = auth.oauth2({
  // Every host its tools, syncs and sign-in send the token to: Gmail,
  // Calendar and Drive, Sheets, and the userinfo endpoint below.
  hosts: [gmailHost, apisHost, sheetsHost, userinfoHost],
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
  // Where a Google account lists the apps it gave access to.
  revokeByHand: "https://myaccount.google.com/connections",
  // The account's own addresses: those it may send as (`gmail.modify`),
  // only those Google verified, so an owner can't claim an address that
  // isn't theirs by adding it unverified. Senders only: a send-as address
  // may receive in another mailbox (an external one), and a Workspace
  // alias that isn't a send-as address isn't listed at all, so neither
  // says what this mailbox receives. Workspace aliases need the Directory
  // API (GRA-677).
  addresses: {
    routes: [`GET ${sendAsRoute}`],
    handler: async (api) => {
      const { sendAs } = await api.get(sendAsRoute, {
        // Only the fields read: a send-as address's signature and SMTP
        // settings could take an answer past its cap.
        query: { fields: "sendAs(sendAsEmail,isPrimary,verificationStatus)" },
        returns: SendAsList,
      });
      return {
        receives: [],
        sends: (sendAs ?? []).flatMap(
          ({ sendAsEmail, isPrimary, verificationStatus }) =>
            isPrimary === true || verificationStatus === "accepted"
              ? [sendAsEmail]
              : []
        ),
      };
    },
  },
  grant: "account",
  // Its Brain items name the account by the address its verified sign-in
  // gives, as core names people in the reader lists it copies.
  ownReader: "address",
  tenant: "domain",
  params: { access_type: "offline", prompt: "consent", hd: "{tenant}" },
  idToken: {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    subject: "sub",
    name: ["email"],
    email: ["email"],
    claims: { hd: "{tenant}", email_verified: true },
    userinfo: `https://${userinfoHost}/v1/userinfo`,
  },
  scopes: {
    openid: "Sign in",
    email: "Your address",
    profile: "Your name",
    [googleScope("cloud-identity.groups.readonly")]: "The groups you are in",
    [googleScope("gmail.readonly")]: "Read your mail",
    [googleScope("gmail.modify")]: "Label, draft and send your mail",
    [googleScope("gmail.send")]: "Send mail as you",
    [googleScope("calendar.events")]: "Put events in your calendar",
    [googleScope("calendar.events.readonly")]: "Read calendars",
    [googleScope("calendar.calendarlist.readonly")]:
      "Know which calendar is yours",
    [googleScope("drive.readonly")]: "Read files and spreadsheets",
    [googleScope("drive.file")]: "Make drafts in your Drive",
  },
  // Google's token answer names OpenID's email and profile by its own URIs.
  scopeAliases: {
    email: [googleScope("userinfo.email")],
    profile: [googleScope("userinfo.profile")],
  },
  rights: {
    signIn: [
      "openid",
      "email",
      "profile",
      googleScope("cloud-identity.groups.readonly"),
    ],
    classes: {
      // The Brain's calendar sync reads the person's own primary calendar
      // and their entry for it (calendarList.get), as its read action
      // (`calendar.calendars.primary.events.list`) is read own. Its sync of
      // the person's own Drive reads it through a Read own tool
      // (drive.changes.list), so read own holds what that takes, beside
      // read company, whose shared drives' tools take it too.
      "read-own": [
        googleScope("gmail.readonly"),
        googleScope("calendar.events.readonly"),
        googleScope("calendar.calendarlist.readonly"),
        googleScope("drive.readonly"),
      ],
      "change-own": [
        googleScope("gmail.modify"),
        googleScope("calendar.events"),
        googleScope("calendar.calendarlist.readonly"),
        googleScope("drive.file"),
      ],
      // `calendar.calendarlist.readonly` came here while the calendar
      // sync ran under read company; no read company tool reads the
      // calendar list now, and whether the scope leaves the class is a
      // decision of its own.
      "read-company": [
        googleScope("calendar.events.readonly"),
        googleScope("calendar.calendarlist.readonly"),
        googleScope("drive.readonly"),
      ],
      "change-company": [],
      "reach-others": [googleScope("gmail.send")],
      "read-others": [],
    },
    // Modifying mail reads and sends it, and writing events reads them.
    // `drive.file` reads only Grasp's own files: it takes in no reading.
    implied: {
      [googleScope("gmail.modify")]: [
        googleScope("gmail.readonly"),
        googleScope("gmail.send"),
      ],
      [googleScope("calendar.events")]: [
        googleScope("calendar.events.readonly"),
      ],
    },
  },
  // Each with an OAuth client of its own: Google revokes the whole grant of
  // an account and client whichever of its tokens is revoked, so
  // disconnecting either never disconnects the same admin's Gmail.
  extraGrants: {
    // The directory's (GRA-369), through the Admin SDK, which only a
    // Workspace admin's account reads: its users, and nothing of Gmail or
    // Drive. For any organization it signs in any account, held to the
    // Workspace its hosted domain (`hd`, never a personal account's) names;
    // the suite's own sign-in, and the documents', stay held to the domain
    // the flow names.
    directory: {
      scopes: {
        openid: "Sign in",
        email: "Your address",
        profile: "Your name",
        [googleScope("admin.directory.user.readonly")]:
          "Read who works in your organization",
      },
      requires: [googleScope("admin.directory.user.readonly")],
      anyTenant: {
        at: "",
        claim: "hd",
        params: { access_type: "offline", prompt: "select_account consent" },
      },
    },
    // The documents' (GRA-370): Drive's files, read only, and nothing of
    // Gmail or the calendar. Google's Picker, which grants only the files
    // picked (`drive.file`), would need the token in the browser, and
    // tokens stay in connect; so connect lists the folders, read only.
    documents: {
      scopes: {
        openid: "Sign in",
        email: "Your address",
        profile: "Your name",
        [googleScope("drive.readonly")]: "Read the files you can open",
      },
      requires: [googleScope("drive.readonly")],
    },
  },
});

/**
 * Native Google Workspace connector, on Google's APIs: Gmail of one
 * mailbox, one calendar, and the files and spreadsheets of one shared
 * drive, per call, drafts in the person's own Drive, and the change feed
 * of the files they own there.
 *
 * Scopes, the least each tool needs (its `scopes`): reading mail on
 * `gmail.readonly`, labelling and drafting it on `gmail.modify` (applying
 * labels needs it, and it can't delete for good), sending on
 * `gmail.send`; reading calendars on `calendar.events.readonly`, and
 * putting an event in the person's own on `calendar.events` (events only,
 * not calendar settings or sharing; calendar.ts holds writes to their own
 * calendar) with `calendar.calendarlist.readonly` (which calendar is
 * theirs); `drive.readonly` for shared drives' files (Sheets takes it to
 * read a spreadsheet's cells) and `drive.file` for drafts (only the files
 * this app made).
 *
 * It syncs the person's own Drive (drive-sync.ts, and on the declared
 * sync own-drive-items.ts, carried by `drive.changes.list`), on
 * `drive.readonly`,
 * mailbox (gmail-sync.ts), on `gmail.modify`, and primary calendar
 * (calendar-sync.ts), on `calendar.events`, for the Brain; and, on a
 * shared connection, the shared drives an admin picked
 * (shared-drive-sync.ts), on `drive.readonly`.
 */
export default withNativeSyncs(
  defineConnector({
    name: "google-workspace",
    provider: "google",
    title: "Google Workspace",
    // First mail and calendar to the people connecting it, whatever its
    // category would say.
    catalog: {
      group: "Email and calendar",
      categories: ["Productivity"],
      products: ["Gmail", "Google Calendar", "Google Drive"],
    },
    auth: googleAuth,
    hosts: [gmailHost, apisHost, sheetsHost, userinfoHost],
    errors: googleErrors,
    tools: {
      ...gmailTools,
      ...calendarTools,
      ...driveTools,
      ...sheetsTools,
      ...draftTools,
    },
    events: {
      // The person's own calendar on the declared sync, beside its native
      // sync of the same name until GRA-2311's cutover (calendar-items.ts).
      calendar: calendarItems,
      // The person's own mailbox on the declared sync, beside its native
      // sync of the same name until GRA-2311's cutover (gmail-items.ts).
      gmail: gmailItems,
      // The files the person owns in their own Drive on the declared sync,
      // beside its native sync of the same name until GRA-2311's cutover
      // (own-drive-items.ts).
      drive: ownDriveItems,
      // The picked shared drives on the declared sync, beside their native
      // sync until GRA-2311's cutover (drive-items.ts).
      "shared-drives-declared": sharedDriveItems,
    },
  }),
  [driveSync, gmailSync, calendarSync, sharedDriveSync]
);
