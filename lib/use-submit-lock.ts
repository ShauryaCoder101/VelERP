"use client";

import { useCallback, useRef, useState } from "react";

/* Guards a submit handler against double clicks. The in-flight flag has to be a ref:
   two clicks inside the same frame both read the pre-render value of a state flag and
   both get through. The state exists only to re-render the disabled button. */
export function useSubmitLock() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (fn: () => void | Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, run };
}
