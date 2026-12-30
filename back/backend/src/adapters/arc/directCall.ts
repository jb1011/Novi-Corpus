import {
  type Address,
  BaseError,
  ExecutionRevertedError,
  type Hex,
  decodeErrorResult,
  isAddressEqual,
  isHex,
  size,
  slice,
  zeroAddress,
} from "viem";
import type { PreparedLocalTx } from "./localSend";
import { revertData } from "./relay";

/**
 * A DIRECT CALL: the platform calls a contract itself, with data and no value, where a manager
 * call goes through the controller (relay.ts). What may be sent this way is a short list the
 * composition gives the adapter, and the checks that hold a call to it are here: pure, so they run
 * before anything is read, and again on what is about to be signed.
 *
 * No refusal of ours repeats the call's data, and nor do the errors a revert becomes here: it can
 * name addresses that belong in no log. A revert's reason is the contract's own text, cut short.
 */
export interface DirectCall {
  to: Address;
  data: Hex;
  /** A fixed word of ours, for refusals and ops lines. Never anything a client sent. */
  label: string;
}

/**
 * A direct call with everything fetched except its nonce: the result of
 * {ArcAdapter.prepareDirectCall} and the input to {ArcAdapter.signDirectCall}. It keeps the call
 * it was prepared from, so the signer can check that the transaction is that call.
 */
export interface PreparedDirectCall {
  call: DirectCall;
  /** The gas limit the caller decided on. */
  gas: bigint;
  /** The viem request: to, data, gas (always `gas`), fees, chain id. Its nonce is decided later,
   *  in the locked step. */
  request: PreparedLocalTx;
}

/**
 * The simulation reverted: the contract refuses this call, whoever pays for it. `reason` is what
 * the revert said, {@link MAX_REASON} characters of it at most and all on one line: the contract
 * wrote it, and it goes into our log lines. viem's own error is NOT carried as a cause: its message
 * spells out the call's data.
 */
export class DirectCallRevertedError extends Error {
  constructor(
    readonly label: string,
    readonly reason: string,
  ) {
    super(`${label} reverted in simulation: ${reason}`);
    this.name = "DirectCallRevertedError";
  }
}

/**
 * The simulation ran out of gas before the call ended: the node answers "gas required exceeds
 * allowance" at its own ceiling for one call. An estimate here carries no fee, so the sender's
 * balance has no part in it. No size of transaction we would sign makes the call, so a caller stops
 * as it does at a revert. viem's own error is not carried, for the same reason.
 */
export class DirectCallOutOfGasError extends Error {
  constructor(readonly label: string) {
    super(`${label} ran out of gas in simulation`);
    this.name = "DirectCallOutOfGasError";
  }
}

/** Throws unless `call` is one this server may send itself: real data, to a listed contract that
 *  is neither the zero address nor the controller, listed or not. */
export function assertDirectCallAllowed(
  call: DirectCall,
  allowed: { targets: readonly Address[] | undefined; controller: Address | undefined },
): void {
  const refuse = (why: string) => new Error(`ArcAdapter: ${call.label}: ${why}, refusing it`);
  if (isAddressEqual(call.to, zeroAddress)) throw refuse("the target is the zero address");
  if (allowed.controller && isAddressEqual(call.to, allowed.controller))
    throw refuse("the controller is never called directly (a relayed call has its own path)");
  if (!allowed.targets?.some((target) => isAddressEqual(call.to, target)))
    throw refuse(`${call.to} is not a contract this server may call directly`);
  if (call.data === "0x") throw refuse("the call has no data (a transfer is not a call)");
  // Bytes a node and a signer could read differently would not be the bytes that were simulated.
  if (!isHex(call.data) || call.data.length % 2 !== 0)
    throw refuse("the call's data is not whole bytes");
}

/** Throws unless the prepared transaction is exactly the call it says it is, on `chainId`. */
export function assertRequestIsTheCall(prepared: PreparedDirectCall, chainId: number): void {
  const { call, gas, request } = prepared;
  const refuse = (why: string) =>
    new Error(`ArcAdapter: ${call.label}: the prepared transaction ${why}, refusing to sign it`);
  if (!request.to || !isAddressEqual(request.to, call.to))
    throw refuse(`is not addressed to the call's target (to ${request.to}, target ${call.to})`);
  if (typeof request.data !== "string" || request.data.toLowerCase() !== call.data.toLowerCase())
    throw refuse("carries data that is not the call's");
  if (request.gas !== gas)
    throw refuse(`has a gas (${request.gas}) that is not the limit it was prepared with (${gas})`);
  if (request.value !== undefined && request.value !== 0n)
    throw refuse(`carries a value (${request.value}), and a direct call carries none`);
  // A request that names no chain is refused too: such bytes can be valid on every chain.
  if (request.chainId !== chainId)
    throw refuse(`is for chain ${request.chainId}, not this adapter's chain ${chainId}`);
  // The other kinds of transaction carry more than a call (wallet authorizations, blobs), and
  // nothing of that was simulated. An access list was not either.
  if (request.type !== "eip1559" || request.accessList !== undefined)
    throw refuse(`is not a plain call (type ${request.type})`);
}

/**
 * What a failed simulation throws. A revert becomes a `DirectCallRevertedError`, a call that ran
 * out of the node's gas a `DirectCallOutOfGasError`; anything else is a node that answered nothing
 * about the call, and goes on exactly as viem threw it.
 *
 * A revert needs no data to be one: the Safe proxy factory reverts with none when an account's
 * setup fails. viem gives its revert class to "gas required exceeds allowance" as well, where the
 * contract said nothing, so that answer is told apart by its words.
 */
export function directCallError(err: unknown, label: string): unknown {
  if (!(err instanceof BaseError)) return err;
  const revert = err.walk((e) => e instanceof ExecutionRevertedError);
  if (!(revert instanceof ExecutionRevertedError)) return err;
  if (/gas required exceeds allowance/i.test(revert.details))
    return new DirectCallOutOfGasError(label);
  return new DirectCallRevertedError(label, shortReason(revertData(err)));
}

/** The most of a revert's reason that is kept. */
const MAX_REASON = 100;

/** The text of a `require`, a panic's code, or the selector of an error we do not know: cut to
 *  {@link MAX_REASON}, with a space for every character that is not one to read (a control
 *  character, a line's end, half of a pair). */
function shortReason(data: Hex | undefined): string {
  if (data === undefined) return "no reason given";
  try {
    const { errorName, args } = decodeErrorResult({ data });
    const said = errorName === "Error" ? String(args[0]) : `${errorName}(${args.join(", ")})`;
    return said.slice(0, MAX_REASON).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ");
  } catch {
    return `error ${slice(data, 0, 4)}`;
  }
}
