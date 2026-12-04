import { sqliteTable, text } from "drizzle-orm/sqlite-core";

// The columns core's own inserts into Better Auth's tables write, each set
// declared as a table of its own: drizzle's `insert().select()` names every
// column its table declares, in order, and a D1 batch takes no raw
// statement with values. With the whole table (schema.ts), a column a
// Better Auth plugin adds would leave each select a value short; with
// these, it takes its default. Not in schema.ts, so no migration is made
// from them. Each select gives its values in the order declared here.

/** A user as the directory or a guest invitation makes one. */
export const insertedUsers = sqliteTable("users", {
  id: text().notNull(),
  name: text().notNull(),
  email: text().notNull(),
  emailVerified: text("email_verified").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** The account the directory keeps of someone it made a member. */
export const insertedAccounts = sqliteTable("accounts", {
  id: text().notNull(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull(),
  oid: text(),
  verifiedTenant: text("verified_tenant"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** A membership the directory or a guest invitation makes. */
export const insertedMembers = sqliteTable("members", {
  id: text().notNull(),
  organizationId: text("organization_id").notNull(),
  userId: text("user_id").notNull(),
  role: text().notNull(),
  createdAt: text("created_at").notNull(),
});

/** An invitation an admin makes (members.ts). */
export const insertedInvitations = sqliteTable("invitations", {
  id: text().notNull(),
  organizationId: text("organization_id").notNull(),
  email: text().notNull(),
  role: text(),
  status: text().notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  inviterId: text("inviter_id").notNull(),
});

/** A team the staff list makes (staff-list-teams.ts). */
export const insertedTeams = sqliteTable("teams", {
  id: text().notNull(),
  name: text().notNull(),
  memberCount: text("member_count").notNull(),
  organizationId: text("organization_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at"),
});

/** A team membership the directory's read makes (directory-teams.ts). */
export const insertedTeamMembers = sqliteTable("team_members", {
  id: text().notNull(),
  teamId: text("team_id").notNull(),
  userId: text("user_id").notNull(),
  membershipKey: text("membership_key"),
  createdAt: text("created_at"),
});

/** A guest code's send, counted (auth/guest-codes.ts). */
export const insertedVerifications = sqliteTable("verifications", {
  id: text().notNull(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
