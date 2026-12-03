import { z } from "zod";

import type {
  DirectoryDeletedFailure,
  DirectoryProvider,
  DirectoryReadFailure,
} from "./directory.ts";
import { defineErrorFamily } from "./errors.ts";
import type { Role } from "./roles.ts";

/** A person in the organization, as admins see them. */
export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  /** When they first signed in (ISO 8601). */
  joinedAt: string;
  /**
   * Their suspension, while they are suspended (they may not act or be
   * read as): since when (ISO 8601), and why, as the directory has their
   * account now (`DirectoryAccount`). Only the directory lifts it, at its
   * next daily read once it holds the account turned on again.
   */
  suspension: { since: string; reason: DirectoryAccount } | null;
}

/**
 * A guest (`guestRole`): someone outside the company, invited by address,
 * who signs in with a code mailed to them and reaches nothing of the
 * company. Never a member: listed apart from them.
 */
export interface Guest {
  userId: string;
  email: string;
  /** When they were invited (ISO 8601). */
  invitedAt: string;
}

/**
 * A member's account as the organization's directory holds it now: turned
 * on, turned off, deleted (Entra keeps a deleted account 30 days), or not
 * in it at all.
 */
export type DirectoryAccount = "enabled" | "disabled" | "deleted" | "unlisted";

/**
 * One of the organization's teams, as admins manage them: who is in it,
 * by user ID. Teams are made and changed through Better Auth's
 * organization routes (`/api/auth/organization/*`), which audit each
 * change; this is only how an admin reads them all, as Better Auth lists
 * a team's members only to those in it.
 */
export interface OrganizationTeam {
  id: string;
  name: string;
  memberIds: string[];
}

/** A member, by name, as the directory's placement shows them to admins. */
export interface PlacedMember {
  userId: string;
  name: string;
  email: string;
}

/** A team, by its ID and name. */
export interface TeamName {
  id: string;
  name: string;
}

/**
 * A member who may act and is in no team (GRA-2056, slice 4), with what
 * the directory says of them: an admin places them by hand.
 */
export interface UnplacedMember extends PlacedMember {
  /**
   * Their department as the directory holds it: empty for none, null when
   * the directory holds no account of theirs (or none is read).
   */
  department: string | null;
  /** The team that department is linked to, if it is. */
  departmentTeam: TeamName | null;
}

/**
 * A member in a team the directory's read put them in, which their
 * department there no longer fills (GRA-2135): the read moves them only
 * into the team their department fills, so they stay until an admin acts.
 */
export interface DirectoryMover extends PlacedMember {
  /** The team the read put them in. */
  team: TeamName;
  /** Their department as the directory holds it now; empty for none. */
  department: string;
  /** The team that department is linked to, if it is. */
  departmentTeam: TeamName | null;
}

/**
 * An admin's hand add (`kept`) or removal of a member tied to the
 * directory, in a team: the directory's read leaves that pair as the
 * admin set it until an admin releases it (`releaseTeamPin`).
 */
export interface TeamPin extends PlacedMember {
  team: TeamName;
  kept: boolean;
  /** When an admin set it (ISO 8601). */
  pinnedAt: string;
}

/** Who the directory leaves for an admin to place, and what admins placed by hand. */
export interface DirectoryPlacement {
  unplaced: UnplacedMember[];
  movers: DirectoryMover[];
  pins: TeamPin[];
}

/**
 * Where the daily read of one of the organization's directories stands
 * (GRA-2056), for its admins: the read last applied, and what went wrong
 * since. A failed read changed nothing, and is tried again every quarter
 * hour until one is applied.
 */
export interface DirectoryRead {
  provider: DirectoryProvider;
  /** When the last read was applied (ISO 8601); null before one was. */
  readAt: string | null;
  /** How many people that read listed turned on, and how many turned off. */
  people: number | null;
  disabled: number | null;
  /**
   * Why the reads since `readAt` failed, and when the last one did; null
   * when none failed since.
   */
  failure: { code: DirectoryReadFailure; at: string } | null;
  /**
   * Why the last applied read went without the directory's deleted
   * accounts (`directory.deleted_refused` or `directory.deleted_unsupported`):
   * nobody was suspended for an account deleted there. Null when it read them.
   */
  deletedFailure: DirectoryDeletedFailure | null;
}

