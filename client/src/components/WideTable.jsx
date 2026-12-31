import { useLayoutEffect, useRef } from "react";

// A table that needs more width than a phone has. On a wide screen it is the
// ordinary table; on a phone every row becomes a small card with the column's
// name beside each value, so nothing has to be scrolled sideways (StyleTag's
// .sf-wide). The names are read from the table's own heading row.
export function WideTable({ className = "", children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    for (const table of ref.current.querySelectorAll("table")) {
      const names = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
      for (const row of table.querySelectorAll("tbody tr")) {
        let at = 0;
        for (const cell of row.cells) {
          if (cell.colSpan === 1 && names[at]) cell.dataset.label = names[at];
          at += cell.colSpan;
        }
      }
    }
  });
  return <div ref={ref} className={`sf-wide overflow-x-auto ${className}`}>{children}</div>;
}
