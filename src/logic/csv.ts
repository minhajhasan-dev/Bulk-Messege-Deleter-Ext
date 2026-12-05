/* CSV for the deletion log and the preview export. Pure. */

export type DeletedRow = {
  runId: string;
  deletedAt: number;
  threadId: string;
  conversation: string;
  key: string;
  /** Timestamp of the message's group (the divider above it). */
  messageTimestamp: number;
  hasAttachment: boolean;
  text: string;
  note?: string;
};

/**
 * Quote a cell when needed, and neutralise spreadsheet formulas: a cell starting with
 * = + - @ (or tab / CR) is prefixed with ' so Excel / Sheets show it as text.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

const iso = (ts: number) => new Date(ts).toISOString();

export function deletedRowsToCsv(rows: DeletedRow[]): string {
  return toCsv(
    [
      'run_id',
      'deleted_at',
      'thread_id',
      'conversation',
      'message_key',
      'message_time',
      'has_attachment',
      'text',
      'note',
    ],
    rows.map((r) => [
      r.runId,
      iso(r.deletedAt),
      r.threadId,
      r.conversation,
      r.key,
      iso(r.messageTimestamp),
      r.hasAttachment ? 'yes' : 'no',
      r.text,
      r.note ?? '',
    ]),
  );
}

const BOM = String.fromCharCode(0xfeff);

/** Trigger a browser download of `text` as `filename`. */
export function downloadText(filename: string, text: string, mime = 'text/csv'): void {
  // Byte-order mark so Excel opens UTF-8 (emoji, non-Latin text) correctly.
  const blob = new Blob([BOM + text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
