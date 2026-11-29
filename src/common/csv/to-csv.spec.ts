import { toCsv } from './to-csv';

describe('toCsv', () => {
  const body = (csv: string) => csv.replace(/^\uFEFF/, '');

  it('a header line, then one line per row, CRLF, with a BOM first', () => {
    const csv = toCsv(['day', 'bookings'], [{ day: '2030-01-07', bookings: 2 }]);

    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(body(csv)).toBe('day,bookings\r\n2030-01-07,2\r\n');
  });

  it('only the given columns, in the given order; a missing or null value is an empty cell', () => {
    expect(body(toCsv(['b', 'a'], [{ a: 1, b: null, c: 3 }]))).toBe('b,a\r\n,1\r\n');
  });

  it('commas, quotes and line breaks are quoted, quotes doubled', () => {
    const csv = toCsv(
      ['name'],
      [{ name: 'Billiards, Kyiv' }, { name: 'The "Cue"' }, { name: 'a\nb' }],
    );

    expect(body(csv)).toBe('name\r\n"Billiards, Kyiv"\r\n"The ""Cue"""\r\n"a\nb"\r\n');
  });

  it('CSV injection: text starting with = + - @ becomes plain text; numbers are untouched', () => {
    const csv = toCsv(['v'], [{ v: '=HYPERLINK("x")' }, { v: '+1' }, { v: '@SUM(A1)' }, { v: -5 }]);

    expect(body(csv)).toBe(`v\r\n"'=HYPERLINK(""x"")"\r\n'+1\r\n'@SUM(A1)\r\n-5\r\n`);
  });

  it('no rows: just the header', () => {
    expect(body(toCsv(['day'], []))).toBe('day\r\n');
  });
});
