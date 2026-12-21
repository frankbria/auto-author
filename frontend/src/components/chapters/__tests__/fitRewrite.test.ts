/**
 * Fitting a rewrite into the rest of its paragraph (#1458). The page sends whole
 * sentences, so this is a safety net: headings and sentences without a full stop
 * still need it, and a rewrite must never join words or double a full stop.
 */
import { fitRewrite } from '../fitRewrite';

const text = (value: string) => ({ type: 'text', text: value });

it.each([
  ['ends in a space', 'very good ', 'great', text('great ')],
  ['starts with a space', ' very good', 'great', text(' great')],
  ['has a space at both ends', ' very good ', '<strong>great</strong>', ' <strong>great</strong> '],
  ['ends in a space, when the reply is a paragraph', 'very good ', '<p>great.</p>', text('great ')],
  ['ends in a space, when that paragraph has bold', 'good ', '<p>&quot;<strong>great</strong>&quot;</p>', '"<strong>great</strong>" '],
  ['ends in a space, and the reply brings its own', 'very good ', ' great ', text('great ')],
])('keeps the spaces of a text that %s', (_name, selected, reply, fitted) => {
  expect(fitRewrite(selected, reply, 'r')).toEqual(fitted);
});

it.each([
  ['I kept a count.', text('I kept a count')],
  ['I <strong>kept a count.</strong>', 'I <strong>kept a count</strong>'],
  ['I kept a count...', text('I kept a count...')],
  ['on example.com.', text('on example.com')],
  ['at version 3.5.', text('at version 3.5')],
  ['with the co.', text('with the co')],
  // An abbreviation keeps its own.
  ['in the U.S.', text('in the U.S.')],
  ['at 9 <strong>p.m.</strong>', 'at 9 <strong>p.m.</strong>'],
  ['with a Ph.D.', text('with a Ph.D.')],
  ['at Larkfield Inc.', text('at Larkfield Inc.')],
])('drops only a full stop the reply added: %s', (reply, fitted) => {
  expect(fitRewrite('I kept count', reply, ' ')).toEqual(fitted);
});

it('leaves one full stop when an abbreviation meets the one that follows', () => {
  expect(fitRewrite('at night', 'at 9 p.m.', '.')).toEqual(text('at 9 p.m'));
});

it('keeps the full stop of a text that had one', () => {
  expect(fitRewrite('I kept count.', 'I kept a count.', ' ')).toEqual(text('I kept a count.'));
});
