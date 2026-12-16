/**
 * Data-model 4.66.0 (plan 128 D84, C-5): a dated grid read in one pass. Undated values, the rows' states, the pre-filled
 * day of a row, a day refused before sending, a day handed back by the contact, and the writer's checks. Needs the
 * published pack (HDS_TEST_MODEL_BASE to override) for the schema checks.
 */
import { assert } from './test-utils/deps-node.js';
import { cmcConversation as cv, cmcHandOver as ho } from '../ts/index.ts';
import { getModel } from '../ts/HDSModel/HDSModelInitAndSingleton.ts';

const MODEL_BASE = globalThis.process?.env?.HDS_TEST_MODEL_BASE ?? 'https://model.datasafe.dev';
const DOC = 'ckdoc0000001';
const DAY = 86400;
const noon = (day) => Date.parse(day + 'T12:00:00Z') / 1000;
const X = { engine: 'hds-reader', engineVersion: '0.51.0', kbVersion: '0.4.0', backend: 'bedrock:sonnet' };
const box = (column, row = 1, page = 1) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: 'att1', page, bbox: [column * 2.5, 10 + row * 12, 2.5, 12] } });
const proposal = (time) => ({ itemKey: 'fertility-cycles-peak-day', type: 'activity/plain', content: null, ...(time == null ? {} : { time, clientData: { hdsTimePrecision: 'day' } }) });
const value = (column, row = 1, time = null, page = 1) => ({ kind: 'proposed-value', about: DOC, candidateId: `c-${page}-${row}-${column}${time == null ? '' : '-' + time}`, printed: { label: String(column), value: 'P' }, ...box(column, row, page), proposal: proposal(time), status: 'check', extraction: X });
const notRead = (column, row = 1, page = 1) => ({ kind: 'proposed-value', about: DOC, candidateId: `n-${page}-${row}-${column}`, printed: { label: String(column) }, ...box(column, row, page), status: 'unmapped', reason: 'not-read', extraction: X });
const rowDate = (row = 1, column = 1, page = 1) => ({ kind: 'question', about: DOC, code: 'which-row-date', context: box(column, row, page) });
const item = (id, kind, content, created = 10, modified = created) => ({ id, kind, about: DOC, direction: kind === 'answer' ? 'sent' : 'received', content, created, modified, time: created });
const confirm = (id, q, day, created = 20) => item(id, 'answer', { kind: 'answer', inReplyTo: q, about: DOC, action: 'confirm', time: noon(day), timePrecision: 'day' }, created);
const skip = (id, q, created = 20) => item(id, 'answer', { kind: 'answer', inReplyTo: q, about: DOC, action: 'skip' }, created);
/** A row of `n` boxes from column 1, undated; the last one `not-read` when `lastNotRead`. */
const undatedRow = (row, n, lastNotRead = false, page = 1) => Array.from({ length: n }, (_, i) => item(`v-${page}-${row}-${i + 1}`, 'proposed-value', lastNotRead && i === n - 1 ? notRead(i + 1, row, page) : value(i + 1, row, null, page)));
const datedRow = (row, n, day, page = 1) => Array.from({ length: n }, (_, i) => item(`d-${page}-${row}-${i + 1}`, 'proposed-value', value(i + 1, row, noon(day) + i * DAY, page), 30));
const TODAY = '2026-12-01';

