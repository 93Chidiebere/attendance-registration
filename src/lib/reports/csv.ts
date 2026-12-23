const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

/**
 * RFC-4180 CSV cell escaping with spreadsheet formula-injection neutralization.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let str = String(value);

  // Neutralize Excel/Sheets formula injection while preserving pure numeric values like -5 or 75.5
  const isPureNumber = /^-?\d+(\.\d+)?$/.test(str);
  if (!isPureNumber && str.length > 0 && FORMULA_PREFIXES.includes(str[0]!)) {
    str = `'${str}`;
  }

  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvDocument(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  return `${lines.join("\r\n")}\r\n`;
}
