/** The ways out of the Brain: a question to Grasp, and the pages that own what the Brain only shows. */
export interface Leave {
  /** Puts a question in Grasp's chat, for the person to send. */
  ask: (question: string) => void;
  /** To Home, where every question is answered and every correction made. */
  home: () => void;
  workflows: () => void;
}
