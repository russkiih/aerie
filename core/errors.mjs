/** An error whose message was written by Aerie, so it is safe to show. */
export class SafeError extends Error {
  constructor(message) {
    super(message);
    this.name = "SafeError";
  }
}
