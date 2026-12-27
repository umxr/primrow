/** A rule operates from its start, and until its end. Without one of them, it has no limit there. */
export interface Times {
  startsAt?: string;
  endsAt?: string;
}

export const timeOf = (text: string) =>
  new Date(text).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

export const isPlan = ({ startsAt, endsAt }: Times) => Boolean(startsAt || endsAt);

/** For example "1 May 2030, 09:00 to 3 May 2030, 18:00", in the time zone of the person. */
export function describeTimes({ startsAt, endsAt }: Times) {
  if (startsAt && endsAt) return `${timeOf(startsAt)} to ${timeOf(endsAt)}`;
  if (startsAt) return `from ${timeOf(startsAt)}`;
  return endsAt ? `until ${timeOf(endsAt)}` : "";
}
