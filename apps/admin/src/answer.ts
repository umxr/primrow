import { useEffect, useState } from "react";
import type { CallServer } from "./server.ts";

/** A person writes more than one character. */
const WAIT_MS = 200;

/**
 * Reads the address again after each change of it or of `version`. The last answer stays until the
 * next one comes. It also stays with the error of a new read of the same address, because a person can
 * work with it.
 */
export function useAnswer<T>(callServer: CallServer, path: string | undefined, version?: number) {
  /** `path` is the address of this answer, and not of the next one. */
  const [answer, setAnswer] = useState<{ data?: T; error?: string; path?: string }>({});

  useEffect(() => {
    if (path === undefined) return setAnswer({});
    let isNewest = true;
    const timer = setTimeout(() => {
      callServer<T>("GET", path).then(
        (data) => isNewest && setAnswer({ data, path }),
        ({ message }: Error) =>
          isNewest &&
          setAnswer((last) => ({ ...(last.path === path && last), error: message, path })),
      );
    }, WAIT_MS);
    return () => {
      isNewest = false;
      clearTimeout(timer);
    };
  }, [callServer, path, version]);

  return answer;
}
