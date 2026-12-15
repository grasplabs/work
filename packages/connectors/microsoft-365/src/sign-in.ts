import { auth, v } from "@grasp-os/sdk/connector";

import { graphHost } from "./graph.ts";

const login = "https://login.microsoftonline.com";

/** The account's profile, as far as its addresses go. */
const Profile = v.object({
  mail: v.string().nullable().optional(),
  proxyAddresses: v.array(v.string()).nullable().optional(),
});

/**
 * Signing in to Microsoft 365: Entra ID's v2 endpoints for the
 * organization's own tenant, so the sign-in page offers only its accounts.
 * Entra answers the code in the query by default, so no `response_mode` is
 * needed. It has no token revocation endpoint: disconnecting deletes the
 * tokens, and they lapse. The token goes to Graph alone: every tool and
 * sync calls graph.microsoft.com, and a file's download is redirected to
 * SharePoint's pre-authenticated link, which the egress follows without it.
 *
 * The account is the ID token's `oid`, in the organization's tenant
 * (`tid`, and the issuer naming it), for Grasp's own client; a B2B guest,
 * signed in by another tenant (`idp`), is refused.
 *
 * A consent asks only the rights of the classes a company turned on, and
 * turning a class on asks the connections that lack its rights to connect
 * again (connect's provider-rights.ts):
 * - Always: the sign-in, a refresh token, and the person's profile and
 *   groups (`User.Read`).
 * - Read own: their mailbox and its categories, calendar, OneDrive,
 *   OneNote and To Do. `Tasks.Read` reads the Planner plans of their
 *   groups too: Graph has no right for To Do alone, so there Read company
 *   is held by its class alone, as core refuses Planner's tools while it
 *   is off.
 * - Change own: writing them (drafts, sorting mail, events, their own
 *   documents, To Do, notes); sorting mail by category reads the
 *   categories they have (`MailboxSettings.Read`).
 * - Read company: SharePoint, colleagues' calendars and the Planner plans
 *   of the person's groups. Change company: writing SharePoint lists,
 *   workbooks and Planner.
 * - Reach others: sending mail, and drafting it (`Mail.ReadWrite`): the
 *   tool rules read a Graph draft as reaching whom it is addressed to
 *   (mail.ts), so its class is this one.
 * - Read others' words: the person's own Teams chats, and the transcripts
 *   of the meetings they were in, found through their calendar as Read
 *   company reads it (`users.calendarView.list`): Read own's calendar view
 *   gives only free time.
 *
 * A shared mailbox's rights come with pointing Stephen at one: reading and
 * sorting it, and sending from it only with Reach others on too.
 */
