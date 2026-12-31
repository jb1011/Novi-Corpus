import { BaseError } from "viem";

/** The class of what was thrown. Of viem's errors the innermost: the outer ones only repeat which
 *  call failed. */
export function classOf(err: unknown): string {
  if (err instanceof BaseError) {
    const inner = err.walk((e) => !((e as BaseError).cause instanceof BaseError));
    return (inner ?? err).name;
  }
  return err instanceof Error ? err.name : typeof err;
}
