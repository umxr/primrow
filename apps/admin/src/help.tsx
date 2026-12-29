const DOCUMENTATION = "https://primrow.com/docs/";

interface HelpLinkProps {
  about: string;
  part: string;
  /** What the person sees, when the place already tells what it is about. */
  children?: string;
}

/** Opens a new tab, because this page can have work that the person did not save. */
export function HelpLink({ about, part, children }: HelpLinkProps) {
  const name = `Help: ${about}`;
  return (
    <a href={DOCUMENTATION + part} target="_blank" rel="noreferrer" aria-label={name}>
      {children ?? name}
    </a>
  );
}
