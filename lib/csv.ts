/* "Download for Excel" on the task list, the expenses and the finance page. */

/* Excel reads a leading =, +, - or @ as a formula. Numbers go in as they are, so they add up. */
const cell = (value: string | number) => {
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const downloadCsv = (name: string, rows: (string | number)[][]) => {
  const body = rows.map((row) => row.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`\ufeff${body}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
