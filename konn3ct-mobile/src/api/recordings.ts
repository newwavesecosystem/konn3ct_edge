import { apiClient } from './client';
import { toSafeText } from './payments';

export interface RecordingPlaybackFormat {
  type?: string;
  url?: string;
  processingTime?: string;
  length?: string;
  size?: string;
  preview?: {
    images?: {
      image?: string[];
    };
  };
}

export interface RecordingItem {
  recordID: string;
  meetingID?: string;
  internalMeetingID?: string;
  name?: string;
  isBreakout?: string;
  published?: string;
  state?: string;
  startTime?: string;
  endTime?: string;
  participants?: string | number;
  rawSize?: string;
  size?: string;
  playbackUrl?: string;
  download_url?: string;
  playback?: {
    format?: RecordingPlaybackFormat;
  };
  metadata?: any;
  [key: string]: any;
}

export interface DownloadLinks {
  video?: { name: string; url: string };
  screenshare?: { name: string; url: string };
  chats?: { name: string; url: string };
}

export interface RecordingsResponse {
  recordings: RecordingItem[];
  downloadLinks?: DownloadLinks;
}

export function normalizeRecordingItem(raw: any, index = 0): RecordingItem {
  if (!raw || typeof raw !== 'object') {
    return {
      recordID: `rec-${index}`,
      name: 'Recording',
    };
  }

  const resolvedId = toSafeText(
    raw.recordID ?? raw.record_id ?? raw.recordId ?? raw.id ?? raw.internalMeetingID ?? raw.meetingID,
    `rec-${index}`
  );

  const resolvedPlaybackUrl = toSafeText(
    raw.playbackUrl ?? raw.playback_url ?? raw.playback?.format?.url ?? raw.url ?? raw.video_url,
    ''
  );
  const resolvedDownloadUrl = toSafeText(
    raw.download_url ?? raw.downloadUrl ?? raw.url ?? raw.video_url,
    ''
  );

  const rawFormat = raw.playback?.format;
  let normalizedFormat: RecordingPlaybackFormat | undefined;
  if (Array.isArray(rawFormat)) {
    normalizedFormat = rawFormat.find((f: any) => f?.url) || rawFormat[0];
  } else if (rawFormat && typeof rawFormat === 'object') {
    normalizedFormat = rawFormat;
  } else if (resolvedPlaybackUrl) {
    normalizedFormat = { url: resolvedPlaybackUrl };
  }

  return {
    ...raw,
    recordID: resolvedId || `rec-${index}`,
    name: toSafeText(
      raw.name ?? raw.title ?? raw.room?.name ?? raw.room_name ?? raw.roomname ?? raw.meetingName ?? raw.metadata?.meetingName,
      'Recording'
    ),
    startTime: toSafeText(raw.startTime ?? raw.start_time ?? raw.createdAt ?? raw.created_at, ''),
    endTime: toSafeText(raw.endTime ?? raw.end_time ?? raw.updatedAt ?? raw.updated_at, ''),
    participants: raw.participants ?? raw.participant_count ?? 0,
    size: toSafeText(raw.size ?? raw.rawSize ?? raw.file_size, '0'),
    playbackUrl: resolvedPlaybackUrl || undefined,
    download_url: resolvedDownloadUrl || undefined,
    playback: normalizedFormat
      ? { ...raw.playback, format: normalizedFormat }
      : raw.playback,
  };
}

/**
 * GET /recording
 * Fetch list of all recordings and global download link templates
 */
export async function fetchRecordings(): Promise<RecordingsResponse> {
  const res = await apiClient.get('/recording');
  const data = res.data;

  let rawList: any[] = [];
  if (Array.isArray(data?.data)) {
    rawList = data.data;
  } else if (Array.isArray(data?.data?.data)) {
    rawList = data.data.data;
  } else if (Array.isArray(data?.data?.recordings)) {
    rawList = data.data.recordings;
  } else if (Array.isArray(data?.recordings)) {
    rawList = data.recordings;
  } else if (Array.isArray(data)) {
    rawList = data;
  } else if (data?.data && typeof data.data === 'object') {
    const firstArr = Object.values(data.data).find((v) => Array.isArray(v));
    if (Array.isArray(firstArr)) {
      rawList = firstArr;
    } else if ('recordID' in data.data || 'record_id' in data.data || 'id' in data.data) {
      rawList = [data.data];
    }
  }

  const recordings = rawList
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => normalizeRecordingItem(item, idx));

  return {
    recordings,
    downloadLinks: data?.download_links ?? data?.data?.download_links,
  };
}

/**
 * DELETE /deleterecording/{id}
 * Delete a specific recording by ID
 */
export async function deleteRecording(recordID: string): Promise<any> {
  const res = await apiClient.delete(`/deleterecording/${recordID}`);
  return res.data;
}
