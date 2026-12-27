import type { CreatedEvent } from '../calendar/reader';
import { settings, type MeetingServiceId } from '../profile/settings';
import { createZoomMeeting, getZoomToken, ZoomCreateRejected } from '../zoom/client';
import { addGoogleMeet, googleMeetAllowed } from './google-meet';

export class MeetingLinkRejected extends Error {}

export interface MeetingLinkRequest {
  event: CreatedEvent;
  durationMinutes: number;
  timeZone?: string;
  requestId: string;
  // Call this right before a request that must never be sent twice. An unclear result then goes to review.
  beforeCreate: () => Promise<void>;
}

export interface MeetingService {
  label: string;
  linkPhrase: string;
  linkInput: string;
  textExamples: string;
  secrets: string[];
  healthId: string;
  check: () => Promise<{ ok: boolean; detail: string }>;
  createLink: (request: MeetingLinkRequest) => Promise<string>;
}

const reason = (err: unknown): string => String((err as Error | undefined)?.message ?? err).slice(0, 120);

// Every meeting service lives here. To add one, add its id to MEETING_SERVICES in profile/settings.ts and its entry below.
const SERVICES: Record<MeetingServiceId, MeetingService> = {
  zoom: {
    label: 'Zoom',
    linkPhrase: 'Zoom meeting link',
    linkInput: 'generateZoom',
    textExamples: `"send a zoom", "zoom link?", "can you send zoom", "what's the zoom", "drop the zoom link"`,
    secrets: ['ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'],
    healthId: 'zoom',
    async check() {
      try {
        return await getZoomToken() ? { ok: true, detail: 'Zoom token OK' } : { ok: false, detail: 'Zoom returned no token' };
      } catch (err) {
        return { ok: false, detail: `Zoom token error: ${reason(err)}` };
      }
    },
    async createLink({ event, durationMinutes, timeZone, beforeCreate }) {
      const meeting = await createZoomMeeting({
        topic: event.title, startTime: event.start, duration: durationMinutes, timeZone, beforeCreate,
      }).catch(err => {
        throw err instanceof ZoomCreateRejected ? new MeetingLinkRejected(err.message) : err;
      });
      if (!meeting?.joinUrl) throw new Error('Zoom join URL unavailable');
      return meeting.joinUrl;
    },
  },
  'google-meet': {
    label: 'Google Meet',
    linkPhrase: 'Google Meet link',
    linkInput: 'generateMeetingLink',
    textExamples: `"send a meet link", "meet link?", "can you send the google meet", "what's the video link", "drop the meeting link"`,
    secrets: [],
    healthId: 'google_meet',
    async check() {
      try {
        return await googleMeetAllowed()
          ? { ok: true, detail: 'Google Meet is available on the calendar' }
          : { ok: false, detail: 'The calendar does not allow Google Meet links' };
      } catch (err) {
        return { ok: false, detail: `Google Meet check error: ${reason(err)}` };
      }
    },
    createLink: ({ event, requestId }) => addGoogleMeet(event.id, requestId),
  },
};

export const meetingService = SERVICES[settings.meetings.provider];
export const meetingSecrets = [...new Set([settings.meetings.provider, ...settings.meetings.finishing ?? []])]
  .flatMap(id => SERVICES[id].secrets);

export interface SavedMeetingService { meetingService?: MeetingServiceId }
// A record that names no service is Zoom, including every record saved before this setting existed.
export const savedMeetingService = (): SavedMeetingService =>
  settings.meetings.provider === 'zoom' ? {} : { meetingService: settings.meetings.provider };
export const meetingServiceFor = (saved: SavedMeetingService): MeetingService => SERVICES[saved.meetingService ?? 'zoom'];
