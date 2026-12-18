/**
 * Write App tests under `tests/`. Import `appTest` from this module
 * and `expect` from `vitest`.
 * Call the App through its public references from `@server/_generated/api`.
 *
 * @module
 */

export { appTest, GraspError } from "@grasp-os/runtime/testing";
export type {
  AppTestContext,
  AppTestFunction,
  AppTestSuite,
  LiveQuery,
  PublicReference,
  TestClock,
  TestDecisionAnswer,
  TestEffects,
  TestIdentity,
  TestIdentityFields,
  TestRun,
  TestRunContext,
  TestRunOutcome,
  TestRuns,
  TestStartOptions,
  WorkflowTestRun,
} from "@grasp-os/runtime/testing";
