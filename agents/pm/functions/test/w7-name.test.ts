import { describe, it, expect } from 'vitest';
import { _firstName } from '../src/gmail/drafts';

const cases: Array<[string, string]> = [
  ['Maya Lin',                              'Maya'],
  ['Maya Lin <maya.lin@cedar.example>',  'Maya'],
  ['Lin, Maya',                             'Maya'],
  ['Lin, Maya M.',                          'Maya'],
  ['Lin, Maya <maya.lin@cedar.example>', 'Maya'],
  ['"Maya Lin"',                            'Maya'],
  ['"Lin, Maya"',                           'Maya'],
  ['Maya',                                 'Maya'],
  ['  Maya   Lin  ',                        'Maya'],
  ['',                                      'there'],
  ['<only@email.com>',                      'there'],
];

describe('_firstName', () => {
  it.each(cases)('_firstName(%j) => %j', (input, expected) => {
    expect(_firstName(input)).toBe(expected);
  });
});
