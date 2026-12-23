/**
 * The input cannot be processed no matter how many times we retry (not a
 * video, unreadable container). The processor turns it into BullMQ's
 * `UnrecoverableError` so the job fails without further attempts.
 */
export class UnprocessableMediaException extends Error {
  constructor(message: string) {
    super(message);
    this.name = UnprocessableMediaException.name;
  }
}
