/**
 * The Worker the admin's tests run (vite.test.config.ts): the admin's own
 * entry, with the deployer's entrypoint and objects beside it, which the
 * admin reaches through its `DEPLOYER` binding as it does deployed. Never
 * built or deployed: production runs the two as Workers of their own.
 */
export { default } from "../src/server.ts";
export { AdminLive, AdminRuns, Deployer } from "../../deployer/src/index.ts";
export { InterviewLab, LabAdmin } from "../../interview-lab/src/index.ts";
