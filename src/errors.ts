/** Typed error thrown for invalid input, configuration, or snapshot data. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}
