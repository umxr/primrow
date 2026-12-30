/** A rule operates from its start, and until its end. Without one of them, it has no limit there. */
export interface Times {
  startsAt?: string;
  endsAt?: string;
}

/** When a rule operates, and for whom. */
export interface Limits extends Times {
  /** The IDs of the markets whose shoppers get the rule. Absent for all markets. */
  markets?: string[];
}

export const timeOf = (text: string) =>
  new Date(text).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

const hasSeconds = (text: string) => new Date(text).getSeconds() > 0;
/** The page writes full minutes, but a program can write seconds. */
const exactTimeOf = (text: string) =>
  hasSeconds(text)
    ? new Date(text).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" })
    : timeOf(text);

const read = (text: string | undefined, other: number) => (text ? Date.parse(text) : other);
const startOf = ({ startsAt }: Times) => read(startsAt, -Infinity);
const endOf = ({ endsAt }: Times) => read(endsAt, Infinity);

/** Only the times of a rule, and not its products. */
export const timesOf = ({ startsAt, endsAt }: Times): Times => ({
  ...(startsAt && { startsAt }),
  ...(endsAt && { endsAt }),
});
export const isPlan = ({ startsAt, endsAt }: Times) => Boolean(startsAt || endsAt);
export const isInOrder = (times: Times) => startOf(times) < endOf(times);
/** A program can write one time in different forms. */
export const isSameTime = (one: Times, other: Times) =>
  startOf(one) === startOf(other) && endOf(one) === endOf(other);
export const isNow = (times: Times, now = Date.now()) =>
  startOf(times) <= now && now < endOf(times);
export const isOver = (times: Times, now = Date.now()) => endOf(times) <= now;

/** For example "1 May 2030, 09:00 to 3 May 2030, 18:00", in the time zone of the person. */
export function describeTimes({ startsAt, endsAt }: Times) {
  if (startsAt && endsAt) return `${exactTimeOf(startsAt)} to ${exactTimeOf(endsAt)}`;
  if (startsAt) return `from ${exactTimeOf(startsAt)}`;
  return endsAt ? `until ${exactTimeOf(endsAt)}` : "";
}

/** A time when the plan operates: now, if possible. */
export function momentOf(plan: Times) {
  if (isNow(plan)) return undefined;
  return plan.startsAt ?? new Date(endOf(plan) - 1).toISOString();
}

/** The text of a field for a time. It has no time zone, and the browser uses that of the person. */
export function toField(text = "") {
  if (!text) return "";
  const time = new Date(text);
  const local = time.getTime() - time.getTimezoneOffset() * 60_000;
  return new Date(local).toISOString().slice(0, 16);
}
/** A field has no seconds and no time zone, so a time that the person did not change stays. */
export function fromField(text: string, before: string | undefined) {
  if (!text) return undefined;
  return before && text === toField(before) ? before : new Date(text).toISOString();
}
