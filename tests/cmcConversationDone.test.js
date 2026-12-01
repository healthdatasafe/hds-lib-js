import { assert } from './test-utils/deps-node.js';
import { cmcConversation as cv } from '../ts/index.ts';

// B-2026-12-01-29: at `done`, a row's answered first day stays while a box of that row is still open.

const anchor = (page = 1) => ({ eventId: 'doc', attachmentId: 'att', page, bbox: [1, 1, 1, 1] });
const pv = (id, row, state, extra = {}) => ({ candidateId: id, state, item: { id: 'pv-' + id, kind: 'proposed-value', content: { grid: { row, column: 3 }, anchor: anchor(), ...extra } } });
const rowQ = (id, row, state) => ({ code: 'which-row-date', state, item: { id, content: { code: 'which-row-date', context: { grid: { row, column: 1 }, anchor: anchor() } } } });

describe('[CNV-DONE] itemsToDeleteAtDone keeps the day of a row still open (B-2026-12-01-29)', () => {
  it('[CNV-DONE-1] an answered row date stays while a box of its row is open; the others go', () => {
    const conv = {
      received: [],
      proposedValues: [pv('a', 1, 'skipped'), pv('b', 1, 'open', { reason: 'not-read' }), pv('c', 2, 'confirmed')],
      questions: [rowQ('q1', 1, 'answered'), rowQ('q2', 2, 'answered'), rowQ('q3', 3, 'skipped')]
    };
    assert.deepStrictEqual(cv.itemsToDeleteAtDone(conv).sort(), ['pv-a', 'pv-c', 'q2', 'q3']);
  });

  it('[CNV-DONE-2] once nothing of the row is open, its day goes too; another page\'s row is another row', () => {
    const conv = {
      received: [],
      proposedValues: [pv('a', 1, 'skipped'), { ...pv('b', 1, 'open'), item: { id: 'pv-b', kind: 'proposed-value', content: { grid: { row: 1, column: 3 }, anchor: anchor(2) } } }],
      questions: [rowQ('q1', 1, 'answered')]
    };
    assert.deepStrictEqual(cv.itemsToDeleteAtDone(conv).sort(), ['pv-a', 'q1']);
  });
});
