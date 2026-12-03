// CSV building with the two safety rules that matter for spreadsheets.

// Characters that make Excel / Sheets treat a cell as a formula (CSV injection).
const FORMULA_START = /^[=+\-@\t\r]/

// One cell: neutralise formulas, then quote if it contains a comma, quote or line break.
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value)
  if (FORMULA_START.test(text)) text = `'${text}` // a leading apostrophe makes spreadsheets show it as plain text
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

// columns: [{ header, value: (row) => ... }]. Lines end with CRLF (RFC 4180).
export function toCsv(rows, columns) {
  const lines = [columns.map((c) => csvCell(c.header)).join(',')]
  for (const row of rows) lines.push(columns.map((c) => csvCell(c.value(row))).join(','))
  return lines.join('\r\n') + '\r\n'
}
