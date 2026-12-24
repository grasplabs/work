import type { BrainEntityRef } from "@grasp-os/shared/brain-memories";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { chatLink } from "../chat/chat-link.ts";

// A link to what an item on Home is about, as the prototype's
// (`components/target-link.tsx`): here a workflow, an App (or a
// section of its settings), an integration's account, a chat, the
// brain, a thing the Brain remembers, the skills, or a decision's own page.

/** Where an item can be opened: the page of what it is about. */
export type Target =
  | { kind: "independentWorkflow"; workflow: string; section?: "triggers" }
  /**
   * An App: its own page, or the section of its settings where what the
   * item is about is decided.
   */
  | { kind: "app"; app: string; place?: "connections" }
  | { kind: "integration"; integration: string }
  | { kind: "chat"; chat: string }
  | { kind: "teammate"; teammate: string }
  | { kind: "brain" }
  | { kind: "skills" }
  | { kind: "decision"; decision: string }
  | { kind: "memory"; entity: BrainEntityRef };

export const TargetLink = ({
  destination,
  ...props
}: { destination: Target } & Omit<ComponentProps<"a">, "href">) => {
  if (destination.kind === "independentWorkflow") {
    return (
      <Link
        params={{ workflow: destination.workflow }}
        search={
          destination.section === undefined
            ? {}
            : { view: "settings", section: destination.section }
        }
        to="/workflows/$workflow"
        {...props}
      />
    );
  }
  if (destination.kind === "app") {
    const { app, place } = destination;
    if (place === undefined) {
      return <Link params={{ app }} to="/apps/$app" {...props} />;
    }
    return (
      <Link
        params={{ app }}
        search={{ section: place }}
        to="/apps/$app/settings"
        {...props}
      />
    );
  }
  if (destination.kind === "integration") {
    return (
      <Link
        params={{ integration: destination.integration }}
        search={{ tab: "settings" }}
        to="/connectors/$integration"
        {...props}
      />
    );
  }
  if (destination.kind === "teammate") {
    return (
      <Link
        search={{ item: destination.teammate }}
        to="/teammates"
        {...props}
      />
    );
  }
  if (destination.kind === "brain") {
    return <Link to="/brain" {...props} />;
  }
  if (destination.kind === "skills") {
    return <Link to="/brain/skills" {...props} />;
  }
  if (destination.kind === "decision") {
    return (
      <Link
        params={{ decision: destination.decision }}
        to="/decisions/$decision"
        {...props}
      />
    );
  }
  if (destination.kind === "memory") {
    return (
      <Link
        search={{
          store: destination.entity.store,
          entity: destination.entity.id,
        }}
        to="/brain/memories"
        {...props}
      />
    );
  }
  return <Link {...chatLink(destination.chat)} {...props} />;
};
