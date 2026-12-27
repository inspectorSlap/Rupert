import { describe, it, expect } from 'vitest';
import { detectNotForOperator, greetingWord } from '../src/gmail/not-for-operator';

const ME = 'robin.ellis@northstar.example';
const check = (body: string, to: string[] = [ME]) => detectNotForOperator(to, body, ME);

describe('the email intent guard', () => {
  it('lets a group greeting through, whatever punctuation follows it ("Hi everyone -" was skipped)', () => {
    for (const g of ['Hi everyone -', 'Hi everyone,', 'Hi everyone!', 'Hi all -', 'Hello team', 'Hi folks --', 'Good morning everyone -']) {
      expect(check(`${g}\nThe site update is attached.`)).toBeNull();
    }
  });

  it('lets a greeting to Robin through, with or without trailing punctuation', () => {
    for (const g of ['Hi Robin,', 'Hi Robin -', 'Hey Robin and Sarah,', 'Dear Mx. Ellis,']) {
      expect(check(`${g}\nQuick question.`)).toBeNull();
    }
  });

  it('flags a greeting to someone else', () => {
    expect(check('Hi Sarah,\nCan you send it over?')).toMatch(/addressed to "Sarah", not Robin/);
    expect(check('Hey Tom -\nThanks.')).toMatch(/addressed to "Tom -", not Robin/);
  });

  it('flags a To: field without Robin', () => {
    expect(check('Hi everyone,', ['someone@x.com'])).toMatch(/To: field does not include Robin/);
  });

  it('has no opinion with no greeting', () => {
    expect(check('Attached is the report.')).toBeNull();
  });

  it('compares a greeting word without punctuation at its ends', () => {
    expect(greetingWord(' Everyone - ')).toBe('everyone');
    expect(greetingWord('mx. ellis')).toBe('mx. ellis');
    expect(greetingWord('--')).toBe('');
  });
});
