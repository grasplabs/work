// The gateway: the one door through which an organization's deployment
// reaches what Grasp holds for it and it must hold no secret of. One
// entrypoint per service, each in a module of its own that shares nothing
// with the other: connect, the default (connect.ts), and mail, `Mail`
// (mail.ts). A placed core reaches each through a service binding the
// admin sets as it uploads core, with props naming the organization's own
// (apps/admin's src/hosting/inventory.ts).
export { default } from "./connect.ts";
export { Mail } from "./mail.ts";
