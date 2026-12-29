import test, { is } from 'tst';
import * as commandsMod from '../scripts/commands.js';
import * as elementsMod from '../scripts/elements.js';

const elements = elementsMod.default || elementsMod;
const commands = commandsMod.default || commandsMod;

const SNAPSHOT = [
  'Page Title: Northwind Clinic - Google Chrome',
  '- link "Home" [ref=e2]',
  '- textbox "Phone" [ref=e3]',
  '- checkbox "Consent" [ref=e4] [checked]',
  '- button "Submit" [ref=e5]',
  '- radio "Yes" [ref=e6]',
].join('\n');

test('elements keep Edit, CheckBox, and Button and drop the rest', () => {
  const form = elements.elementsFromSnapshot(SNAPSHOT);
  is(form.title, 'Northwind Clinic');
  is(
    form.elements.map((element) => element.role),
    ['Edit', 'CheckBox', 'Button']
  );
  is(form.elements[1].checked, true);
  is(form.elements[0].token, 'e3');
});

test('a ref or a checked state inside a label is not an attribute', () => {
  const form = elements.elementsFromSnapshot(
    [
      '- textbox "Code [ref=e99]" [ref=e5]: [ref=e98]',
      '- checkbox "Is [checked]" [ref=e6]',
      '- checkbox "Some" [checked=mixed] [ref=e7]',
      `- 'button "Send: ''now''" [disabled] [ref=e8]'`,
    ].join('\n')
  );
  is(
    form.elements.map((e) => [e.token, e.label, e.checked ?? null]),
    [
      ['e5', 'Code [ref=e99]', null],
      ['e6', 'Is [checked]', false],
      ['e7', 'Some', false],
      ['e8', "Send: 'now'", null],
    ]
  );
});

test('commands print one line per action, quoted, and skip the rest', () => {
  const field = (token, role, label, action, entityIndex = null) => ({
    token,
    role,
    label,
    action,
    entityIndex,
  });
  const actions = [
    field('e3', 'Edit', "Pat's phone", 'fill', 0),
    field('e4', 'CheckBox', 'Consent', 'check'),
    field('e9', 'Edit', 'Other', 'skip'),
  ];
  const entities = [{ label: 'Tel', value: '(503) 555-0142' }];
  is(commands.planToPlaywrightLines({ entities, actions, decisions: actions }, 'E9A3F'), [
    `ref=$(playwright-cli snapshot --tab=E9A3F | cua-s1 ref -- Edit 'Pat'\\''s phone') && playwright-cli fill --tab=E9A3F -- "$ref" '(503) 555-0142'`,
    'ref=$(playwright-cli snapshot --tab=E9A3F | cua-s1 ref -- CheckBox Consent) && playwright-cli check --tab=E9A3F -- "$ref"',
  ]);
});

test('a printed plan round-trips through JSON', () => {
  const plan = commands.parsePrintedPlan(
    JSON.stringify({
      actions: [{ action: 'click', token: 'e5' }],
      decisions: [],
      entities: [],
    })
  );
  is(plan.actions[0].token, 'e5');
});

test('flattenDecision reads the nested element', () => {
  is(
    commands.flattenDecision({
      element: { token: 'e3', role: 'Edit', label: 'Phone' },
      action: 'fill',
      probability: 0.9,
      entityIndex: 0,
    }),
    {
      token: 'e3',
      role: 'Edit',
      label: 'Phone',
      action: 'fill',
      probability: 0.9,
      entityIndex: 0,
    }
  );
});
