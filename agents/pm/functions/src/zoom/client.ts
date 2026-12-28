import { zoneAt } from '../platform/local-time';
import * as logger from 'firebase-functions/logger';
import { getConfig } from '../firestore/config';
import { zone } from '../profile/settings';

export interface ZoomMeetingOptions {
  topic:           string;
  startTime:       string;
  duration:        number;
  timeZone?:       string;
  usePersonalRoom?: boolean;
  beforeCreate?: () => Promise<void>;
}

export interface ZoomMeetingResult {
  meetingId: string;
  joinUrl:   string;
}

export class ZoomCreateRejected extends Error {}

interface TokenCache {
  accessToken: string;
  expiresAt:   number;
}

let _tokenCache: TokenCache | null = null;

export async function getZoomToken(): Promise<string> {
  if (_tokenCache && _tokenCache.expiresAt > Date.now() + 60_000) {
    return _tokenCache.accessToken;
  }

  const accountId    = process.env.ZOOM_ACCOUNT_ID;
  const clientId     = process.env.ZOOM_CLIENT_ID;
  const clientSecret = process.env.ZOOM_CLIENT_SECRET;

  if (!accountId || !clientId || !clientSecret) {
    throw new Error('Missing ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET');
  }

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const res = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${accountId}`,
    {
      method:  'POST',
      headers: {
        Authorization:  `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    }
  );

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Zoom OAuth token request failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json() as { access_token: string; expires_in: number };

  _tokenCache = {
    accessToken: data.access_token,
    expiresAt:   Date.now() + data.expires_in * 1000,
  };

  logger.info('Zoom token refreshed', { expiresIn: data.expires_in });
  return _tokenCache.accessToken;
}

export async function createZoomMeeting(options: ZoomMeetingOptions): Promise<ZoomMeetingResult> {
  if (options.usePersonalRoom) {
    const cfg = await getConfig();
    if (!cfg.zoomPersonalRoomUrl) {
      throw new Error('Personal room URL not configured — add it in the dashboard Settings tab (zoomPersonalRoomUrl)');
    }
    logger.info('Using personal Zoom room', { topic: options.topic });
    return {
      meetingId: 'personal',
      joinUrl:   cfg.zoomPersonalRoomUrl,
    };
  }

  const token = await getZoomToken();

  await options.beforeCreate?.();
  const res = await fetch('https://api.zoom.us/v2/users/me/meetings', {
    method:  'POST',
    ...(options.beforeCreate ? { signal: AbortSignal.timeout(20_000) } : {}),
    headers: {
      Authorization:  `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      topic:      options.topic,
      type:       2,
      start_time: options.startTime,
      duration:   options.duration,
      timezone:   zoneAt(options.startTime, options.timeZone ?? zone),
      settings: {
        use_pmi:           false,
        host_video:        false,
        participant_video: false,
        join_before_host:  false,
        waiting_room:      true,
        mute_upon_entry:   true,
        auto_recording:    'none',
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if ([400, 401, 403, 404, 422, 429].includes(res.status)) {
      throw new ZoomCreateRejected(`Zoom rejected meeting creation (${res.status})`);
    }
    throw new Error(`Zoom meeting creation failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json() as any;

  logger.info('Zoom meeting created', { meetingId: data.id, topic: options.topic, usedPmi: false });

  return {
    meetingId: String(data.id),
    joinUrl:   data.join_url,
  };
}
