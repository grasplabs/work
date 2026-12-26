import { isAdmin } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import {
  BuildingIcon,
  CableIcon,
  CircleUserIcon,
  ClockIcon,
  ContrastIcon,
  FileInvoiceIcon,
  LockIcon,
  KeyIcon,
  MessageCircleIcon,
  StickyNoteIcon,
  UsersIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// Settings' sections as data, in the order they are listed: the sidebar
// lists them as a level of its own while a Settings page is open
// (frame/app-sidebar.tsx), and the Settings layout names the one that is
// open (routes/_shell.settings.tsx). Who may see a section is part of its data, and `sectionsFor`
// filters by it alone. Core checks the role on every call whatever is
// listed: this only keeps out of sight what someone can't use.

/** Where a section lives. */
type SettingsHref =
  | "/settings/workspace"
  | "/settings/members"
  | "/settings/teams"
  | "/settings/chat-apps"
  | "/settings/ai-providers"
  | "/settings/audit"
  | "/settings/billing"
  | "/settings/profile"
  | "/settings/appearance"
  | "/settings/instructions"
  | "/settings/personal-ai"
  | "/settings/security";

/** Who may see a section: everyone, or the organization's admins, Grasp staff among them. */
type SettingsAudience = "everyone" | "admins" | "personal";

type SettingsGroupId = "workspace" | "account";

interface SettingsGroup {
  id: SettingsGroupId;
  title: MessageDescriptor;
}

interface SettingsSection {
  /** Stable: a rename changes only the label. */
  id: string;
  label: MessageDescriptor;
  href: SettingsHref;
  group: SettingsGroupId;
  icon: IconData;
  audience: SettingsAudience;
  /**
   * The page runs the page's whole width (a log beside its details);
   * every other section stands in one centred column.
   */
  wide?: true;
  /** Who isn't its audience may still follow a link to it, and reads it without changing it. */
  readable?: true;
}

const settingsGroups: readonly SettingsGroup[] = [
  // The person's own account first: the one group everyone has.
  {
    id: "account",
    title: msg({ message: "Account", context: "settings group" }),
  },
  {
    id: "workspace",
    title: msg({ message: "Workspace", context: "settings group" }),
  },
];

const settingsSections: readonly SettingsSection[] = [
  {
    id: "profile",
    label: msg`Profile`,
    href: "/settings/profile",
    group: "account",
    icon: CircleUserIcon,
    audience: "everyone",
  },
  {
    id: "appearance",
    label: msg`Appearance`,
    href: "/settings/appearance",
    group: "account",
    icon: ContrastIcon,
    audience: "everyone",
  },
  {
    // What their chats start with.
    id: "instructions",
    label: msg`Instructions`,
    href: "/settings/instructions",
    group: "account",
    icon: StickyNoteIcon,
    audience: "everyone",
  },
  {
    id: "personal-ai",
    label: msg`My AI`,
    href: "/settings/personal-ai",
    group: "account",
    icon: KeyIcon,
    audience: "personal",
  },
  {
    id: "security",
    label: msg`Security`,
    href: "/settings/security",
    group: "account",
    icon: LockIcon,
    audience: "everyone",
  },
  {
    id: "workspace",
    label: msg`Workspace`,
    href: "/settings/workspace",
    group: "workspace",
    icon: BuildingIcon,
    audience: "admins",
    readable: true,
  },
  {
    id: "members",
    label: msg`Members and roles`,
    href: "/settings/members",
    group: "workspace",
    icon: UsersIcon,
    audience: "admins",
  },
  {
    id: "teams",
    label: msg`Teams`,
    href: "/settings/teams",
    group: "workspace",
    icon: WorkflowIcon,
    audience: "admins",
  },
  {
    id: "chat-apps",
    label: msg`Chat apps`,
    href: "/settings/chat-apps",
    group: "workspace",
    icon: MessageCircleIcon,
    audience: "admins",
  },
  {
    id: "ai-providers",
    label: msg`AI & spend`,
    href: "/settings/ai-providers",
    group: "workspace",
    icon: CableIcon,
    audience: "admins",
  },
  {
    id: "audit",
    label: msg`Audit trail`,
    href: "/settings/audit",
    group: "workspace",
    icon: ClockIcon,
    audience: "admins",
    wide: true,
  },
  {
    id: "billing",
    label: msg`Billing`,
    href: "/settings/billing",
    group: "workspace",
    icon: FileInvoiceIcon,
    audience: "admins",
  },
];

/** Who is looking: their role. */
interface SettingsViewer {
  role: Role;
  personalAvailable?: boolean;
}

const maySee = (audience: SettingsAudience, viewer: SettingsViewer): boolean =>
  audience === "personal"
    ? viewer.personalAvailable === true
    : audience === "everyone" || isAdmin(viewer.role);

/** The sections `viewer` may see, in their order. */
export const sectionsFor = (viewer: SettingsViewer): SettingsSection[] =>
  settingsSections.filter((section) => maySee(section.audience, viewer));

/** Whether `viewer` may open the Settings page at `pathname`: a section for them, or one everyone may read. */
export const mayOpen = (pathname: string, viewer: SettingsViewer): boolean => {
  const section = settingsSections.find(({ href }) =>
    pathname.startsWith(href)
  );
  return (
    section === undefined ||
    section.readable === true ||
    maySee(section.audience, viewer)
  );
};

/** The groups `viewer` sees, each with its sections; a group with none is left out. */
export const groupedSectionsFor = (
  viewer: SettingsViewer
): { group: SettingsGroup; sections: SettingsSection[] }[] => {
  const visible = sectionsFor(viewer);
  return settingsGroups
    .map((group) => ({
      group,
      sections: visible.filter((section) => section.group === group.id),
    }))
    .filter(({ sections }) => sections.length > 0);
};
