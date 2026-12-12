// `@grasp-os/runtime/check`: the check of a workflow's JavaScript
// expressions (expression-check.ts) and the oxc parser it reads them with
// (oxc-parse.ts), for the compiler and @grasp-os/workflow-schema.

export {
  allowedMethods,
  blockedProperties,
  checkExpression,
  checkRoots,
  workflowExpressionRoots,
  runtimeNames,
} from "./expression-check.ts";
export type {
  ExpressionError,
  ExpressionErrorCode,
  ExpressionRead,
  RuntimeName,
} from "./expression-check.ts";
export { parseExpression, parseProgram } from "../common/oxc-parse.ts";
export type { Comment, Language } from "../common/oxc-parse.ts";