/**
 * An admin's invitation, not taken up yet: the role `email` gets when they
 * first sign in through the organization's IdP. Grasp sends no email;
 * whoever invites tells them.
 */
export interface Invitation {
  id: string;
  /** Lowercased, in one of the deployment's sign-in domains. */
  email: string;
  role: Role;
  /** Who invited them, by name. */
  invitedBy: string;
  /** When (ISO 8601). */
  invitedAt: string;
  /** When it lapses unused (ISO 8601): they then join as users. */
  expiresAt: string;
}

/** Where one area of a person's erasure stands. */
export interface ErasureArea {
  /** The area, as the erasure names it: `identity` and so on. */
  area: string;
  /**
   * `pending` until done, retried until then; `complete` once done;
   * `skipped` when it couldn't be done and won't be tried again (an
   * interview whose address was released, say): left as it is.
   */
  state: "pending" | "complete" | "skipped";
}

/** A person's erasure, as admins see it. */
export interface Erasure {
  /** When an admin asked for it (ISO 8601). */
  requestedAt: string;
  /** When every area was done (ISO 8601), or null while any is pending. */
  completedAt: string | null;
  areas: ErasureArea[];
}

/**
 * What an admin sees before erasing someone (GRA-903): who they are now,
 * whether they were removed, which only then may be erased, and their
 * erasure, if one was asked for.
 */
export interface ErasurePreview {
  userId: string;
  /** Their name; empty for a guest, who is shown by their address. */
  name: string;
  /** Their email, or null once their erasure erased it. */
  email: string | null;
  removed: boolean;
  erasure: Erasure | null;
  /**
   * The areas erasing them takes, in the order they run: exactly what
   * this deployment's erasure does, so nothing more is promised.
   */
  areas: string[];
  /**
   * Whether the address that was theirs is kept out once they're erased:
   * signing in or being invited under it is refused, until an admin
   * releases it (`releaseAddress`) because the company gave it to someone
   * else.
   */
  addressKeptOut: boolean;
}

/**
 * Someone an admin removed, as admins see them, for erasing them
 * (GRA-903): their email until their erasure erases it, and where that
 * stands.
 */
export interface RemovedPerson {
  userId: string;
  /** Their name; empty for a guest, who is shown by their address. */
  name: string;
  /** Their email, or null once their erasure erased it. */
  email: string | null;
  /** When they were removed (ISO 8601). */
  removedAt: string;
  erasure: Erasure | null;
  /** As `ErasurePreview.addressKeptOut`. */
  addressKeptOut: boolean;
}

/**
 * Where a page of removed people or erasures goes on from: the last one
 * shown, by its time (`at`, ISO 8601) and the person's ID. The next page
 * lists those before it.
 */
export interface ErasureCursor {
  at: string;
  userId: string;
}

/** A page of the people admins removed, most recently removed first. */
export interface RemovedPeoplePage {
  people: RemovedPerson[];
  /** Whether more follow: list again from the last one's cursor. */
  more: boolean;
}

/**
 * The organization's members, over `/rpc`, for admins only (never Grasp
 * staff), but for inviting a guest, which builders may too: offboarding. Removing someone is for good: every session they
 * have ends, their open connections close on their next call, their
 * personal connections are disconnected, and signing in again doesn't
 * bring them back.
 */
