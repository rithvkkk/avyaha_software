import React, { useEffect, useRef } from 'react';

/**
 * A normal table on wide screens. On phones the CSS turns every row into a card, and each cell is
 * labelled with its column heading, which is copied here from the table header.
 */
export const ResponsiveTable: React.FC<{ className?: string; children: React.ReactNode }> = ({ className = '', children }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const table = ref.current?.querySelector('table');
    if (!table) return;
    const labels = Array.from(table.querySelectorAll('thead th'), (th) => th.textContent?.trim() ?? '');
    table.querySelectorAll('tbody tr').forEach((tr) => {
      Array.from(tr.children).forEach((td, i) => {
        if ((td as HTMLTableCellElement).colSpan === 1) td.setAttribute('data-label', labels[i] ?? '');
      });
    });
  });

  return (
    <div ref={ref} className={`table-cards overflow-x-auto ${className}`}>
      {children}
    </div>
  );
};
