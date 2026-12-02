import { Platform } from 'react-native';

export const REMINDER_OFFSETS_MINUTES = [30, 5] as const;
export const REMINDER_ID_PREFIX = 'konn3ct-meeting-reminder-';

export interface ReminderMeetingInput {
  id?: string | number;
  title?: string;
  topic?: string;
  name?: string;
  roomname?: string;
  roomName?: string;
  roomlink?: string;
  room_id?: string | number;
  roomId?: string;
  hostname?: string;
  date?: string;
  time?: string;
  start_time?: string;
  startTime?: string;
  [key: string]: any;
}

export interface PlannedMeetingReminder {
  identifier: string;
  offsetMinutes: number;
  title: string;
  body: string;
  triggerDate: Date;
  data: {
    type: 'meeting_reminder';
    inviteId: string;
    roomId: string;
    roomName: string;
    title: string;
    offsetMinutes: number;
  };
}

export function extractRoomSlugFromMeeting(meeting: ReminderMeetingInput): string {
  if (typeof meeting.roomlink === 'string' && meeting.roomlink.trim()) {
    const cleaned = meeting.roomlink.trim().split('?')[0].replace(/\/+$/, '');
    const slug = cleaned.split('/').pop();
    if (slug) return slug;
  }
  if (typeof meeting.roomId === 'string' && meeting.roomId.trim()) {
    return meeting.roomId.trim();
  }
  return '';
}

/**
 * Parses a meeting's start date/time into a local Date object.
 * Supports:
 *  - Separate `date` ("YYYY-MM-DD") + `time` ("HH:mm" or "HH:mm:ss")
 *  - Combined ISO `start_time` / `startTime`
 */
export function parseMeetingStartDate(meeting: ReminderMeetingInput): Date | null {
  if (!meeting || typeof meeting !== 'object') return null;

  const rawDate = typeof meeting.date === 'string' ? meeting.date.trim().split('T')[0] : '';
  const rawTime = typeof meeting.time === 'string' ? meeting.time.trim() : '';

  if (rawDate && rawTime) {
    const dateParts = rawDate.split('-').map((n) => parseInt(n, 10));
    const timeParts = rawTime.split(':').map((n) => parseInt(n, 10));
    if (
      dateParts.length === 3 &&
      timeParts.length >= 2 &&
      dateParts.every((n) => Number.isFinite(n)) &&
      timeParts.every((n) => Number.isFinite(n))
    ) {
      const [year, month, day] = dateParts;
      const [hour, minute, second = 0] = timeParts;
      const localDate = new Date(year, month - 1, day, hour, minute, second, 0);
      if (!isNaN(localDate.getTime())) {
        return localDate;
      }
    }
  }

  const fallbackIso = meeting.start_time || meeting.startTime;
  if (typeof fallbackIso === 'string' && fallbackIso.trim()) {
    const parsed = new Date(fallbackIso.trim());
    if (!isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return null;
}

/**
 * Computes all future 30-minute and 5-minute offline local notifications
 * for the provided list of upcoming meetings.
 */
export function buildReminderSchedule(
  meetings: ReminderMeetingInput[],
  nowMs: number = Date.now()
): PlannedMeetingReminder[] {
  if (!Array.isArray(meetings) || meetings.length === 0) return [];

  const planned: PlannedMeetingReminder[] = [];
  const seenKeys = new Set<string>();

  for (const meeting of meetings) {
    const startDate = parseMeetingStartDate(meeting);
    if (!startDate) continue;

    const startMs = startDate.getTime();
    if (startMs <= nowMs) continue;

    const title = String(meeting.title || meeting.topic || meeting.name || 'Scheduled Meeting').trim();
    const roomName = String(meeting.roomname || meeting.roomName || '').trim();
    const roomSlug = extractRoomSlugFromMeeting(meeting);
    const inviteId = String(meeting.id ?? `${roomSlug}-${startMs}`);
    const dedupeBase = `${roomSlug || roomName || title}-${startMs}`;

    for (const offsetMinutes of REMINDER_OFFSETS_MINUTES) {
      const triggerMs = startMs - offsetMinutes * 60 * 1000;
      // Only schedule reminders that are still at least 15 seconds in the future
      if (triggerMs <= nowMs + 15_000) continue;

      const dedupeKey = `${dedupeBase}-${offsetMinutes}m`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const identifier = `${REMINDER_ID_PREFIX}${inviteId}-${offsetMinutes}m`;
      const whereText = roomName ? ` (${roomName})` : '';
      const notifTitle =
        offsetMinutes === 5
          ? `Starting in 5 mins: ${title}`
          : `Starting in 30 mins: ${title}`;
      const notifBody =
        offsetMinutes === 5
          ? `Tap to join ${title}${whereText} now.`
          : `Your meeting${whereText} starts in 30 minutes.`;

      planned.push({
        identifier,
        offsetMinutes,
        title: notifTitle,
        body: notifBody,
        triggerDate: new Date(triggerMs),
        data: {
          type: 'meeting_reminder',
          inviteId,
          roomId: roomSlug,
          roomName,
          title,
          offsetMinutes,
        },
      });
    }
  }

  // Sort earliest first and cap to 40 notifications (well within iOS's 64 local notification limit)
  planned.sort((a, b) => a.triggerDate.getTime() - b.triggerDate.getTime());
  return planned.slice(0, 40);
}

/**
 * Syncs OS-level local notifications (30 mins & 5 mins before start) so reminders
 * fire reliably on Android and iOS even when the device is completely offline.
 */
export async function syncMeetingReminders(meetings: ReminderMeetingInput[]): Promise<number> {
  if (Platform.OS === 'web') return 0;

  try {
    const Notifications = require('expo-notifications');
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') {
      return 0;
    }

    const planned = buildReminderSchedule(meetings);
    const plannedIds = new Set(planned.map((p) => p.identifier));

    // Cancel stale reminders for cancelled or rescheduled meetings
    const existing = await Notifications.getAllScheduledNotificationsAsync();
    for (const item of existing || []) {
      const id = String(item?.identifier || '');
      if (id.startsWith(REMINDER_ID_PREFIX) && !plannedIds.has(id)) {
        await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
      }
    }

    // Schedule each reminder using an exact OS date trigger (fires offline)
    let scheduledCount = 0;
    for (const reminder of planned) {
      await Notifications.scheduleNotificationAsync({
        identifier: reminder.identifier,
        content: {
          title: reminder.title,
          body: reminder.body,
          sound: 'default',
          data: reminder.data,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes?.DATE ?? 'date',
          date: reminder.triggerDate,
          channelId: Platform.OS === 'android' ? 'default' : undefined,
        },
      });
      scheduledCount++;
    }

    return scheduledCount;
  } catch (err) {
    console.warn('[MeetingReminderService] Failed to sync offline reminders:', err);
    return 0;
  }
}

export async function cancelAllMeetingReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const Notifications = require('expo-notifications');
    const existing = await Notifications.getAllScheduledNotificationsAsync();
    for (const item of existing || []) {
      const id = String(item?.identifier || '');
      if (id.startsWith(REMINDER_ID_PREFIX)) {
        await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
      }
    }
  } catch {}
}
