import type {
  DocumentAiApi,
  DocumentCheckInput,
  DocumentCheckResult,
  DocumentRewriteInput,
  DocumentRewriteResult,
} from "@grasp-os/shared/document-ai";

import { checkDocument, rewriteInDocument } from "./document-ai.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// Writing help in a document over `/rpc` (`session.documentAi`), for
// anyone signed in who is a member: each call is document-ai.ts's, as that
// person, which checks what it is given against the shared schemas.

export class DocumentAiRpc extends CoreRpcTarget implements DocumentAiApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async rewrite(input: DocumentRewriteInput): Promise<DocumentRewriteResult> {
    return await withPerson(
      this.#check,
      async (person) => await rewriteInDocument(this.#env, person, input)
    );
  }

  async check(input: DocumentCheckInput): Promise<DocumentCheckResult> {
    return await withPerson(
      this.#check,
      async (person) => await checkDocument(this.#env, person, input)
    );
  }
}
