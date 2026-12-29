import { type FormEvent, type ReactNode, useRef } from "react";

interface EntryFormProps {
  name: string;
  /** The text of the button. */
  action?: string;
  /** For a person who hears the page, when more than one button has this text. */
  actionLabel?: string;
  /** Tells if the server has the entry now. */
  onAdd: (read: (field: string) => string) => Promise<boolean>;
  children: ReactNode;
}

/** Keeps the texts of the person until the server has them. */
export function EntryForm({ name, action = "Add", actionLabel, onAdd, children }: EntryFormProps) {
  const sending = useRef(new Set<string>());
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const textOf = () => JSON.stringify([...new FormData(form)]);
    const sent = textOf();
    const data = new FormData(form);
    // The person can select the button again before the server answers.
    if (sending.current.has(sent)) return;
    sending.current.add(sent);
    const isAdded = await onAdd((field) => String(data.get(field)));
    sending.current.delete(sent);
    // The person can already write the next entry.
    if (!isAdded || textOf() !== sent) return;
    form.reset();
    if (form.contains(document.activeElement)) form.querySelector("input")?.focus();
  }
  return (
    <form aria-label={name} onSubmit={add}>
      {children}
      <button type="submit" aria-label={actionLabel}>
        {action}
      </button>
    </form>
  );
}
