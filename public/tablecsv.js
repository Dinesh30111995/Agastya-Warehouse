/**
 * Turns a rendered HTML table into a CSV download. No server round trip: what
 * you see on screen is what lands in the file.
 *
 * Usage:
 *   downloadTableAsCsv(document.getElementById('myTable'), 'rows.csv');
 *
 * A cell can carry `data-csv="1234"` to export a raw value instead of its
 * displayed text, which keeps thousands separators out of numeric columns.
 */

/**
 * Escapes one field for CSV.
 *
 * Two separate concerns:
 *  - Structure: a field containing a comma, quote or newline must be quoted,
 *    and inner quotes doubled.
 *  - Safety: a spreadsheet treats a leading =, +, @ or - as the start of a
 *    formula, so text beginning with one is prefixed with an apostrophe. This
 *    is the standard mitigation for CSV formula injection, where a value such
 *    as =HYPERLINK(...) would execute when the file is opened. Plain negative
 *    numbers are left alone so they stay numeric.
 */
function csvField(value) {
  let text = value === null || value === undefined ? '' : String(value);

  const risky = /^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-?\d+(\.\d+)?$/.test(text));
  if (risky) text = `'${text}`;

  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/**
 * Text of one cell, with interface-only decoration removed.
 *
 * Sortable headers carry a sort arrow (`<span class="arrow">⇕</span>`), which
 * is meaningful on screen and noise in a file — without this the column reads
 * "Organisation ⇕". The cell is cloned first, so the page is never touched.
 */
function cellText(cell) {
  const copy = cell.cloneNode(true);
  for (const junk of copy.querySelectorAll('.arrow, [data-csv-ignore], svg')) {
    junk.remove();
  }
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

/** Reads a row of cells, preferring data-csv over displayed text. */
function readRow(row) {
  return Array.from(row.querySelectorAll('th, td')).map((cell) => {
    if (cell.dataset && cell.dataset.csv !== undefined) return cell.dataset.csv;
    // Text only, so markup and nested icons never reach the file.
    return cellText(cell);
  });
}

/**
 * Builds CSV text from a table element.
 * Skips rows marked `data-csv-skip` (loading placeholders, empty-state rows).
 */
/** Always quoted, whatever the content. */
function csvQuoted(value) {
  return `"${String(value === null || value === undefined ? '' : value).replace(/"/g, '""')}"`;
}

function tableToCsv(table) {
  const lines = [];

  /**
   * Header cells are always quoted.
   *
   * Valid CSV everywhere, and it fixes a real bug: a file whose first bytes
   * are `ID` is sniffed as a SYLK document by Excel and WPS, which then refuse
   * to open it. A UTF-8 BOM does not help because the sniffer skips it.
   * Starting the file with a quote character removes the ambiguity, and the
   * column can still be called "ID".
   */
  for (const row of table.querySelectorAll('thead tr')) {
    lines.push(readRow(row).map(csvQuoted).join(','));
  }

  for (const row of table.querySelectorAll('tbody tr')) {
    if (row.dataset && row.dataset.csvSkip !== undefined) continue;
    const cells = readRow(row);
    // A single wide cell is a message row ("No rows match"), not data.
    if (cells.length <= 1) continue;
    lines.push(cells.map(csvField).join(','));
  }

  // CRLF is what spreadsheet software expects in a CSV.
  return lines.join('\r\n');
}

/**
 * Triggers a download of the table as CSV.
 * @returns {number} data rows written, excluding the header
 */
function downloadTableAsCsv(table, filename = 'export.csv') {
  if (!table) return 0;
  const csv = tableToCsv(table);

  // A UTF-8 byte order mark, so Excel reads accented names correctly instead
  // of showing mojibake.
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Release the object URL once the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return Math.max(0, csv.split('\r\n').length - table.querySelectorAll('thead tr').length);
}

/** `prefix-YYYY-MM-DD.csv` using local date parts, not UTC. */
function csvFilename(prefix) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.csv`;
}
