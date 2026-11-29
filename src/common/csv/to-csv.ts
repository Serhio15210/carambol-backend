// Turns rows into CSV text (RFC 4180) that Excel opens correctly:
// - a BOM first, so Excel on Windows reads UTF-8 (Cyrillic names) instead of the old code page;
// - CRLF between lines, as the RFC says;
// - a value with a comma, a quote or a line break goes in double quotes, quotes inside are doubled;
// - CSV injection: a TEXT cell starting with = + - @ (or a tab / CR) would run as a formula in the
//   admin's Excel, so it gets a leading ' and is shown as text. Numbers are left alone (-5 stays -5).
export function toCsv(columns: string[], rows: Record<string, string | number | null>[]): string {
  const lines = [columns, ...rows.map((row) => columns.map((column) => row[column]))];
  return '\uFEFF' + lines.map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';
}

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
