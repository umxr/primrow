import { type ReactNode, useEffect, useRef } from "react";

/** Stays at the top of the page, with the button that gives the changes to the shoppers. */
export function StickyBar({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The bar covers the top of the page, so the browser must put a control with the focus below it.
    // Its height changes with the text and with the width of the window.
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      root.scrollPaddingTop = `${(bar.current?.offsetHeight ?? 0) + 8}px`;
    });
    if (bar.current) observer.observe(bar.current);
    return () => {
      observer.disconnect();
      root.scrollPaddingTop = "";
    };
  }, []);
  return (
    <div className="bar draft" ref={bar}>
      {children}
    </div>
  );
}