describe('[CNV-W] a dated grid read in one pass (4.66.0)', () => {
  it('[CNVW1] undated values: what they are; gridRows states asked, checking, dated, set-aside, day not kept, unasked', () => {
    assert.strictEqual(cv.isUndatedGridValue(value(3)), true);
    assert.strictEqual(cv.isUndatedGridValue(value(3, 1, noon('2026-09-03'))), false);
    assert.strictEqual(cv.isUndatedGridValue(notRead(3)), false);
    assert.strictEqual(cv.isUndatedGridValue({ ...value(3), grid: undefined }), false);
    const items = [
      item('q1', 'question', rowDate(1)), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01'), // answered, still undated: checking
      item('q2', 'question', rowDate(2)), ...datedRow(2, 30, '2026-09-29'), confirm('a2', 'q2', '2026-09-29'), // dated
      item('q3', 'question', rowDate(3)), ...undatedRow(3, 25), // asked
      item('q4', 'question', rowDate(4)), ...undatedRow(4, 25), skip('s4', 'q4'), // set aside
      item('q5', 'question', rowDate(5), 10, 40), ...undatedRow(5, 25), confirm('a5', 'q5', '2026-11-29', 30), // handed back
      item('n6', 'proposed-value', notRead(4, 6)) // a row with nothing to date
    ];
    const rows = cv.gridRows(cv.conversationOf(items, DOC));
    assert.deepStrictEqual(rows.map(r => [r.row, r.state]), [[1, 'checking'], [2, 'dated'], [3, 'asked'], [4, 'set-aside'], [5, 'day-not-kept'], [6, 'unasked']]);
    assert.deepStrictEqual(rows.map(r => r.day), ['2026-09-01', '2026-09-29', null, null, null, null]);
    assert.strictEqual(rows[4].notKeptDay, '2026-11-29');
    assert.deepStrictEqual([rows[0].askedColumn, rows[0].lastColumn, rows[0].lastRead], [1, 28, true]);
  });

  it('[CNVW2] a contact before 4.66.0: an answered row whose boxes became not-read after her answer reads as day not kept', () => {
    const old = [item('q2', 'question', rowDate(2)), item('n1', 'proposed-value', notRead(3, 2), 10), confirm('a2', 'q2', '2026-11-29', 20),
      ...Array.from({ length: 5 }, (_, i) => item('m' + i, 'proposed-value', notRead(10 + i, 2), 25))];
    const [r] = cv.gridRows(cv.conversationOf(old, DOC));
    assert.deepStrictEqual([r.state, r.notKeptDay, r.day], ['day-not-kept', '2026-11-29', null]);
    // the same before the contact worked on her answer: checking
    const before = cv.gridRows(cv.conversationOf(old.slice(0, 3), DOC));
    assert.strictEqual(before[0].state, 'checking');
    // a kept row whose one box's own day is in doubt, after done (its dated values gone): not a day not kept
    const kept = cv.gridRows(cv.conversationOf([...old.slice(0, 3), item('m9', 'proposed-value', notRead(12, 2), 25)], DOC));
    assert.deepStrictEqual([kept[0].state, kept[0].day], ['checking', '2026-11-29']);
  });

  it('[CNVW3] the pre-filled day: the day after the row above, at the asked box; firstDay for the first row; never when it cannot be deduced', () => {
    const q = (row, column = 1) => item('q' + row, 'question', rowDate(row, column));
    // row 1: 28 boxes from 2026-09-01 (asked at box 1); row 2 asked at box 3
    const base = [q(1), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01'), q(2, 3), ...undatedRow(2, 30), q(3), ...undatedRow(3, 20)];
    let s = cv.suggestedRowDays(cv.conversationOf(base, DOC), { today: TODAY });
    // row 1 ends 2026-09-28; row 2 starts 2026-09-29, its box 3 is 2026-10-01; row 3 waits for row 2
    assert.deepStrictEqual(s, { q2: '2026-10-01' });
    s = cv.suggestedRowDays(cv.conversationOf([...base, confirm('a2', 'q2', '2026-10-01')], DOC), { today: TODAY });
    // row 2 (box 3 = 2026-10-01) ends at box 30 = 2026-10-28; row 3 starts 2026-10-29
    assert.deepStrictEqual(s, { q3: '2026-10-29' });
    // firstDay pre-fills the first row (column 1's day, moved to the asked box)
    const first = [item('q1', 'question', rowDate(1, 2)), ...undatedRow(1, 28)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(first, DOC), { today: TODAY, firstDay: '2026-10-05' }), { q1: '2026-10-06' });
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(first, DOC), { today: TODAY }), {});
    // the row above ends on a box not read: no pre-fill
    const unread = [q(1), ...undatedRow(1, 28, true), confirm('a1', 'q1', '2026-09-01'), q(2), ...undatedRow(2, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(unread, DOC), { today: TODAY }), {});
    // the row above skipped or handed back: no pre-fill
    const skipped = [q(1), ...undatedRow(1, 28), skip('s1', 'q1'), q(2), ...undatedRow(2, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(skipped, DOC), { today: TODAY }), {});
    const back = [item('q1', 'question', rowDate(1), 10, 40), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01', 30), q(2), ...undatedRow(2, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(back, DOC), { today: TODAY }), {});
    // a gap row (row 2 without a question) between rows 1 and 3: row 3 is not pre-filled
    const gap = [q(1), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01'), q(3), ...undatedRow(3, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(gap, DOC), { today: TODAY }), {});
    // the row would run past today: no pre-fill
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(base, DOC), { today: '2026-10-15' }), {});
    // never across pages
    const pages = [q(6), ...undatedRow(6, 28), confirm('a6', 'q6', '2026-09-01'), item('p2', 'question', rowDate(1, 1, 2)), ...undatedRow(1, 20, false, 2)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(pages, DOC), { today: TODAY }), {});
    // the row above dated by the contact: the same day
    const dated = [q(1), ...datedRow(1, 28, '2026-09-01'), confirm('a1', 'q1', '2026-09-01'), q(2), ...undatedRow(2, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(dated, DOC), { today: TODAY }), { q2: '2026-09-29' });
  });

  it('[CNVW7] answered (2.102.0): an answered row is re-suggested when the row above changed, unless a value of it is confirmed', () => {
    const q = (row) => item('q' + row, 'question', rowDate(row));
    // row 1 moved from 2026-09-01 to 2026-09-03 (her later answer); row 2 answered 2026-09-29 (deduced from the old day)
    const moved = [q(1), ...datedRow(1, 28, '2026-09-03'), confirm('a1', 'q1', '2026-09-01', 20), confirm('a1b', 'q1', '2026-09-03', 22),
      q(2), ...undatedRow(2, 20), confirm('a2', 'q2', '2026-09-29', 21)];
    const conv = cv.conversationOf(moved, DOC);
    assert.deepStrictEqual(cv.suggestedRowDays(conv, { today: TODAY }), {}, 'without the option: only rows still asked');
    assert.deepStrictEqual(cv.suggestedRowDays(conv, { today: TODAY, answered: true }), { q2: '2026-10-01' });
    // the same day as hers: nothing to offer
    const same = [q(1), ...datedRow(1, 28, '2026-09-01'), confirm('a1', 'q1', '2026-09-01'), q(2), ...undatedRow(2, 20), confirm('a2', 'q2', '2026-09-29', 21)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(same, DOC), { today: TODAY, answered: true }), {});
    // a value of row 2 confirmed (written): its day is kept
    const written = [...moved, item('w2', 'answer', { kind: 'answer', inReplyTo: 'v-1-2-1', about: DOC, action: 'confirm', candidateIds: ['c-1-2-1'], written: [{ candidateId: 'c-1-2-1', eventId: 'e1' }] }, 30)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(written, DOC), { today: TODAY, answered: true }), {});
  });

  it('[CNVW8] 4.69.0 (2.106.0): the printed day and month pre-fill the day, the year from the row above or firstDay (2.107.1); nothing when that day does not exist', () => {
    const q = (row) => item('q' + row, 'question', rowDate(row));
    const qp = (row, dayOfMonth, month, created = 10, modified = created, page = 1) => item('q' + row, 'question', { ...rowDate(row, 1, page), context: { ...box(1, row, page), printedDate: { dayOfMonth, month } } }, created, modified);
    const s = (items, opts = {}) => cv.suggestedRowDays(cv.conversationOf(items, DOC), { today: TODAY, ...opts });
    // no row above: the first such date on or after firstDay (2.107.1; nothing without firstDay); it wins over firstDay
    assert.deepStrictEqual(s([qp(1, 27, 10), ...undatedRow(1, 28)]), {}, '2.107.1: never from today');
    assert.deepStrictEqual(s([qp(1, 27, 10), ...undatedRow(1, 28)], { firstDay: '2026-09-01' }), { q1: '2026-10-27' });
    assert.deepStrictEqual(s([qp(1, 1, 12)], { firstDay: '2026-11-15' }), { q1: '2026-12-01' }, 'today itself (its asked box only)');
    assert.deepStrictEqual(s([qp(1, 1, 12), ...undatedRow(1, 28)], { firstDay: '2026-11-15' }), {}, '2.107.0: its boxes after today');
    assert.deepStrictEqual(s([qp(1, 15, 12), ...undatedRow(1, 28)], { firstDay: '2025-11-01' }), { q1: '2025-12-15' }, 'the year of firstDay, not this year');
    // the row above's confirm counts: the first such date on or after her day for its asked box, December to January
    const above = (day, extra = []) => [q(1), ...undatedRow(1, 28), confirm('a1', 'q1', day), ...extra];
    const above7 = (day) => [q(1), ...undatedRow(1, 7), confirm('a1', 'q1', day)];
    assert.deepStrictEqual(s([...above7('2025-12-20'), qp(2, 3, 1), ...undatedRow(2, 25)]), { q2: '2026-01-03' }, 'wins over the day after the row above (2025-12-27)');
    assert.deepStrictEqual(s([...above('2025-12-20'), qp(2, 3, 1), ...undatedRow(2, 25)]), {}, '2.107.0: overlaps the row above (to 2026-01-16)');
    assert.deepStrictEqual(s([...above('2025-12-20'), qp(2, 20, 12), ...undatedRow(2, 25)]), {}, 'on or after: the same day, which overlaps the row above');
    assert.deepStrictEqual(s([...above7('2024-12-25'), qp(2, 3, 1), ...undatedRow(2, 25)]), { q2: '2025-01-03' });
    // the row above's confirm does not count (skipped, handed back, another page, no row above): from firstDay (2.107.1)
    const fd = { firstDay: '2025-12-01' };
    assert.deepStrictEqual(s([q(1), ...undatedRow(1, 28), skip('s1', 'q1'), qp(2, 3, 1), ...undatedRow(2, 25)], fd), { q2: '2026-01-03' });
    assert.deepStrictEqual(s([item('q1', 'question', rowDate(1), 10, 40), ...undatedRow(1, 28), confirm('a1', 'q1', '2024-12-25', 30), qp(2, 3, 1), ...undatedRow(2, 25)], fd), { q1: '2025-12-01', q2: '2026-01-03' }, 'row 1 handed back: firstDay for it');
    // 2.108.0 (4.73.0): another page and a gap row take the year from the nearest row before them that has a day
    assert.deepStrictEqual(s([q(6), ...undatedRow(6, 28), confirm('a6', 'q6', '2024-12-25'), qp(1, 3, 1, 10, 10, 2), ...undatedRow(1, 25, false, 2)], fd), {}, '2025-01-03 does not start after page 1 row 6 (to 2025-01-21)');
    assert.deepStrictEqual(s([q(6), ...undatedRow(6, 7), confirm('a6', 'q6', '2024-12-25'), qp(1, 3, 1, 10, 10, 2), ...undatedRow(1, 25, false, 2)], fd), { q1: '2025-01-03' }, 'from page 1 row 6, never firstDay\'s 2026');
    assert.deepStrictEqual(s([...above('2024-12-25'), qp(3, 3, 1), ...undatedRow(3, 25)], fd), {}, 'a gap row: from row 1, 2025-01-03 overlaps it');
    assert.deepStrictEqual(s([...above('2024-12-25'), qp(3, 3, 1), ...undatedRow(3, 25)], { firstDay: '2024-12-25' }), {}, 'a gap row: 2025-01-03 overlaps row 1');
    // a day that does not exist in the year found: nothing, not the day after the row above either
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 28)], { firstDay: '2026-01-01' }), {}, '2026 is not a leap year');
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 28)], { today: '2025-01-15', firstDay: '2024-01-10' }), { q1: '2024-02-29' });
    assert.deepStrictEqual(s([qp(1, 31, 4), ...undatedRow(1, 28)], { firstDay: '2026-01-01' }), {});
    assert.deepStrictEqual(s([...above('2026-01-10'), qp(2, 31, 2), ...undatedRow(2, 25)]), {});
    assert.deepStrictEqual(s([...above('2027-12-30'), qp(2, 29, 2), ...undatedRow(2, 25)], { today: '2028-03-31' }), { q2: '2028-02-29' });
    // a handed-back question: the printed day, never the day that was not kept
    const fd9 = { firstDay: '2026-09-01' };
    assert.deepStrictEqual(s([qp(1, 27, 10, 10, 40), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-25', 30)], fd9), { q1: '2026-10-27' });
    assert.deepStrictEqual(s([qp(1, 27, 10, 10, 40), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-27', 30)], fd9), {});
    // answered, with `answered`: offered when it is another day than hers
    assert.deepStrictEqual(s([qp(1, 27, 10), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-25')], { answered: true, ...fd9 }), { q1: '2026-10-27' });
    assert.deepStrictEqual(s([qp(1, 27, 10), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-27')], { answered: true, ...fd9 }), {});
    // no printedDate: the day after the row above, as before; also for a row with no proposed value (its asked box)
    assert.deepStrictEqual(s([...above('2025-12-20'), q(2), ...undatedRow(2, 25)]), { q2: '2026-01-17' });
    assert.deepStrictEqual(s([...above('2026-11-01'), q(2)]), { q2: '2026-11-29' });
    assert.deepStrictEqual(s([...above('2026-11-10'), q(2)]), {}, 'its asked box after today');
  });

  it('[CNVW10] 4.72.0 (2.107.0): the printed day never pre-fills a day her app would refuse; no other year, no deduction in its place', () => {
    const q = (row, column = 1, created = 10, modified = created) => item('q' + row, 'question', rowDate(row, column), created, modified);
    const qp = (row, dayOfMonth, month, { column = 1, created = 10, modified = created } = {}) =>
      item('q' + row, 'question', { ...rowDate(row, column), context: { ...box(column, row), printedDate: { dayOfMonth, month } } }, created, modified);
    const above = (day, n) => [q(1), ...undatedRow(1, n), confirm('a1', 'q1', day)];
    // (14) the invariant, on every call: each day returned is one rowDayRefusal accepts
    const s = (items, today, opts = {}) => {
      const conv = cv.conversationOf(items, DOC);
      const out = cv.suggestedRowDays(conv, { today, ...opts });
      for (const [id, day] of Object.entries(out)) assert.strictEqual(cv.rowDayRefusal(conv, id, day, today), null, `${id} ${day}`);
      return out;
    };
    // (1) the year from the row above gives a day after today
    assert.deepStrictEqual(s([...above('2026-11-20', 30), qp(2, 15, 11), ...undatedRow(2, 28)], '2026-12-02'), {}, 'never 2027-11-15');
    // (2) later: still after today and far from the row above; without printedDate the deduction stands
    assert.deepStrictEqual(s([...above('2026-11-20', 30), qp(2, 15, 11), ...undatedRow(2, 20)], '2027-03-01'), {}, 'not the deduction in its place');
    assert.deepStrictEqual(s([...above('2026-11-20', 30), q(2), ...undatedRow(2, 20)], '2027-03-01'), { q2: '2026-12-20' });
    // (3) a year after the row above
    assert.deepStrictEqual(s([...above('2025-11-20', 30), qp(2, 15, 11), ...undatedRow(2, 10)], '2026-12-02'), {}, 'never 2026-11-15');
    // (4) December to January, kept
    assert.deepStrictEqual(s([...above('2025-12-05', 30), qp(2, 4, 1), ...undatedRow(2, 28)], '2026-12-02'), { q2: '2026-01-04' });
    // (5) 100 days after the row above's day is kept, 101 is not
    assert.deepStrictEqual(s([...above('2026-01-01', 28), qp(2, 11, 4), ...undatedRow(2, 28)], '2026-12-02'), { q2: '2026-04-11' });
    assert.deepStrictEqual(s([...above('2026-01-01', 28), qp(2, 12, 4), ...undatedRow(2, 28)], '2026-12-02'), {});
    // (6) overlapping the row above (to 2026-10-30), then just after it
    assert.deepStrictEqual(s([...above('2026-10-01', 30), qp(2, 15, 10), ...undatedRow(2, 28)], '2026-12-02'), {});
    assert.deepStrictEqual(s([...above('2026-10-01', 30), qp(2, 30, 10), ...undatedRow(2, 28)], '2026-12-02'), {});
    assert.deepStrictEqual(s([...above('2026-10-01', 30), qp(2, 31, 10), ...undatedRow(2, 28)], '2026-12-02'), { q2: '2026-10-31' });
    // (7) no row above (2.107.1: from firstDay), whose row runs past today: nothing, never last year
    assert.deepStrictEqual(s([qp(1, 25, 11), ...undatedRow(1, 28)], '2026-12-02', { firstDay: '2026-11-01' }), {}, 'never 2025-11-25');
    // (8) no row above, its last box today: filled; one day later: nothing
    const fd = { firstDay: '2026-10-15' };
    assert.deepStrictEqual(s([qp(1, 1, 11), ...undatedRow(1, 28)], '2026-12-02', fd), { q1: '2026-11-01' });
    assert.deepStrictEqual(s([qp(1, 1, 11), ...undatedRow(1, 28)], '2026-11-28', fd), { q1: '2026-11-01' });
    assert.deepStrictEqual(s([qp(1, 1, 11), ...undatedRow(1, 28)], '2026-11-27', fd), {});
    // (9) overlapping the row below, dated from 2026-11-10
    assert.deepStrictEqual(s([qp(1, 1, 11), ...undatedRow(1, 28), q(2), ...undatedRow(2, 10), confirm('a2', 'q2', '2026-11-10')], '2026-12-02', fd), {});
    // (10) asked at column 3, values in 1 to 30: the checks use the row's first and last boxes
    assert.deepStrictEqual(s([qp(1, 5, 10, { column: 3 }), ...undatedRow(1, 30)], '2026-11-01', { firstDay: '2026-10-01' }), { q1: '2026-10-05' }, 'box 30 is today');
    assert.deepStrictEqual(s([qp(1, 5, 10, { column: 3 }), ...undatedRow(1, 30)], '2026-10-31', { firstDay: '2026-10-01' }), {}, 'box 30 after today');
    assert.deepStrictEqual(s([...above('2026-09-04', 30), qp(2, 5, 10, { column: 3 }), ...undatedRow(2, 30)], '2026-12-02'), {}, 'box 1 (2026-10-03) on the row above\'s last');
    assert.deepStrictEqual(s([...above('2026-09-04', 30), qp(2, 6, 10, { column: 3 }), ...undatedRow(2, 30)], '2026-12-02'), { q2: '2026-10-06' });
    // (11) handed back: the not-kept day is never offered; a dropped printed day is never replaced by the deduction
    assert.deepStrictEqual(s([qp(1, 27, 10, { created: 10, modified: 40 }), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-27', 30)], '2026-12-02', { firstDay: '2026-09-01' }), {});
    const back = (question) => [...above('2026-09-01', 28), question, ...undatedRow(2, 20), confirm('a2', 'q2', '2026-09-30', 30)];
    assert.deepStrictEqual(s(back(qp(2, 20, 9, { created: 10, modified: 40 })), '2026-12-02'), {}, 'overlaps the row above, and not 2026-09-29');
    assert.deepStrictEqual(s(back(q(2, 1, 10, 40)), '2026-12-02'), { q2: '2026-09-29' }, 'without printedDate, the deduction');
    // (12) answered: true obeys the same drops
    assert.deepStrictEqual(s([qp(1, 25, 11), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-11-01')], '2026-12-02', { answered: true, firstDay: '2026-11-01' }), {});
    assert.deepStrictEqual(s([qp(1, 27, 10), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-10-25')], '2026-12-02', { answered: true, firstDay: '2026-09-01' }), { q1: '2026-10-27' });
    // (13) a day that does not exist: nothing, not the deduction; a valid printed day beats the deduction (2026-01-17)
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 28)], '2026-12-02', { firstDay: '2026-01-01' }), {});
    assert.deepStrictEqual(s([...above('2026-01-10', 7), qp(2, 31, 2), ...undatedRow(2, 25)], '2026-12-02'), {});
    assert.deepStrictEqual(s([...above('2026-01-10', 7), qp(2, 20, 1), ...undatedRow(2, 25)], '2026-12-02'), { q2: '2026-01-20' });
  });

  it('[CNVW11] 2.107.1 (2.108.0: within 100 days): with no row before it that has a day, the printed day\'s year comes from firstDay, never from today; nothing without firstDay', () => {
    const q = (row, column = 1) => item('q' + row, 'question', rowDate(row, column));
    const qp = (row, dayOfMonth, month) => item('q' + row, 'question', { ...rowDate(row), context: { ...box(1, row), printedDate: { dayOfMonth, month } } });
    const s = (items, today, opts = {}) => {
      const conv = cv.conversationOf(items, DOC);
      const out = cv.suggestedRowDays(conv, { today, ...opts });
      for (const [id, day] of Object.entries(out)) assert.strictEqual(cv.rowDayRefusal(conv, id, day, today), null, `${id} ${day}`);
      return out;
    };
    // the live chart (f07): started 2025-06-24, rows printed 24.06, 20.07, 13.08, 07.09, none kept yet
    const f07 = [qp(1, 24, 6), ...undatedRow(1, 26), qp(2, 20, 7), ...undatedRow(2, 24), qp(3, 13, 8), ...undatedRow(3, 25), qp(4, 7, 9), ...undatedRow(4, 28)];
    const FIRST = { firstDay: '2025-06-24' };
    assert.deepStrictEqual(s(f07, '2026-12-02', FIRST), { q1: '2025-06-24', q2: '2025-07-20', q3: '2025-08-13', q4: '2025-09-07' }, 'never 2026');
    // no firstDay (or not a day): nothing from the printed date, never today's year
    assert.deepStrictEqual(s(f07, '2026-12-02'), {});
    assert.deepStrictEqual(s(f07, '2026-12-02', { firstDay: null }), {});
    assert.deepStrictEqual(s(f07, '2026-12-02', { firstDay: '24.06.2025' }), {});
    // row 1: the printed day wins over firstDay's day, in firstDay's year
    assert.deepStrictEqual(s([qp(1, 24, 6), ...undatedRow(1, 26)], '2026-12-02', { firstDay: '2025-06-20' }), { q1: '2025-06-24' });
    // row 1 kept: row 2 from row 1 (2.107.0), row 3 (row 2 not kept) from firstDay
    const kept = [qp(1, 24, 6), ...undatedRow(1, 26), confirm('a1', 'q1', '2025-06-24'), ...f07.slice(27)];
    assert.deepStrictEqual(s(kept, '2026-12-02', FIRST), { q2: '2025-07-20', q3: '2025-08-13', q4: '2025-09-07' });
    // from firstDay, overlapping the nearest dated row above (row 1 to 2025-07-19): nothing
    assert.deepStrictEqual(s([qp(1, 24, 6), ...undatedRow(1, 26), confirm('a1', 'q1', '2025-06-24'), qp(3, 10, 7), ...undatedRow(3, 20)], '2026-12-02', FIRST), {});
    // printed before firstDay in its calendar year: next year's, more than 100 days after it (2.108.0, 4.73.0): nothing
    assert.deepStrictEqual(s([qp(1, 20, 6), ...undatedRow(1, 10)], '2026-12-02', FIRST), {}, 'never 2026-06-20: a year to guess');
    // within 100 days of firstDay, the same drops
    const MARCH = { firstDay: '2026-03-20' };
    assert.deepStrictEqual(s([qp(1, 20, 6), ...undatedRow(1, 10)], '2026-12-02', MARCH), { q1: '2026-06-20' });
    assert.deepStrictEqual(s([qp(1, 20, 6), ...undatedRow(1, 10)], '2026-06-25', MARCH), {}, 'its boxes after today');
    assert.deepStrictEqual(s([qp(1, 20, 6), ...undatedRow(1, 10), q(2), ...undatedRow(2, 10), confirm('a2', 'q2', '2026-06-25')], '2026-12-02', MARCH), {}, 'overlaps the row below');
    // a day that does not exist in the year found: nothing, never a later leap year
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 10)], '2028-12-02', { firstDay: '2025-03-01' }), {}, 'never 2028-02-29');
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 10)], '2028-12-02', { firstDay: '2027-03-01' }), {}, '2.108.0: 365 days after firstDay');
    assert.deepStrictEqual(s([qp(1, 29, 2), ...undatedRow(1, 10)], '2028-12-02', { firstDay: '2028-02-01' }), { q1: '2028-02-29' });
    // with a kept row above: 2.107.0 unchanged, firstDay plays no part
    const above = (day, n) => [q(1), ...undatedRow(1, n), confirm('a1', 'q1', day)];
    assert.deepStrictEqual(s([...above('2026-10-01', 30), qp(2, 31, 10), ...undatedRow(2, 28)], '2026-12-02', FIRST), { q2: '2026-10-31' });
    assert.deepStrictEqual(s([...above('2026-11-20', 30), qp(2, 15, 11), ...undatedRow(2, 28)], '2026-12-02', FIRST), {}, 'never 2027-11-15');
    assert.deepStrictEqual(s([...above('2026-01-01', 28), qp(2, 12, 4), ...undatedRow(2, 28)], '2026-12-02', FIRST), {}, '101 days after the row above');
    // without printedDate: the deduction, unchanged
    assert.deepStrictEqual(s([...above('2026-11-01', 28), q(2)], '2026-12-02', FIRST), { q2: '2026-11-29' });
  });

  it('[CNVW12] 2.108.0 (4.73.0): the year chains from the nearest row before it that has a day, across pages; 100 days from it; after its last box', () => {
    const at = (column, row, page, att) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: att, page, bbox: [column * 2.5, 10 + row * 12, 2.5, 12] } });
    // a question `id` at (row, page, attachment), with a printed day and month or none; a row of `n` undated boxes
    const Q = (id, row, printed = null, page = 1, att = 'att1') => item(id, 'question', { kind: 'question', about: DOC, code: 'which-row-date', context: { ...at(1, row, page, att), ...(printed == null ? {} : { printedDate: { dayOfMonth: printed[0], month: printed[1] } }) } });
    const R = (row, n, page = 1, att = 'att1') => Array.from({ length: n }, (_, i) => item(`u-${att}-${page}-${row}-${i + 1}`, 'proposed-value',
      { kind: 'proposed-value', about: DOC, candidateId: `u-${att}-${page}-${row}-${i + 1}`, printed: { label: String(i + 1), value: 'P' }, ...at(i + 1, row, page, att), proposal: proposal(null), status: 'check', extraction: X }));
    const P = (id, row, printed, n = 26, page = 1, att = 'att1') => [Q(id, row, printed, page, att), ...R(row, n, page, att)];
    const s = (items, today, opts = {}) => {
      const conv = cv.conversationOf(items, DOC);
      const out = cv.suggestedRowDays(conv, { today, ...opts });
      for (const [id, day] of Object.entries(out)) assert.strictEqual(cv.rowDayRefusal(conv, id, day, today), null, `${id} ${day}`);
      return out;
    };
    const T = '2026-12-02';
    const FIRST = { firstDay: '2025-06-24' };
    // (1) a chart longer than a year, none kept: 15 rows, 8 on page 1, 7 on page 2
    const printed = [[24, 6], [22, 7], [19, 8], [16, 9], [14, 10], [11, 11], [9, 12], [6, 1], [3, 2], [3, 3], [31, 3], [28, 4], [26, 5], [23, 6], [21, 7]];
    const long = printed.flatMap((p, i) => P('q' + (i + 1), i < 8 ? i + 1 : i - 7, p, 26, i < 8 ? 1 : 2));
    const days = ['2025-06-24', '2025-07-22', '2025-08-19', '2025-09-16', '2025-10-14', '2025-11-11', '2025-12-09', '2026-01-06',
      '2026-02-03', '2026-03-03', '2026-03-31', '2026-04-28', '2026-05-26', '2026-06-23', '2026-07-21'];
    assert.deepStrictEqual(s(long, T, FIRST), Object.fromEntries(days.map((d, i) => ['q' + (i + 1), d])), 'row 15 never 2025-07-21');
    // (2) a row with no day is passed over
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), Q('q2', 2), ...R(2, 26), ...P('q3', 3, [19, 8])], T, FIRST), { q1: '2025-06-24', q3: '2025-08-19' });
    // (3) 100 days from the day that gives the year (row 1's, three rows passed over), 101 not
    const plain = [Q('q2', 2), ...R(2, 26), Q('q3', 3), ...R(3, 26), Q('q4', 4), ...R(4, 26)];
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...plain, ...P('q5', 5, [2, 10], 10)], T, FIRST), { q1: '2025-06-24', q5: '2025-10-02' });
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...plain, ...P('q5', 5, [3, 10], 10)], T, FIRST), { q1: '2025-06-24' });
    // (4) from firstDay, the same bound
    assert.deepStrictEqual(s(P('q1', 1, [2, 10], 10), T, FIRST), { q1: '2025-10-02' });
    assert.deepStrictEqual(s(P('q1', 1, [3, 10], 10), T, FIRST), {});
    assert.deepStrictEqual(s(P('q1', 1, [20, 6], 10), T, FIRST), {}, 'never 2026-06-20: a year to guess');
    // (5) a dropped row gives no year: row 3 from row 1
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...P('q2', 2, [13, 3]), ...P('q3', 3, [19, 8])], T, FIRST), { q1: '2025-06-24', q3: '2025-08-19' }, 'q2 would be 2026-03-13');
    // (6) after a drop, no row further up
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...P('q2', 2, [22, 9]), ...P('q3', 3, [19, 8])], T, FIRST), { q1: '2025-06-24', q2: '2025-09-22' }, 'q3 neither 2025-08-19 from row 1 nor 2026-08-19');
    // (7) the row starts after the last box of the row that gives the year (row 1 to 2025-07-19)
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...P('q2', 2, [10, 7]), ...P('q3', 3, [22, 7])], T, FIRST), { q1: '2025-06-24', q3: '2025-07-22' });
    // (8) her day gives the year, firstDay plays no part
    const hers = [Q('q1', 1), ...R(1, 26), confirm('a1', 'q1', '2024-06-24')];
    assert.deepStrictEqual(s([...hers, ...P('q2', 2, [22, 7]), ...P('q3', 3, [19, 8])], T, FIRST), { q2: '2024-07-22', q3: '2024-08-19' });
    // (9) page 2 chains from page 1; another attachment does not
    const p1 = (n, att = 'att1') => [Q('q6', 6, null, 1, att), ...R(6, n, 1, att), confirm('a6', 'q6', '2026-07-01')];
    assert.deepStrictEqual(s([...p1(20), ...P('p2q1', 1, [27, 7], 10, 2)], T, FIRST), { p2q1: '2026-07-27' }, 'never 2025-07-27');
    assert.deepStrictEqual(s([...p1(28), ...P('p2q1', 1, [27, 7], 10, 2)], T, FIRST), {}, 'page 1 row 6 runs to 2026-07-28');
    // 2.108.1: page 1 of att1 has no asked row, the first asked row of page 1 is att2's: nothing on att1 (2.108.0 gave
    // 2025-07-27 from firstDay, the first asked row then taken from the attachment whose id sorts first)
    assert.deepStrictEqual(s([...p1(20, 'att2'), ...P('p2q1', 1, [27, 7], 10, 2)], T, FIRST), {}, 'another attachment: neither its day nor firstDay');
    assert.deepStrictEqual(s([...p1(20, 'att2'), Q('q1', 1), ...R(1, 10), ...P('p2q1', 1, [27, 7], 10, 2)], T, FIRST), { q1: '2025-06-24', p2q1: '2025-07-27' }, 'another attachment: firstDay on att1\'s first row');
    // firstDay only on the first asked row's attachment
    assert.deepStrictEqual(s([...P('a1q1', 1, [24, 6]), ...P('b1q1', 1, [5, 7], 26, 1, 'att2')], T, FIRST), { a1q1: '2025-06-24' });
    // (10) no firstDay: nothing until a row has her day
    assert.deepStrictEqual(s(long, T), {});
    assert.deepStrictEqual(s([...[Q('q1', 1), ...R(1, 26), confirm('a1', 'q1', '2025-06-24')], ...P('q2', 2, [22, 7]), ...P('q3', 3, [19, 8])], T), { q2: '2025-07-22', q3: '2025-08-19' });
    // (11) a row dropped for today is passed over
    assert.deepStrictEqual(s([...P('q1', 1, [24, 6]), ...P('q2', 2, [22, 7]), ...P('q3', 3, [19, 8]), ...P('q4', 4, [16, 9])], '2025-08-20', FIRST), { q1: '2025-06-24', q2: '2025-07-22' });
    // (12) a deduced pre-fill is a link
    assert.deepStrictEqual(s([Q('q1', 1), ...R(1, 28), confirm('a1', 'q1', '2025-06-24'), Q('q2', 2), ...R(2, 20), ...P('q3', 3, [19, 8])], T), { q2: '2025-07-22', q3: '2025-08-19' });
    // an answered row re-suggested: her day, not the offered one, gives the year
    const moved = [Q('q1', 1, [24, 6]), ...R(1, 26), confirm('a1', 'q1', '2025-06-20'), ...P('q2', 2, [17, 7])];
    assert.deepStrictEqual(s(moved, T, { ...FIRST, answered: true }), { q1: '2025-06-24', q2: '2025-07-17' }, 'from 2025-06-24 row 1 would run to 2025-07-19');
  });

  it('[CNVW15] 2.108.1: firstDay goes to the first asked row of page 1, the rows in order (page, then row) whatever their attachment', () => {
    const at = (column, row, page, att) => ({ grid: { row, column }, anchor: { eventId: DOC, attachmentId: att, page, bbox: [column * 2.5, 10 + row * 12, 2.5, 12] } });
    const Q = (id, row, page, att, printed = null) => item(id, 'question', { kind: 'question', about: DOC, code: 'which-row-date', context: { ...at(1, row, page, att), ...(printed == null ? {} : { printedDate: { dayOfMonth: printed[0], month: printed[1] } }) } });
    const R = (row, n, page, att) => Array.from({ length: n }, (_, i) => item(`u-${att}-${page}-${row}-${i + 1}`, 'proposed-value',
      { kind: 'proposed-value', about: DOC, candidateId: `u-${att}-${page}-${row}-${i + 1}`, printed: { label: String(i + 1), value: 'P' }, ...at(i + 1, row, page, att), proposal: proposal(null), status: 'check', extraction: X }));
    const A = (id, row, page, att, printed = null) => [Q(id, row, page, att, printed), ...R(row, 26, page, att)];
    const s = (items, opts = { firstDay: '2025-06-24' }) => {
      const conv = cv.conversationOf(items, DOC);
      const out = cv.suggestedRowDays(conv, { today: '2026-12-02', ...opts });
      for (const [id, day] of Object.entries(out)) assert.strictEqual(cv.rowDayRefusal(conv, id, day, '2026-12-02'), null, `${id} ${day}`);
      return out;
    };
    // two attachments: the one whose id sorts first has its asked row on page 2 only; page 1 is the other's
    assert.deepStrictEqual(s([...A('a2', 1, 2, 'att0'), ...A('b1', 1, 1, 'att1')]), { b1: '2025-06-24' }, 'never the page-2 row of att0');
    // both on page 1: the lower row, whatever the attachment id; on one row, the attachment id
    assert.deepStrictEqual(s([...A('a3', 3, 1, 'att0'), ...A('b1', 1, 1, 'att1')]), { b1: '2025-06-24' });
    assert.deepStrictEqual(s([...A('b1', 1, 1, 'att1'), ...A('a1', 1, 1, 'att0')]), { a1: '2025-06-24' });
    // an anchor without its page reads as page 1
    assert.deepStrictEqual(s([...A('n3', 3, undefined, 'att1'), ...A('n1', 1, undefined, 'att1')]), { n1: '2025-06-24' });
    // the printed day's year from firstDay on the first asked row's attachment only
    assert.deepStrictEqual(s([...A('a2', 1, 2, 'att0', [22, 7]), ...A('b1', 1, 1, 'att1', [24, 6])]), { b1: '2025-06-24' }, 'att0 is another attachment');
    // page 1 without an asked row (a row with nothing to date): firstDay gives nothing, deduced or as a year
    const page1 = [item('n1', 'proposed-value', { ...notRead(4, 1), ...at(4, 1, 1, 'att1') })];
    assert.deepStrictEqual(s([...page1, ...A('p2', 1, 2, 'att1')]), {}, 'the first row of page 2 is never pre-filled');
    assert.deepStrictEqual(s([...page1, ...A('p2', 1, 2, 'att1', [22, 7])]), {});
    // her day on page 1 still gives page 2 its year (2.108.0)
    assert.deepStrictEqual(s([Q('q1', 1, 1, 'att1'), ...R(1, 20, 1, 'att1'), confirm('a1', 'q1', '2025-06-24'), ...A('p2', 1, 2, 'att1', [22, 7])]), { p2: '2025-07-22' });
  });

  it('[CNVW13] 2.108.0 (4.73.0): rowDayRefusal: a dated row with no proposed value starts at its column 1 by its asked box', () => {
    // row 1 asked at column 3 on 10 September: its column 1 on 8 September
    const items = [item('q1', 'question', rowDate(1, 3)), confirm('a1', 'q1', '2026-09-10'), item('q2', 'question', rowDate(2)), ...undatedRow(2, 10)];
    const conv = cv.conversationOf(items, DOC);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-08', TODAY), 'overlaps-row-above');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-09', TODAY), null);
  });

  it('[CNVW4] rowDayRefusal: a day after today, a row not starting after the row above starts, not a day', () => {
    const items = [item('q1', 'question', rowDate(1)), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01'),
      item('q2', 'question', rowDate(2)), ...undatedRow(2, 30),
      item('q3', 'question', rowDate(3)), ...undatedRow(3, 10), confirm('a3', 'q3', '2026-11-10')];
    const conv = cv.conversationOf(items, DOC);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-29', TODAY), null);
    // B-2026-12-02-17: a tail overlap is the contact's to judge (the dates written on the rows)
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-28', TODAY), null);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-02', TODAY), null);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-10-12', TODAY), null);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-01', TODAY), 'overlaps-row-above');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-08-20', TODAY), 'overlaps-row-above');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-11-29', TODAY), 'after-today');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '29.09.2026', TODAY), 'invalid-day');
    assert.strictEqual(cv.rowDayRefusal(conv, 'nope', '2026-09-29', TODAY), 'unknown-question');
  });

  it('[CNVW4b] B-2026-12-02-17: the row below must start after the row starts; the pre-fill still never overlaps a neighbour', () => {
    const items = [item('q1', 'question', rowDate(1)), ...undatedRow(1, 28), confirm('a1', 'q1', '2026-09-01'),
      item('q2', 'question', rowDate(2)), ...undatedRow(2, 30),
      item('q3', 'question', rowDate(3)), ...undatedRow(3, 10), confirm('a3', 'q3', '2026-10-01')];
    const conv = cv.conversationOf(items, DOC);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-15', TODAY), null, 'overlapping both neighbours\' days, between their starts');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-30', TODAY), null);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-10-01', TODAY), 'overlaps-row-below');
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-10-05', TODAY), 'overlaps-row-below');
    // the day after row 1 (29 September) runs row 2 into row 3's days: not pre-filled (4.72.0), though she may send it
    assert.deepStrictEqual(cv.suggestedRowDays(conv, { today: TODAY }), {});
    assert.strictEqual(cv.rowDayRefusal(conv, 'q2', '2026-09-29', TODAY), null);
    // without row 3, it is
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(items.slice(0, -12), DOC), { today: TODAY }), { q2: '2026-09-29' });
  });

  it('[CNVW5] at done an undated value goes with its row\'s question', () => {
    const items = [item('q4', 'question', rowDate(4)), ...undatedRow(4, 3), skip('s4', 'q4'), item('n9', 'proposed-value', notRead(9, 4))];
    const gone = cv.itemsToDeleteAtDone(cv.conversationOf(items, DOC)).sort();
    assert.deepStrictEqual(gone, ['q4', 'v-1-4-1', 'v-1-4-2', 'v-1-4-3'].sort(), 'a not-read box stays until she answers it');
  });
});