export interface MembersApi {
  list: () => Promise<Member[]>;
  /** The organization's teams by name, each with its members. */
  teams: () => Promise<OrganizationTeam[]>;
  /** Where the daily read of each directory read stands; none before one was tried. */
  directoryReads: () => Promise<DirectoryRead[]>;
  /**
   * Removes the member with `userId`. Removing someone already removed
   * finishes what the first removal left undone (disconnecting their
   * personal connections), so it is safe to try again.
   */
  remove: (userId: string) => Promise<{ connectionsDisconnected: number }>;
  /** Ends every session of the member with `userId`, who stays a member. */
  revokeSessions: (userId: string) => Promise<void>;
  /**
   * Gives the member with `userId` `role`. Refused when it would leave the
   * organization without an admin.
   */
  setRole: (userId: string, role: Role) => Promise<void>;
  /** The invitations nobody has taken up yet, newest first. */
  invitations: () => Promise<Invitation[]>;
  /**
   * Invites `email` as `role`: their first sign-in makes them a member
   * with it. Refused for an address outside the sign-in domains, someone
   * who is a member already, removed, or invited already.
   */
  invite: (email: string, role: Role) => Promise<Invitation>;
  /** Withdraws an invitation nobody has taken up: they'd join as users. */
  withdrawInvitation: (invitationId: string) => Promise<void>;
  /**
   * The organization's guests, by address. An admin removes one as any
   * member (`remove`), which ends their sessions.
   */
  guests: () => Promise<Guest[]>;
  /**
   * Invites `email` as a guest, also when nobody holds an account under
   * it yet: they sign in with a code mailed to them, and reach nothing
   * until something is shared with them. For admins and builders. Refused
   * for an address someone already holds (a member, someone removed or
   * suspended, Grasp staff), an erased person's, and one of the company's
   * own sign-in domains or Grasp staff's, and for every address where the
   * deployment sends no mail, as a guest then gets no code. An address
   * that is a guest's already answers that guest. Answers the guest's user
   * ID.
   */
  inviteGuest: (email: string) => Promise<{ userId: string }>;
  /**
   * What erasing the person with `userId` would do, or where their erasure
   * stands: for a removed person only to be erased.
   */
  erasure: (userId: string) => Promise<ErasurePreview>;
  /**
   * Erases the removed person with `userId` (GRA-903): each area the
   * preview names (`ErasurePreview.areas`) goes; their name and ID stay on
   * the company's records, so what they did stays traceable. `name` must be
   * their name exactly as the preview showed it; a guest's, who has none,
   * their address. Asking again while it runs, or after, answers where it
   * stands.
   */
  erase: (userId: string, name: string) => Promise<Erasure>;
  /**
   * Lets `email` in again once it was an erased person's: the company gave
   * the address to someone else. Anyone signing in under it then comes
   * in, the erased person too, if their IdP still has the address.
   * Audited by the erased person's ID only. Answers whether an erased
   * person's address it was.
   */
  releaseAddress: (email: string) => Promise<{ released: boolean }>;
  /**
   * The people admins removed, most recently removed first, with where
   * each one's erasure stands: who an admin may erase, and who they did.
   * The latest page, or the page before `before`.
   */
  removed: (before?: ErasureCursor) => Promise<RemovedPeoplePage>;
  /**
   * Lets the organization's directory decide again whether the member with
   * `userId` is in team `teamId`: takes away the pin an admin's hand add or
   * removal put on them there, audited. The membership stays as it is
   * until the directory's next daily read. Answers whether there was one.
   */
  releaseTeamPin: (
    userId: string,
    teamId: string
  ) => Promise<{ released: boolean }>;
  /**
   * Who of the members the directory leaves for an admin to place (in no
   * team; in a team its read made that their department no longer fills),
   * and every hand pin on a member tied to the directory.
   */
  directoryPlacement: () => Promise<DirectoryPlacement>;
  /**
   * Makes a team named `name`, with nobody in it yet. Refused for a name
   * the staff list gives a team it hasn't made yet. Answers its ID.
   */
  createTeam: (name: string) => Promise<{ id: string }>;
  /** Renames team `teamId` to `name`, refused as `createTeam` is. */
  renameTeam: (teamId: string, name: string) => Promise<void>;
  /** Deletes team `teamId`. Refused while the staff list names it. */
  deleteTeam: (teamId: string) => Promise<void>;
  /**
   * Puts the member with `userId` in team `teamId`, pinned there: the
   * directory's read never takes them out (`releaseTeamPin` lets it).
   */
  addTeamMember: (teamId: string, userId: string) => Promise<void>;
  /**
   * Takes the member with `userId` out of team `teamId`, pinned out: the
   * directory's read never puts them back (`releaseTeamPin` lets it).
   */
  removeTeamMember: (teamId: string, userId: string) => Promise<void>;
}

