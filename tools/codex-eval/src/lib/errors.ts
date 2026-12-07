export class EvalError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export function fail(code: string, message: string): never { throw new EvalError(code, message); }
export function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}
export function isMissing(error: unknown): boolean { return errorCode(error) === "ENOENT"; }
export type Warning = { code: string; message: string };