/** An account in memory (the calls the writers make). */
function account () {
  const state = { streams: [], events: new Map(), grant: null, n: 0, clock: 1000 };
  const tick = () => ++state.clock;
  state.apiOne = async function (method, params, key) {
    const out = (k, v) => key ? v : { [k]: v };
    switch (method) {
      case 'streams.get': return out('streams', state.streams.filter(s => s.parentId === params.parentId));
      case 'streams.create': state.streams.push({ parentId: null, ...structuredClone(params) }); return out('stream', params);
      case 'events.create': { const now = tick(); const e = { id: 'ev-' + (++state.n), time: now, ...structuredClone(params), created: now, modified: now }; state.events.set(e.id, e); return out('event', structuredClone(e)); }
      case 'events.getOne': {
        const e = state.events.get(params.id);
        if (e.type === 'consent/scope-update-cmc' && e.content.applied == null) { e.content = { ...e.content, applied: true, status: 'completed' }; state.grant = e.content.newPermissions; }
        return out('event', structuredClone(e));
      }
      case 'accesses.get': return out('accesses', []);
      case 'events.update': { const e = state.events.get(params.id); Object.assign(e, structuredClone(params.update), { modified: tick() }); return out('event', structuredClone(e)); }
      case 'events.get': return out('events', [...state.events.values()].filter(e => !e.trashed && e.streamIds.some(id => params.streams.includes(id))).map(e => structuredClone(e)));
      case 'events.delete': { const e = state.events.get(params.id); if (e.trashed) state.events.delete(params.id); else Object.assign(e, { trashed: true, modified: tick() }); return out('event', structuredClone(e)); }
      default: throw new Error('unexpected ' + method);
    }
  };
  return state;
}

