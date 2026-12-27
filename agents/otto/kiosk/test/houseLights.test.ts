import { describe, expect, it } from 'vitest';
import { nameOf, NOT_CONNECTED, oneAtATime, outcome, preview, trouble, type HouseRequest, type HouseResult, type HouseRoom } from '../src/lib/houseLights';

const room: HouseRoom = {
  version: 4,
  connected: true,
  room: { available: true, on: true, level: 60, mixed: false, tone: 'warm', tones: ['candle', 'warm', 'blue'] },
  bulbs: [{ id: 'den_left', label: 'Left', available: true, on: true }, { id: 'den_right', label: 'Right', available: true, on: false }],
  scenes: [{ id: 'homework', available: true, active: true, canSave: true, canUndo: false }],
};

describe('what the page says', () => {
  it('names a scene as a person writes it', () => {
    expect(['homework', 'all_off'].map(nameOf)).toEqual(['Homework', 'All off']);
  });

  it('tells no answer, no house and no power at the bulbs apart, and says nothing when all is well', () => {
    const off = { ...room, room: { ...room.room!, available: false } };
    const said = [null, NOT_CONNECTED, off].map(trouble);
    expect(new Set(said).size).toBe(3);
    expect(said[2]).toMatch(/wall switch/);
    expect(trouble(room)).toBeNull();
  });

  it('never calls an unsure result done', () => {
    expect(outcome({ do: 'level', level: 5 }, 'done')).toBeNull();
    expect(outcome({ do: 'save', scene: 'homework' }, 'done')).toBe('Homework is saved.');
    for (const bad of ['unknown', 'not-sent', 'refused', 'failed', 'busy', 'offline', 'invalid'] as HouseResult[])
      for (const asked of [{ do: 'power', on: true }, { do: 'save', scene: 'homework' }] as HouseRequest[]) {
        // A tap nobody can vouch for is no news: whoever tapped sees the lights (a bulb may change and never report it).
        if (bad === 'unknown' && asked.do !== 'save' && asked.do !== 'undo') expect(outcome(asked, bad)).toBeNull();
        else expect(outcome(asked, bad)).toBeTruthy();
        expect(outcome(asked, bad) ?? '').not.toMatch(/is saved/);
      }
  });
});

describe('the glow at a tap', () => {
  it('moves only what was asked, and no scene is on any more', () => {
    const one = preview(room, { do: 'power', on: false, bulb: 'den_left' });
    expect([one.room!.on, one.bulbs.map((b) => b.on), one.scenes[0].active]).toEqual([false, [false, false], false]);
    expect(preview(room, { do: 'level', level: 10 }).room).toMatchObject({ level: 10, tone: 'warm', on: true });
    expect(preview(room, { do: 'tone', tone: 'blue' }).room).toMatchObject({ level: 60, tone: 'blue' });
  });

  it('leaves a bulb that is switched off at the wall alone, and never guesses a scene', () => {
    const gone = { ...room, bulbs: [{ ...room.bulbs[0], available: false, on: null }, room.bulbs[1]] };
    expect(preview(gone, { do: 'power', on: true }).bulbs.map((b) => b.on)).toEqual([null, true]);
    expect(preview(room, { do: 'scene', scene: 'homework' })).toBe(room);
  });
});

describe('one request at a time', () => {
  it('sends the first and the last of many taps, each once', async () => {
    const sent: HouseRequest[] = [];
    const answers: ((r: HouseResult) => void)[] = [];
    const ask = oneAtATime((r) => new Promise((done) => { sent.push(r); answers.push(done); }));
    const taps = [10, 20, 30, 40].map((level) => ask({ do: 'level', level }));
    expect(sent).toEqual([{ do: 'level', level: 10 }]);
    answers[0]('done');
    expect(await Promise.all(taps.slice(0, 3))).toEqual(['done', null, null]);
    answers[1]('unknown');
    expect(await taps[3]).toBe('unknown');
    expect(sent).toEqual([{ do: 'level', level: 10 }, { do: 'level', level: 40 }]);
  });

  it('goes on after one that broke', async () => {
    let first = true;
    const ask = oneAtATime(async () => { if (first) { first = false; throw new Error('gone'); } return 'done'; });
    expect(await ask({ do: 'power', on: true })).toBe('unknown');
    expect(await ask({ do: 'power', on: true })).toBe('done');
  });
});
