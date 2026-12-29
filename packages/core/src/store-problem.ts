/**
 * A reason why the shoppers of one store do not see its present products, or why its reports are not
 * complete, for the operator of the server. Alerts can go to other companies, so the texts have only codes and numbers.
 */
export interface StoreProblem {
  /** The same problem always has the same code. */
  code: string;
  text: string;
  firstStep: string;
  /** Work is late. A stop of the server also causes this, and then the server needs some minutes. */
  isDelay?: true;
  /** The work of the server is correct until it needs more minutes than this. */
  patienceMinutes?: number;
}