describe('[CNV-W2] the contact writes a page in one pass (4.66.0)', function () {
  before(async function () {
    this.timeout(20000);
    await getModel().load(`${MODEL_BASE}/pack.json`);
  });
  const COLLECTORS = ':_cmc:apps:hds-patient:collectors:reader--api-x';
  const CHANNEL = [{ streamId: ':_cmc:inbox', level: 'create-only' }, { streamId: COLLECTORS, level: 'contribute' }];

  async function setup () {
    const person = account();
    const r = { accessId: 'acc-1:2', localCollectorStreamId: COLLECTORS, grantedPermissions: CHANNEL };
    await cv.ensureConversationStreams(person, r);
    const streams = cv.conversationStreamsOf(person.grant);
    const rel = { ...r, grantedPermissions: person.grant.concat(CHANNEL) };
    const conv = async () => cv.conversationOf(await cv.listConversationItems(person, streams, { about: DOC }), DOC);
    return { person, rel, streams, conv };
  }

  it('[CNVW6] undated values written before her answer; dated only after her confirm, her day by column; a day handed back voids her answer', async () => {
    const { person, rel, streams, conv } = await setup();
    const q1 = await cv.writeQuestion(person, streams, { ...rowDate(1, 2) });
    // undated: no time, no precision
    assert.strictEqual((await cv.writeProposedValues(person, streams, DOC, [value(2), value(3), notRead(4)])).created.length, 3);
    await assert.rejects(cv.writeProposedValues(person, streams, DOC, [{ ...value(5), proposal: { ...proposal(null), clientData: { hdsTimePrecision: 'day' } } }]), /no hdsTimePrecision/);
    // dated before her confirm: refused
    await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(2, 1, noon('2026-09-02'))]), /not confirmed/);
    const a1 = (await cv.answerQuestion(person, rel, { questionId: q1, action: 'confirm', time: noon('2026-09-02'), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    // her day is box 2's: box 3 is 2026-09-03
    await assert.rejects(cv.writeProposedValues(person, streams, DOC, [value(3, 1, noon('2026-09-02'))]), /by its column/);
    assert.strictEqual((await cv.writeProposedValues(person, streams, DOC, [value(2, 1, noon('2026-09-02')), value(3, 1, noon('2026-09-03'))])).created.length, 2);
    let rows = cv.gridRows(await conv());
    assert.deepStrictEqual([rows[0].state, rows[0].day], ['dated', '2026-09-02']);
    // handed back: her answer void, the question open again, state day-not-kept
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a1 }), true);
    const c = await conv();
    assert.strictEqual(c.questions[0].state, 'open');
    assert.deepStrictEqual(c.questions[0].item.content, { ...rowDate(1, 2) });
    // nothing to hand back any more
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a1 }), false);
    rows = cv.gridRows(c);
    assert.deepStrictEqual([rows[0].state, rows[0].notKeptDay], ['day-not-kept', '2026-09-02'], 'handed back, whatever values are still there');
    // only a which-row-date
    const q0 = await cv.writeQuestion(person, streams, { kind: 'question', about: DOC, code: 'is-this-yours' });
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q0, { answerId: a1 }), /only a which-row-date/);
  });

  it('[CNVW9] 4.69.0: a row\'s printedDate; a handed-back day with its mismatches, shown while her voided confirm is the latest; mismatch on a not-read box only', async () => {
    const { person, rel, streams, conv } = await setup();
    const printedDate = { dayOfMonth: 27, month: 10 };
    const q1 = await cv.writeQuestion(person, streams, { ...rowDate(1, 2), context: { ...box(2), printedDate } });
    await assert.rejects(cv.writeQuestion(person, streams, { ...rowDate(2, 1), context: { ...box(1, 2), printedDate: { ...printedDate, year: 2026 } } }), 'never a year');
    const a1 = (await cv.answerQuestion(person, rel, { questionId: q1, action: 'confirm', time: noon('2026-09-29'), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    const mismatches = [{ column: 2, printedDate, day: '2026-09-29' }];
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a1 }, mismatches), true);
    let c = await conv();
    assert.deepStrictEqual(c.questions[0].item.content.context, { ...box(2), printedDate, mismatches }, 'the content unchanged but for mismatches');
    assert.strictEqual(c.questions[0].state, 'open');
    assert.deepStrictEqual(cv.rowMismatchesOf(c, q1), mismatches);
    // she answers again: the mismatches speak of the voided confirm, no longer shown
    await cv.answerQuestion(person, rel, { questionId: q1, action: 'confirm', time: noon('2026-10-25'), timePrecision: 'day', shownAt: person.clock });
    c = await conv();
    assert.deepStrictEqual(cv.rowMismatchesOf(c, q1), []);
    // a kept row's not-read box carries its mismatch; a read value never does
    assert.strictEqual((await cv.writeProposedValues(person, streams, DOC, [{ ...notRead(5), mismatch: { printedDate: { dayOfMonth: 1, month: 11 }, day: '2026-10-28' } }])).created.length, 1);
    assert.deepStrictEqual(cv.checkConversationItem({ ...value(6), mismatch: { printedDate, day: '2026-10-29' } }).filter((i) => /mismatch/.test(i)).length > 0, true);
    // one mismatch per column
    assert.ok(cv.checkConversationItem({ ...rowDate(1, 2), context: { ...box(2), mismatches: [mismatches[0], mismatches[0]] } }).some((i) => /one mismatch per column/.test(i)));
  });

  it('[CNVW14] 2.108.0 (4.73.0): writeQuestion refuses a second is-this-yours while one exists, answered or not', async () => {
    const { person, rel, streams } = await setup();
    const ask = { kind: 'question', about: DOC, code: 'is-this-yours' };
    const refused = (e) => e.innerObject?.reason === 'invalid-item' && e.innerObject.issues.includes('question is-this-yours: the document has one');
    const q0 = await cv.writeQuestion(person, streams, ask);
    await assert.rejects(cv.writeQuestion(person, streams, ask), refused);
    await assert.rejects(cv.writeQuestion(person, streams, { ...ask, context: { anchor: { eventId: DOC, attachmentId: 'att1', page: 1, bbox: [1, 1, 10, 5] } } }), refused);
    await cv.answerQuestion(person, rel, { questionId: q0, action: 'confirm', shownAt: person.clock });
    await assert.rejects(cv.writeQuestion(person, streams, ask), refused, 'answered: still refused');
    // once it is gone (R10), asked again
    await person.apiOne('events.delete', { id: q0 });
    await person.apiOne('events.delete', { id: q0 });
    assert.ok(await cv.writeQuestion(person, streams, ask));
    // a which-row-date is not concerned
    assert.ok(await cv.writeQuestion(person, streams, rowDate(1)));
  });

  it('[CNVW16] 2.109.0 (4.73.2): rewriteQuestion hands back only her latest answer, the one the contact read', async () => {
    const { person, rel, streams, conv } = await setup();
    const refused = (re) => (e) => e.innerObject?.reason === 'invalid-item' && re.test(e.message);
    const q1 = await cv.writeQuestion(person, streams, { ...rowDate(1, 2) });
    const confirm = async (day) => (await cv.answerQuestion(person, rel, { questionId: q1, action: 'confirm', time: noon(day), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    // no answer on the question: nothing the contact could have judged
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, { answerId: 'ev-none' }), refused(/not an answer on the question/));
    // the judged answer is required
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1), refused(/judged.answerId is required/));
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, [{ column: 2, printedDate: { dayOfMonth: 1, month: 9 }, day: '2026-09-02' }]), refused(/judged.answerId is required/), 'mismatches in the place of judged');
    // her only answer, judged: written
    const a1 = await confirm('2026-09-02');
    const q2 = await cv.writeQuestion(person, streams, { ...rowDate(2, 2) });
    const b1 = (await cv.answerQuestion(person, rel, { questionId: q2, action: 'confirm', time: noon('2026-09-03'), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q2, { answerId: b1 }), true);
    // an answer on another question is not one on this one
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, { answerId: b1 }), refused(/not an answer on the question/));
    // she changes the day: the older answer judged while a newer exists, refused, the question untouched
    const a2 = await confirm('2026-09-05');
    const before = (await conv()).questions.find((q) => q.item.id === q1).item;
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a1 }), refused(/answered again since the judged answer/));
    const after = (await conv()).questions.find((q) => q.item.id === q1);
    assert.strictEqual(after.item.modified, before.modified, 'nothing written');
    assert.notStrictEqual(after.state, 'open', 'her newer answer still counts');
    // her latest answer, judged: written, the question waits again
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a2 }), true);
    assert.strictEqual((await conv()).questions.find((q) => q.item.id === q1).state, 'open');
    // a skip after it: the voided confirm is no longer her latest answer
    await cv.answerQuestion(person, rel, { questionId: q1, action: 'skip', shownAt: person.clock });
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a2 }), refused(/answered again/));
  });

  it('[CNVW17] 2.112.0: rewriteQuestion refuses a row with a written value; another row is handed back', async () => {
    const { person, rel, streams, conv } = await setup();
    const q1 = await cv.writeQuestion(person, streams, { ...rowDate(1, 2) });
    const q2 = await cv.writeQuestion(person, streams, { ...rowDate(2, 2) });
    await cv.writeProposedValues(person, streams, DOC, [value(2), value(3), value(2, 2)]);
    const a1 = (await cv.answerQuestion(person, rel, { questionId: q1, action: 'confirm', time: noon('2026-09-02'), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    const b1 = (await cv.answerQuestion(person, rel, { questionId: q2, action: 'confirm', time: noon('2026-09-03'), timePrecision: 'day', shownAt: person.clock })).answerEventId;
    const created = (await cv.writeProposedValues(person, streams, DOC, [value(2, 1, noon('2026-09-02'))])).created[0];
    // her app wrote that value (her confirm, its written entry)
    await person.apiOne('events.create', {
      streamIds: [streams.sent],
      type: 'message/hds-conversation-v1',
      content: { kind: 'answer', about: DOC, inReplyTo: created.eventId, action: 'confirm', candidateIds: [created.candidateId], written: [{ candidateId: created.candidateId, eventId: 'ev-value' }] },
      clientData: { related: { [DOC]: true } }
    });
    const before = (await conv()).questions.find((q) => q.item.id === q1).item.modified;
    await assert.rejects(cv.rewriteQuestion(person, streams, DOC, q1, { answerId: a1 }),
      (e) => e.innerObject?.reason === 'invalid-item' && /a value of the row is written/.test(e.message) && e.innerObject.written.includes(created.candidateId));
    const after = (await conv()).questions.find((q) => q.item.id === q1);
    assert.strictEqual(after.item.modified, before, 'nothing written');
    assert.strictEqual(after.state, 'answered', 'her day kept');
    // the row below has no written value: handed back
    assert.strictEqual(await cv.rewriteQuestion(person, streams, DOC, q2, { answerId: b1 }), true);
  });
});

describe('[CNV-P] a reading\'s progress and not-accepted (4.69.0)', () => {
  it('[CNVP1] progress: with reading only, its counts; progressOf reads it tolerantly; not-accepted is an error code', () => {
    const ok = { kind: 'task-status', about: DOC, status: 'reading', attempt: 1, progress: { step: cv.PROGRESS_STEPS.ROWS_READ, done: 3, total: 12 } };
    assert.deepStrictEqual(cv.checkConversationAlertHds(ok), []);
    assert.deepStrictEqual(cv.checkConversationAlertHds({ ...ok, progress: { step: 'grid-found', total: 12 } }), []);
    assert.ok(cv.checkConversationAlertHds({ ...ok, status: 'on-hold' }).some((i) => /progress only with status reading/.test(i)));
    assert.ok(cv.checkConversationAlertHds({ ...ok, progress: { step: 'rows-read', done: 3 } }).some((i) => /done and total/.test(i)));
    assert.ok(cv.checkConversationAlertHds({ ...ok, progress: { step: 'rows-read', done: 12, total: 12 } }).some((i) => /done below total/.test(i)));
    assert.ok(cv.checkConversationAlertHds({ ...ok, progress: { step: 'Row 3' } }).length > 0, 'a code');
    assert.deepStrictEqual(cv.progressOf({ hds: ok }), { step: 'rows-read', done: 3, total: 12 });
    assert.deepStrictEqual(cv.progressOf({ hds: { ...ok, progress: { step: 'x-acme-pages', done: -1 } } }), { step: 'x-acme-pages' });
    assert.strictEqual(cv.progressOf({ hds: { ...ok, status: 'done' } }), null);
    assert.strictEqual(cv.ERROR_CODES.NOT_ACCEPTED, 'not-accepted');
    assert.strictEqual(cv.NOTICE_CODES.PICTURE_TOO_SMALL, 'picture-too-small');
    assert.deepStrictEqual(cv.checkConversationAlertHds({ kind: 'notice', code: cv.NOTICE_CODES.PICTURE_TOO_SMALL, about: DOC }), []);
    assert.deepStrictEqual(cv.checkConversationAlertHds({ kind: 'task-status', about: DOC, status: 'error', attempt: 1, errorCode: cv.ERROR_CODES.NOT_ACCEPTED }), []);
  });
});

// ---- 4.93.0 (B-2026-12-15-11): a box outside the picture, reason not-visible ---- //

/** A box of row `row` outside the picture: label, grid and anchor only (its bbox clipped, or none). */
const notVisible = (column, row = 1, page = 1, bbox = true) => {
  const anchor = { eventId: DOC, attachmentId: 'att1', page, ...(bbox ? { bbox: [column * 2.5, 10 + row * 12, 1, 12] } : {}) };
  return { kind: 'proposed-value', about: DOC, candidateId: `nv-${page}-${row}-${column}`, printed: { label: String(column) }, grid: { row, column }, anchor, status: 'unmapped', reason: 'not-visible', extraction: X };
};
/** The boxes `from` to `to` of a row, outside the picture. */
const notVisibleRow = (row, from, to, created = 10) => Array.from({ length: to - from + 1 }, (_, i) => item(`nv-1-${row}-${from + i}`, 'proposed-value', notVisible(from + i, row), created));
const rowQ = (row, column = 1) => item('q' + row, 'question', rowDate(row, column));
const pvOf = (conv, candidateId) => conv.proposedValues.find((p) => p.candidateId === candidateId);

describe('[CNV-NV] a box outside the picture (4.93.0)', () => {
  it('[CNVNV1] isNotVisible: true for reason not-visible only; never an undated value', () => {
    assert.strictEqual(cv.REASON_NOT_VISIBLE, 'not-visible');
    assert.strictEqual(cv.isNotVisible(notVisible(26)), true);
    assert.strictEqual(cv.isNotVisible(notVisible(26, 1, 1, false)), true);
    for (const c of [notRead(26), value(26), value(26, 1, noon('2026-09-26')), { ...value(26), status: 'ask', reason: 'marked-unsure' }, { ...notRead(26), reason: 'no-item' }, {}, null, undefined]) {
      assert.strictEqual(cv.isNotVisible(c), false, JSON.stringify(c));
    }
    assert.strictEqual(cv.isUndatedGridValue(notVisible(26)), false);
  });

  it('[CNVNV2] trailing not-visible boxes: same row state, last box, pre-filled day and overlap as without them; still listed in the row', () => {
    const base = [rowQ(1), ...undatedRow(1, 25), confirm('a1', 'q1', '2026-09-01'), rowQ(2), ...undatedRow(2, 20)];
    const withNv = [...base, ...notVisibleRow(1, 26, 30)];
    const [a, b] = [cv.gridRows(cv.conversationOf(base, DOC)), cv.gridRows(cv.conversationOf(withNv, DOC))];
    const shape = (rows) => rows.map((r) => [r.row, r.state, r.day, r.askedColumn, r.lastColumn, r.lastRead]);
    assert.deepStrictEqual(shape(b), shape(a));
    assert.deepStrictEqual(shape(b)[0], [1, 'checking', '2026-09-01', 1, 25, true]);
    // hosts still get the box, to show that day as not visible on the photo
    assert.strictEqual(b[0].values.length, 30);
    assert.strictEqual(b[0].values.filter((v) => cv.isNotVisible(v.item.content)).length, 5);
    // row 1 ends at box 25 (25 September): row 2 starts the next day, with no overlap with boxes 26 to 30
    const days = cv.suggestedRowDays(cv.conversationOf(base, DOC), { today: TODAY });
    assert.deepStrictEqual(days, { q2: '2026-09-26' });
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(withNv, DOC), { today: TODAY }), days);
    // once row 2 has her day, row 1 is unchanged
    const dated = cv.conversationOf([...withNv, confirm('a2', 'q2', '2026-09-26', 21)], DOC);
    assert.deepStrictEqual(cv.gridRows(dated).map((r) => [r.state, r.day]), [['checking', '2026-09-01'], ['checking', '2026-09-26']]);
    // a row whose last box read is followed only by not-visible boxes: its last box was read
    const lastNotRead = [rowQ(1), ...undatedRow(1, 25, true), confirm('a1', 'q1', '2026-09-01'), ...notVisibleRow(1, 26, 30), rowQ(2), ...undatedRow(2, 20)];
    assert.deepStrictEqual(cv.suggestedRowDays(cv.conversationOf(lastNotRead, DOC), { today: TODAY }), {}, 'a not-read last box still gives no day');
  });

  it('[CNVNV3] no box after today from a not-visible; written after her answer, it never hands her day back', () => {
    // box 25 is today: boxes 26 to 30 would fall after it
    const items = [rowQ(1), ...undatedRow(1, 25), ...notVisibleRow(1, 26, 30)];
    const conv = cv.conversationOf(items, DOC);
    assert.deepStrictEqual(cv.suggestedRowDays(conv, { today: TODAY, firstDay: '2026-11-07' }), { q1: '2026-11-07' });
    assert.strictEqual(cv.rowDayRefusal(conv, 'q1', '2026-11-07', TODAY), null);
    assert.strictEqual(cv.rowDayRefusal(conv, 'q1', '2026-11-08', TODAY), 'after-today');
    // a contact before 4.66.0 turned boxes not-read after her answer; not-visible boxes written after it are not that
    const after = cv.gridRows(cv.conversationOf([rowQ(1), ...undatedRow(1, 25), confirm('a1', 'q1', '2026-09-01', 20), ...notVisibleRow(1, 26, 30, 25)], DOC));
    assert.deepStrictEqual([after[0].state, after[0].day], ['checking', '2026-09-01']);
  });

  it('[CNVNV4] never confirmable: refused for a confirm, a batch and a hand-over; a request-item from an older app reads as a skip', () => {
    const conv = cv.conversationOf([rowQ(1), ...undatedRow(1, 3), confirm('a1', 'q1', '2026-09-01'), ...notVisibleRow(1, 4, 4)], DOC);
    const nv = pvOf(conv, 'nv-1-1-4');
    assert.strictEqual(cv.proposalRefusal(nv, ['hds-reader']), 'status');
    assert.strictEqual(cv.proposalRefusal(nv, ['hds-reader'], { ask: true }), 'status');
    // a writer that set a confirmable status: still never confirmed (R8)
    const odd = cv.conversationOf([item('x', 'proposed-value', { ...notVisible(4), status: 'check' })], DOC);
    assert.strictEqual(cv.proposalRefusal(pvOf(odd, 'nv-1-1-4'), ['hds-reader']), 'status');
    assert.strictEqual(ho.handOverRefusal(conv, { candidateId: 'nv-1-1-4', action: 'confirm' }, { shownAt: 100, engines: ['hds-reader'] }), 'status');
    // the answers her app or an older one may give
    const answered = (action) => cv.conversationOf([...notVisibleRow(1, 4, 4), item('ans', 'answer', { kind: 'answer', inReplyTo: 'nv-1-1-4', about: DOC, action, candidateIds: ['nv-1-1-4'] }, 20)], DOC);
    assert.strictEqual(pvOf(answered('skip'), 'nv-1-1-4').state, 'skipped');
    assert.strictEqual(pvOf(answered('request-item'), 'nv-1-1-4').state, 'skipped');
  });

  it('[CNVNV5] stays until answered (R10), as a not-read; a skipped one goes at done', () => {
    const items = [rowQ(1), ...undatedRow(1, 3), skip('s1', 'q1'), ...notVisibleRow(1, 4, 5),
      item('ans', 'answer', { kind: 'answer', inReplyTo: 'nv-1-1-5', about: DOC, action: 'skip', candidateIds: ['nv-1-1-5'] }, 20)];
    const gone = cv.itemsToDeleteAtDone(cv.conversationOf(items, DOC)).sort();
    assert.deepStrictEqual(gone, ['q1', 'v-1-1-1', 'v-1-1-2', 'v-1-1-3', 'nv-1-1-5'].sort());
  });
});