export const microsoftAuth = auth.oauth2({
  hosts: [graphHost],
  // The account's own addresses, from its profile (`User.Read`, which
  // every consent asks): `mail` and its `proxyAddresses`, which the
  // tenant's admins set. Each is delivered to this mailbox, so each is
  // both one it receives at and one it sends as.
  addresses: {
    routes: ["GET /me"],
    handler: async (api) => {
      const { mail, proxyAddresses } = await api.get("/me", {
        query: { $select: "mail,proxyAddresses" },
        returns: Profile,
      });
      // `SMTP:` is the primary address, `smtp:` an alias; `SIP:`, `X500:`
      // and the rest aren't addresses mail is delivered to.
      const smtp = (proxyAddresses ?? []).flatMap((entry) =>
        entry.toLowerCase().startsWith("smtp:") ? [entry.slice(5)] : []
      );
      const delivered = [...(typeof mail === "string" ? [mail] : []), ...smtp];
      return { receives: delivered, sends: delivered };
    },
  },
  authorizeUrl: `${login}/{tenant}/oauth2/v2.0/authorize`,
  tokenUrl: `${login}/{tenant}/oauth2/v2.0/token`,
  scopes: {
    openid: "Sign you in",
    profile: "Read your name",
    email: "Read your address",
    offline_access: "Stay signed in",
    "User.Read": "Read your profile and the groups you're in",
    "Mail.Read": "Read your mail",
    "Mail.ReadWrite": "Change your mail",
    "Mail.ReadWrite.Shared":
      "Read and change mail in mailboxes shared with you",
    "Mail.Send": "Send mail as you",
    "Mail.Send.Shared": "Send mail from mailboxes shared with you",
    "MailboxSettings.Read": "Read your mail categories",
    "Calendars.Read": "Read your calendar",
    "Calendars.ReadWrite": "Change your calendar",
    "Calendars.Read.Shared": "Read calendars shared with you",
    "Files.Read": "Read your files",
    "Files.Read.All": "Read the files you can open",
    "Files.ReadWrite.All": "Change the files you can change",
    "Sites.Read.All": "Read SharePoint sites you can open",
    "Sites.ReadWrite.All": "Change SharePoint lists you can change",
    "Tasks.Read": "Read your tasks and your groups' plans",
    "Tasks.ReadWrite": "Change your tasks and your groups' plans",
    "Notes.Read": "Read your notes",
    "Notes.ReadWrite": "Change your notes",
    "Chat.Read": "Read your Teams chats",
    "OnlineMeetings.Read": "Read your Teams meetings",
    "OnlineMeetingTranscript.Read.All":
      "Read the transcripts of meetings you were in",
  },
  tenant: "guid",
  // Entra's tenant of personal Microsoft accounts: no organization's, so
  // never a company's directory, whether named or signed in to.
  refusedTenants: ["9188040d-6c67-4c5b-b112-36a304b66dad"],
  // The tenant's own settings refusing Grasp any token, which only its
  // admins lift (Entra's error code reference): AADSTS53003, "The access
  // policy does not allow token issuance" (a Conditional Access rule), and
  // AADSTS7000112, "The application is disabled" (disabling it "prevents
  // all tokens from being issued"). Microsoft warns its codes may change: a
  // code that does, fails as it would without this.
  orgBlockedCodes: [53_003, 7_000_112],
  // Its syncs name an account among an item's readers by its Entra object
  // ID, in lower case: the ID token's `oid`, the account's subject.
  ownReader: "subject",
  idToken: {
    issuer: `${login}/{tenant}/v2.0`,
    subject: "oid",
    name: ["preferred_username"],
    email: ["email", "preferred_username"],
    claims: { tid: "{tenant}" },
    sameIssuer: ["idp"],
  },
  rights: {
    signIn: ["openid", "profile", "email", "offline_access", "User.Read"],
    classes: {
      "read-own": [
        "Mail.Read",
        "MailboxSettings.Read",
        "Calendars.Read",
        "Files.Read",
        "Notes.Read",
        "Tasks.Read",
      ],
      "change-own": [
        "Mail.ReadWrite",
        "MailboxSettings.Read",
        "Calendars.ReadWrite",
        "Files.ReadWrite.All",
        "Tasks.ReadWrite",
        "Notes.ReadWrite",
      ],
      "read-company": [
        "Files.Read.All",
        "Sites.Read.All",
        "Calendars.Read.Shared",
        "Tasks.Read",
      ],
      "change-company": [
        "Files.ReadWrite.All",
        "Sites.ReadWrite.All",
        "Tasks.ReadWrite",
      ],
      "reach-others": ["Mail.Send", "Mail.ReadWrite"],
      "read-others": [
        "Calendars.Read",
        "Chat.Read",
        "OnlineMeetings.Read",
        "OnlineMeetingTranscript.Read.All",
      ],
    },
    // Writing reads, and a right on every file the person can open covers
    // their own.
    implied: {
      "Mail.ReadWrite": ["Mail.Read"],
      "Calendars.ReadWrite": ["Calendars.Read"],
      "Files.ReadWrite.All": ["Files.Read.All", "Files.Read"],
      "Files.Read.All": ["Files.Read"],
      "Sites.ReadWrite.All": ["Sites.Read.All"],
      "Tasks.ReadWrite": ["Tasks.Read"],
      "Notes.ReadWrite": ["Notes.Read"],
    },
    sharedMailbox: {
      read: ["Mail.ReadWrite.Shared"],
      reach: ["Mail.Send.Shared"],
    },
  },
  // Entra may name a Graph scope by its full URI in a token's answer.
  scopePrefix: "https://graph.microsoft.com/",
  // Each with an Entra app registration of its own, since Entra puts every
  // scope a person ever granted an app into each token for it.
  extraGrants: {
    // The directory's (GRA-369), for the onboarding to know who works
    // where. For any organization it signs in at Entra's sign-in for work
    // accounts of any organization, held to the tenant the ID token's `tid`
    // names; the suite's own sign-in, and the documents', stay held to the
    // tenant the flow names.
    directory: {
      scopes: {
        openid: "Sign you in",
        profile: "Read your name",
        email: "Read your address",
        offline_access: "Stay signed in",
        "User.Read": "Read your profile",
        // Everyone's department, job title and manager:
        // `User.ReadBasic.All` holds names and addresses only.
        "User.Read.All": "Read the profiles of everyone in your organization",
        // The groups an admin maps to teams, and their members, nested
        // groups' included (GRA-2056): asked of every company when it
        // connects, so mapping a group never needs a second consent.
        // `GroupMember.ReadBasic.All` reads members only, not the groups
        // themselves, which a search and a group's properties need.
        "Group.ReadBasic.All": "Read your organization's groups",
      },
      requires: ["User.Read.All", "Group.ReadBasic.All"],
      anyTenant: { at: "organizations", claim: "tid" },
    },
    // The documents' (GRA-370), for the onboarding's documents step: the
    // admin picks files in SharePoint and OneDrive instead of downloading
    // and dropping them. Delegated: it opens what the admin who connected
    // it can open, and nothing more.
    documents: {
      scopes: {
        openid: "Sign you in",
        profile: "Read your name",
        email: "Read your address",
        offline_access: "Stay signed in",
        "User.Read": "Read your profile",
        "Files.Read.All": "Read the files you can open",
        "Sites.Read.All": "Read SharePoint sites you can open",
      },
      requires: ["Files.Read.All", "Sites.Read.All"],
    },
  },
});
