// The gateway: the one door through which an organization's deployment
// reaches what Grasp holds for it and it must hold no secret of. One
// entrypoint per service, each in a module of its own that shares nothing
// with the other: connect, the default (connect.ts), mail, `Mail`
// (mail.ts), with each organization's quota (mail-quota.ts, set by the
// deployer through mail-control.ts), and the package builder, `Builder`
// (builder.ts), with the object that owns each of its containers
// (builder-instance.ts) and their one way out (package-store.ts). A
// placed core reaches each through a service binding the deployer sets as
// it uploads core, with props naming the organization's own (apps/deployer's
// src/hosting/inventory.ts); the deployer alone binds `MailControl`, to read
// and set the quotas.
export { Builder } from "./builder.ts";
export { BuilderInstance } from "./builder-instance.ts";
export { PackageStore } from "./package-store.ts";
export { default } from "./connect.ts";
export { Mail } from "./mail.ts";
export { MailControl } from "./mail-control.ts";
export { MailQuota } from "./mail-quota.ts";