describe('[CNV-NV2] a box outside the picture: answers and writers (4.93.0)', function () {
  before(async function () {
    this.timeout(20000);
    await getModel().load(`${MODEL_BASE}/pack.json`);
  });

  it('[CNVNV6] skip only: confirm, correct, request-item and duplicate are refused', () => {
    const items = notVisibleRow(1, 4, 4);
    const conv = cv.conversationOf(items, DOC);
    const target = items[0];
    const answer = (action, more = {}) => ({ kind: 'answer', inReplyTo: target.id, about: DOC, action, candidateIds: ['nv-1-1-4'], ...more });
    assert.deepStrictEqual(cv.checkAnswerFor(answer('skip'), target, conv), []);
    const written = { written: [{ candidateId: 'nv-1-1-4', eventId: 'ev1' }] };
    for (const a of [answer('confirm', written), answer('correct', written), answer('request-item'), answer('duplicate', { basis: 'existing-value' }), answer('duplicate')]) {
      assert.ok(cv.checkAnswerFor(a, target, conv).some((i) => /skip only/.test(i)), a.action);
    }
  });

  it('[CNVNV7] a value typed for that day is an entry, as for a not-read box (D77)', () => {
    const extraction = X;
    const conv = cv.conversationOf([rowQ(1), ...undatedRow(1, 3), confirm('a1', 'q1', '2026-09-01'), item('nv', 'proposed-value', { ...notVisible(6), extraction })], DOC);
    const entry = (time) => ({ candidateId: 'nv-1-1-6', value: { itemKey: 'body-vulva-bleeding', type: 'ratio/proportion', content: 0.5 }, time });
    const p = { shownAt: 100, engines: ['hds-reader'], now: noon(TODAY) };
    assert.strictEqual(ho.enteredRefusal(conv, entry(noon('2026-09-06')), p), null);
    assert.strictEqual(ho.enteredRefusal(conv, entry(noon('2026-09-07')), p), 'day-differs');
  });

  it('[CNVNV8] the writer\'s checks: label, grid and anchor only (when the loaded pack knows the reason)', function () {
    if (cv.checkConversationItem(notVisible(26)).length > 0) this.skip(); // the published pack is before 4.93.0
    assert.deepStrictEqual(cv.checkConversationItem(notVisible(26, 1, 1, false)), []);
    for (const bad of [{ ...notVisible(26), status: 'check' }, { ...notVisible(26), printed: { label: '26', value: 'x' } }, { ...notVisible(26), grid: undefined },
      { ...notVisible(26), proposal: value(26).proposal }, { ...notVisible(26), requestKey: 'x' }, { ...notVisible(26), mismatch: { printedDate: { dayOfMonth: 1, month: 1 }, day: '2026-01-01' } }]) {
      assert.notDeepStrictEqual(cv.checkConversationItem(JSON.parse(JSON.stringify(bad))), [], JSON.stringify(bad));
    }
  });
});