/**
 * A person's name as they give it themselves (`SessionApi.setName`): what
 * Grasp calls them everywhere. Their sign-in sets it when they first come
 * in, and never again after, so a name they give stays theirs.
 */
export const personNameSchema = z
  .string()
  .trim()
  // At most 100 characters, counted in code points (`u`), as the error
  // says, not in the UTF-16 units `max` counts: a rare CJK character is
  // one. Not in graphemes, which combining marks make any length.
  .regex(/^.{0,100}$/su)
  // Shown as one line beside what others write, so no control characters,
  // no line or paragraph separators, and no bidi controls, which could
  // turn the text around it (a name that reads as someone else's). No tag
  // characters, which hide text beside a letter (an emoji flag that uses
  // them goes too), and no half of a surrogate pair alone (`Cs`): only a
  // well-formed string, checked so because `isWellFormed` is newer than
  // some browsers the web build targets.
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_C}\p{Cs}\u{E0000}-\u{E007F}]*$/u)
  // At least one letter or digit that is drawn, so a name is never blank
  // to the eye (a zero-width space, a Hangul filler). Format characters
  // stay allowed beside one: emoji, Persian and Indic text need joiners.
  .regex(/(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u);

/**
 * Why a change to a member was refused or not finished: an admin's, or a
 * member's own (`member.name_invalid`).
 */
export const memberErrors = defineErrorFamily({
  "member.not_found": "Grasp can't find this person. Reload the page.",
  "member.self":
    "You can't remove yourself or end your own sessions here. Ask another admin, or sign out.",
  "member.connections_pending":
    "They're removed, but some of their personal connections aren't disconnected yet. Grasp keeps trying by itself.",
  "member.role_invalid": "That isn't a role here.",
  "member.name_invalid":
    "Enter a name of up to 100 characters on one line, with at least one letter or digit.",
  "member.role_changed":
    "Another admin changed their role at the same time. Check it, and try again.",
  "member.last_admin":
    "Your company needs at least one admin. Make someone else an admin first.",
  "member.invite_email":
    "Use an email address at one of the domains your company signs in with.",
  "member.invite_member": "They're a member already.",
  "member.invite_removed":
    "Removed people can't be invited again. If they were erased and their address is now someone else's, an admin can release it in Settings › Members and roles.",
  "member.invite_pending": "They're invited already.",
  "member.guest_email": "Enter a valid email address.",
  "member.guest_refused":
    "This address belongs to someone in your company or at Grasp, so it can't be a guest's.",
  "member.guest_no_mail":
    "Guests sign in with a code sent by email, and Grasp sends no email here, so nobody can be invited as a guest.",
  "member.invitation_not_found":
    "This invitation is no longer open: it was accepted or withdrawn.",
  "member.erase_not_removed":
    "Remove them from your company first: only someone removed can be erased.",
  "member.invalid": "That isn't a page of this list as it was shown.",
  "member.erase_name_mismatch":
    "That isn't their name as it stands now. Check who you're erasing, and type their name exactly.",
  "member.release_erasing":
    "Their data is still being erased. Try again in a minute.",
});

/** Why an admin's change to a team was refused (`MembersApi.createTeam` and the rest). */
export const teamErrors = defineErrorFamily({
  "team.invalid": "That isn't a valid request for a team.",
  "team.not_found": "This team no longer exists. Reload the page.",
  "team.name_invalid":
    "Give the team a name of up to 80 characters, on one line, with no hidden characters.",
  "team.person_gone":
    "Someone here is no longer a member of your company. Reload the page.",
  "team.not_in_team":
    "Someone here is no longer in this team. Reload the page.",
  "team.on_staff_list":
    "This team is on the staff list. Take it off there and confirm the list first.",
  "team.name_on_staff_list":
    "A team on the staff list has this name. It appears here once the staff list is confirmed.",
});
