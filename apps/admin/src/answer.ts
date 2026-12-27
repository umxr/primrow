import { useEffect, useState } from "react";
import type { CallServer } from "./server.ts";

/** A person writes more than one character. */
const WAIT_MS = 200;

/** Reads the address again after each change. The last answer stays until the next one comes. */
export function useAnswer<T>(callServer: CallServer, path: string | undefined) {
  const [answer, setAnswer] = useState<{ data?: T; error?: string }>({});

  useEffect(() => {
    if (path === undefined) return setAnswer({});
    let isNewest = true;
    const show = (next: typeof answer) => {
      if (isNewest) setAnswer(next);
    };
    const timer = setTimeout(() => {
      callServer<T>("GET", path).then(
        (data) => show({ data }),
        (error: Error) => show({ error: error.message }),
      );
    }, WAIT_MS);
    return () => {
      isNewest = false;
      clearTimeout(timer);
    };
  }, [callServer, path]);

  return answer;
}
