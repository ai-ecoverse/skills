import { createRequire } from 'node:module';
import test, { is, throws } from 'tst';

const { checkRows, describe, recalculate, withRows } = createRequire(import.meta.url)(
  '../scripts/sheet.js'
);

const single = () => ({
  ':type': 'sheet',
  total: 9,
  limit: 9,
  offset: 3,
  data: [{ a: '1', b: '2' }],
});
const multi = () => ({
  ':type': 'multi-sheet',
  ':names': ['people', 'empty'],
  people: { total: 1, limit: 1, offset: 0, data: [{ name: 'Ada' }] },
  empty: { total: 5, limit: 5, offset: 0, data: [] },
});

test('describe lists the keys and the rows of each sheet', () => {
  is(describe(single()), [{ name: null, keys: ['a', 'b'], rows: 1 }]);
  is(describe(multi()), [
    { name: 'people', keys: ['name'], rows: 1 },
    { name: 'empty', keys: null, rows: 0 },
  ]);
  is(describe(multi(), 'people').length, 1);
});

test('rows must have exactly the keys of the first row', () => {
  checkRows(single(), undefined, [{ b: 1, a: 2 }]);
  throws(
    () =>
      checkRows(single(), undefined, [
        { a: 1, b: 2 },
        { a: 1, c: 3 },
      ]),
    /row 1: missing: b; unexpected: c/
  );
  throws(() => checkRows(single(), undefined, { a: 1 }), /JSON array/);
  throws(() => checkRows(single(), undefined, ['a']), /row 0 is not an object/);
  throws(() => checkRows(multi(), 'empty', [{ a: 1 }]), /no rows yet/);
});

test('the sheet must be named exactly when the file has several', () => {
  throws(() => checkRows(multi(), undefined, []), /people, empty/);
  throws(() => checkRows(multi(), 'nope', []), /no sheet "nope"/);
  throws(() => checkRows(single(), 'people', []), /several sheets/);
  throws(() => describe({ hello: 1 }), /not a DA sheet/);
});

test('withRows and recalculate fix the totals and leave other sheets alone', () => {
  is(
    withRows(single(), undefined, [
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]),
    {
      ':type': 'sheet',
      total: 2,
      limit: 2,
      offset: 0,
      data: [
        { a: 1, b: 2 },
        { a: 3, b: 4 },
      ],
    }
  );
  const next = withRows(multi(), 'people', [{ name: 'Bob' }, { name: 'Cy' }]);
  is([next.people.total, next.empty.total, next.people.data[1].name], [2, 0, 'Cy']);
  is(recalculate(single()).total, 1);
});
