import { type ChangeEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { type CallServer, isTooLarge, withoutPlace } from "./server.ts";
import { type FileFormat, type FileRow, readRows, writeRows } from "./words-file.ts";

/** The server accepts a request of this size. */
const MAX_BYTES = 1_000_000;
/** Also correct for a smaller file, because its request can be larger than the file. */
const TOO_LARGE =
  "The file is too large. Divide it into smaller files, with 1,000 entries at most in each one.";

/** The site around a frame can block a download, and the page cannot find out. */
const IS_ALONE = window.top === window;

type Verdict = { state: "new" | "known" } | { state: "refused"; error: string };
type Verdicts = { version: number; synonyms: Verdict[]; redirects: Verdict[] };

interface Result<T> {
  /** The version of the draft on the page, when the page asked the server. */
  askedFor: number;
  /** The version that the server compared the file with. */
  version: number;
  added: { row: number; entry: T }[];
  known: number;
  faults: { row: number; error: string }[];
}

function toResult<T>(rows: FileRow<T>[], verdicts: Verdict[]) {
  const result: Pick<Result<T>, "added" | "known" | "faults"> = { added: [], known: 0, faults: [] };
  const next = verdicts.values();
  for (const one of rows) {
    if ("error" in one) {
      result.faults.push(one);
      continue;
    }
    const verdict = next.next().value;
    if (verdict?.state === "refused") result.faults.push({ row: one.row, error: verdict.error });
    else if (verdict?.state === "new") result.added.push(one);
    else result.known++;
  }
  return result;
}

interface FileImportProps<T> {
  format: FileFormat<T>;
  callServer: CallServer;
  /** The list of the draft, and the version of this draft. */
  all: T[];
  version: number;
  describe: (one: T) => string;
  /** Adds the entries to this version of the draft, or tells the person why not. */
  onAdd: (entries: T[], version: number) => Promise<boolean>;
}

/** Adds the rows of a CSV file to the draft, after the person saw what the file does. */
export function FileImport<T>(props: FileImportProps<T>) {
  const { format, callServer, all, version, describe, onAdd } = props;
  const { list, columns, examples } = format;
  const [file, setFile] = useState<{ name: string; rows: FileRow<T>[] }>();
  const [result, setResult] = useState<Result<T>>();
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const isAdding = useRef(false);
  const address = useMemo(
    () => `data:text/csv;charset=utf-8,${encodeURIComponent(writeRows(all, format))}`,
    [all, format],
  );

  // Again after each change of the draft, because an entry can come or go, and when the person asks.
  useEffect(() => {
    if (!file) return;
    let isNewest = true;
    const entries = file.rows.flatMap((one) => ("entry" in one ? [one.entry] : []));
    callServer<Verdicts>("POST", "/v1/rules/draft/check", { [list]: entries }).then(
      (answer) => {
        if (!isNewest) return;
        const { version: compared, [list]: verdicts } = answer;
        setResult({ askedFor: version, version: compared, ...toResult(file.rows, verdicts) });
        setError(undefined);
      },
      (error: Error) => {
        if (!isNewest) return;
        // The numbers are from before the last change.
        setResult(undefined);
        setError(isTooLarge(error) ? TOO_LARGE : withoutPlace(error.message));
      },
    );
    return () => {
      isNewest = false;
    };
  }, [callServer, file, list, version, tries]);

  function show(next: typeof file, nextError?: string) {
    setFile(next);
    setResult(undefined);
    setError(nextError);
  }

  async function select({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const selected = input.files?.[0];
    if (!selected) return;
    // Without this, the browser ignores the same file after the person corrected it.
    input.value = "";
    show(undefined);
    try {
      if (selected.size > MAX_BYTES) throw new Error(TOO_LARGE);
      const bytes = await selected.arrayBuffer().catch(() => {
        throw new Error("The browser cannot read this file. Select it again.");
      });
      show({ name: selected.name, rows: readRows(bytes, format) });
    } catch (error) {
      show(undefined, (error as Error).message);
    }
  }

  const isCurrent = result?.askedFor === version;
  async function add(event: MouseEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    if (!isDecision(event) || !result || !isCurrent || isAdding.current) return;
    isAdding.current = true;
    const isAdded = await onAdd(
      result.added.map(({ entry }) => entry),
      result.version,
    );
    isAdding.current = false;
    // The button goes away. Without this, the next Tab key starts at the top of the page.
    const { activeElement } = document;
    if (isAdded && (activeElement === button || activeElement === document.body)) {
      heading.current?.focus({ preventScroll: true });
    }
  }

  function tryAgain() {
    setError(undefined);
    setTries(tries + 1);
    // The button goes away.
    heading.current?.focus({ preventScroll: true });
  }

  const { added = [], known = 0, faults = [] } = result ?? {};
  const rows = `${added.length} row${added.length === 1 ? "" : "s"}`;
  return (
    <details>
      <summary>Add many {list} from a file</summary>
      <p>
        Make a table in Excel, Numbers or Google Sheets, and save it as a CSV file in UTF-8. The
        first row must have the names of this example:
      </p>
      <div className="wide">
        <table className="example">
          <thead>
            <tr>
              {columns.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {examples.map((cells) => (
              <tr key={cells[0]}>
                {cells.map((cell, place) => (
                  <td key={columns[place]}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="detail">
        Write a comma between two texts in one cell.
        {list === "synonyms" && " When the second cell is empty, the texts mean the same."} A file
        only adds entries. It does not change or remove the entries of your store.
      </p>
      <div className="bar">
        <label>
          CSV file <input type="file" accept=".csv,text/csv" onChange={select} />
        </label>
        {IS_ALONE && (
          <a className="button" download={`${list}.csv`} href={address}>
            Download your {list}
          </a>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {file && (
        <h3 ref={heading} tabIndex={-1}>
          {file.name}
        </h3>
      )}
      {file && error && (
        <p>
          <button type="button" onClick={tryAgain}>
            Examine the file again
          </button>
        </p>
      )}
      <p role="status" className={faults.length > 0 ? "note" : ""}>
        {result
          ? `New: ${added.length}. Exist already: ${known}. With an error: ${faults.length}.`
          : file && !error && "Examining the file…"}
      </p>
      {faults.length > 0 && (
        <>
          <ul aria-label="Rows with an error" className="long">
            {faults.map(({ row, error }) => (
              <li key={row}>
                Row {row}: {error}.
              </li>
            ))}
          </ul>
          <p className="detail">
            Primrow does not add these rows. You can correct them in the file and select it again.
          </p>
        </>
      )}
      {added.length > 0 && (
        <>
          <details>
            <summary>Show the new {list}</summary>
            <ul className="long">
              {added.map(({ row, entry }) => (
                <li key={row}>
                  Row {row}: {describe(entry)}
                </li>
              ))}
            </ul>
          </details>
          <p>
            <button
              type="button"
              aria-disabled={!isCurrent}
              onKeyDown={ignoreHeldKey}
              onClick={add}
            >
              {faults.length > 0
                ? `Add only the ${rows.replace(" ", " good ")} to the draft`
                : `Add ${rows} to the draft`}
            </button>
          </p>
        </>
      )}
    </details>
  );
}
