export class NoteError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
