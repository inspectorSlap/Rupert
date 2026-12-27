import { beforeEach, expect, it, vi } from 'vitest';

const provider = vi.hoisted(() => ({ insert: vi.fn(), get: vi.fn(), patch: vi.fn() }));
vi.mock('../src/gmail/auth', () => ({ getCalendarApi: () => ({ events: provider }) }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn() }));
import { CalendarInsertRejected, createCalendarEvent, findCalendarBookingEvent, updateCalendarEventLocation } from '../src/calendar/reader';

const id = 'b0'.repeat(32);
const event = { title: 'Approved title', attendees: ['fixture@example.test'], startTime: '2026-11-19T16:00:00Z', endTime: '2026-11-19T16:30:00Z' };
const visible = {
  id, status: 'confirmed', extendedProperties: { private: { rupertBookingId: id } },
  summary: 'Confirmed title', htmlLink: 'https://calendar.example.test/event',
  start: { dateTime: '2026-11-19T11:00:00-05:00' },
  end: { dateTime: '2026-11-19T11:30:00-05:00' },
};
const beforeInsert = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  provider.get.mockResolvedValue({ data: visible });
  provider.insert.mockResolvedValue({ data: { id, summary: 'Insert response not authoritative' } });
});

it('records insert intent first and derives booking truth from the stable marked Calendar event', async () => {
  const result = await createCalendarEvent(event, { id, beforeInsert });
  expect(beforeInsert).toHaveBeenCalledOnce();
  expect(beforeInsert.mock.invocationCallOrder[0]).toBeLessThan(provider.insert.mock.invocationCallOrder[0]);
  expect(provider.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    calendarId: 'primary', sendUpdates: 'all',
    requestBody: expect.objectContaining({
      id, summary: event.title, extendedProperties: { private: { rupertBookingId: id } },
    }),
  }), expect.objectContaining({ retry: false }));
  expect(provider.get).toHaveBeenCalledExactlyOnceWith({ calendarId: 'primary', eventId: id }, expect.objectContaining({ retry: false }));
  expect(result).toEqual({ id, title: visible.summary, htmlLink: visible.htmlLink, start: visible.start.dateTime, end: visible.end.dateTime });
});

it.each([
  { extendedProperties: undefined },
  { id: 'different-id' },
  { status: 'cancelled' },
  { end: { dateTime: 'invalid-time' } },
])('refuses to reconcile a mismatched or invalid event %j', async changes => {
  provider.get.mockResolvedValue({ data: { ...visible, ...changes } });
  await expect(findCalendarBookingEvent(id)).rejects.toThrow('does not match');
  expect(provider.insert).not.toHaveBeenCalled();
});

it('distinguishes provider absence and known rejection from ambiguous provider errors', async () => {
  provider.get.mockRejectedValueOnce({ response: { status: 404 } }).mockRejectedValueOnce({ response: { status: 503 } });
  await expect(findCalendarBookingEvent(id)).resolves.toBeNull();
  await expect(findCalendarBookingEvent(id)).rejects.toMatchObject({ response: { status: 503 } });
  provider.insert.mockRejectedValueOnce({ response: { status: 429 } }).mockRejectedValueOnce({ response: { status: 503 } });
  await expect(createCalendarEvent(event, { id, beforeInsert })).rejects.toBeInstanceOf(CalendarInsertRejected);
  await expect(createCalendarEvent(event, { id, beforeInsert })).rejects.toMatchObject({ response: { status: 503 } });
});

it('does not patch or re-notify attendees when the Zoom location is already visible', async () => {
  const zoom = 'https://zoom.us/j/123';
  provider.get.mockResolvedValueOnce({ data: { ...visible, location: zoom } });
  await updateCalendarEventLocation(id, zoom, true);
  expect(provider.patch).not.toHaveBeenCalled();
  await updateCalendarEventLocation(id, zoom, true);
  expect(provider.patch).toHaveBeenCalledExactlyOnceWith(
    { calendarId: 'primary', eventId: id, sendUpdates: 'all', requestBody: { location: zoom } },
    expect.objectContaining({ retry: false }),
  );
});
