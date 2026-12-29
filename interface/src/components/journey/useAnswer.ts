"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { Founder, JourneyServer } from "@/lib/journey/server";

const ASK_EVERY = 1000;

/** While `asking`, reads every second until there is an answer (`read` gives null while there is
 *  none). What arrives after the founder left the screen is dropped. */
export function useAnswer<T>(
  asking: boolean,
  read: () => Promise<T | null>,
  then: (answer: T) => void,
) {
  const readNow = useEffectEvent(read);
  const answered = useEffectEvent(then);
  useEffect(() => {
    if (!asking) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const answer = await readNow();
      if (!on) return;
      if (answer === null) timer = setTimeout(ask, ASK_EVERY);
      else answered(answer);
    };
    timer = setTimeout(ask, ASK_EVERY);
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [asking]);
}

/** What the server knows of the founder, or null while it is being read. It stays in the memory of
 *  the screen that shows it. `asked` changes when there may be something new. */
export function useFounder(server: JourneyServer, asked: unknown = null): Founder | null {
  const [founder, setFounder] = useState<Founder | null>(null);
  useEffect(() => {
    let asking = true;
    void server.readFounder().then((known) => {
      if (asking) setFounder(known);
    });
    return () => {
      asking = false;
    };
  }, [server, asked]);
  return founder;
}
