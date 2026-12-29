/** The founder's own wallets, as the browser offers them. The real version lists what is installed
 *  and connects through it; the sample one (`sampleServer.ts`) names three that do not exist. */
export type FounderWallet = { id: string; name: string };

export interface FounderWallets {
  list(): readonly FounderWallet[];
  /** The address the wallet gives, or null when the founder closes its window. */
  connect(id: string): Promise<string | null>;
  /** Asks the wallet to pay a checkout. False when the founder closes its window. */
  pay(id: string, checkout: string): Promise<boolean>;
}

/** 0x1234...abcd, as wallets show it. */
export const shortAddress = (address: string): string =>
  `${address.slice(0, 6)}...${address.slice(-4)}`;
