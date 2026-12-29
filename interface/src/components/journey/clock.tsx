"use client";

import { useEffect, useState } from "react";
import { clock, secondsLeft } from "@/lib/journey/agent";
import { WAIT } from "@/lib/journey/words";
import { ClockIcon } from "./icons";

/** The time that is really left. Give it `expiresAt` as its key: a new time is a new clock. */
export function Clock({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="j-clock">
      <ClockIcon size={17} />
      <span>{WAIT.left}</span>
      <strong role="timer">{clock(secondsLeft(expiresAt, now))}</strong>
    </p>
  );
}

/** Whether a time is over. */
export function useRanOut(expiresAt: number | null): boolean {
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => setOver(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expiresAt !== null && over === expiresAt;
}
