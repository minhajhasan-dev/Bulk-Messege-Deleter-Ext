import { describe, it, expect } from 'vitest';
import { csvCell, deletedRowsToCsv, toCsv } from './csv';

describe('csv', () => {
  it('leaves plain cells alone and quotes cells that need it', () => {
    expect(csvCell('hello')).toBe('hello');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(' padded')).toBe('" padded"');
  });

  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@cmd')).toBe("'@cmd");
  });

  it('joins rows with CRLF under a header', () => {
    expect(toCsv(['a', 'b'], [['1', '2,3']])).toBe('a,b\r\n1,"2,3"');
  });

  it('formats the deletion log', () => {
    const csv = deletedRowsToCsv([
      {
        runId: 'r1',
        deletedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
        threadId: 't1',
        conversation: 'Alice, Bob',
        key: 'k',
        messageTimestamp: Date.UTC(2025, 11, 31),
        hasAttachment: true,
        text: 'hi',
      },
    ]);
    const [header, row] = csv.split('\r\n');
    expect(header).toBe(
      'run_id,deleted_at,thread_id,conversation,message_key,message_time,has_attachment,text,note',
    );
    expect(row).toBe(
      'r1,2026-01-02T03:04:05.000Z,t1,"Alice, Bob",k,2025-12-31T00:00:00.000Z,yes,hi,',
    );
  });
});
