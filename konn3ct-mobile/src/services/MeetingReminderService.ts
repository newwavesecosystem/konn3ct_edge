import { Platform } from 'react-native';

export const REMINDER_OFFSETS_MINUTES = [30, 5] as const;
export const REMINDER_ID_PREFIX = 'konn3ct-meeting-reminder-';
export const MEETING_REMINDER_CHANNEL_ID = 'meeting-reminders';
export const MEETING_REMINDER_CATEGORY_ID = 'meeting_actions';
export const ACTION_JOIN_MEETING = 'JOIN_MEETING';
export const ACTION_SNOOZE_5M = 'SNOOZE_5M';
export const ACTION_DISMISS = 'DISMISS_REMINDER';

function format12HourTime(date: Date): string {
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${hours}:${minutes} ${ampm}`;
}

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
 * Parses a time string ("16:30", "16:30:00", "4:30 PM", "04:30 pm") into [hour, minute, second].
 */
function parseTimeComponents(rawTimeInput: string): [number, number, number] | null {
  let clean = rawTimeInput.trim();
  if (!clean) return null;

  // If a full datetime was passed in `time` (e.g. "2026-12-04 16:30:00"), extract time portion
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(clean)) {
    clean = clean.replace(/^\d{4}-\d{2}-\d{2}[T\s]+/, '').trim();
  }

  const ampmMatch = clean.match(/\b(am|pm)\b/i);
  const meridiem = ampmMatch ? ampmMatch[1].toLowerCase() : null;
  const numericPart = clean.replace(/\s*(am|pm)\s*$/i, '').trim();

  const parts = numericPart.split(':').map((n) => parseInt(n, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;

  let [hour, minute, second = 0] = parts;
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  return [hour, minute, second];
}

/**
 * Parses a meeting's start date/time into a local Date object.
 * Supports:
 *  - Separate `date` ("YYYY-MM-DD") + `time` / `fromtime` ("HH:mm", "HH:mm:ss", "h:mm AM/PM")
 *  - Combined ISO `start_time` / `startTime`
 */
export function parseMeetingStartDate(meeting: ReminderMeetingInput): Date | null {
  if (!meeting || typeof meeting !== 'object') return null;

  const rawDate = typeof meeting.date === 'string' ? meeting.date.trim().split('T')[0].split(' ')[0] : '';
  const rawTime =
    typeof meeting.time === 'string' && meeting.time.trim()
      ? meeting.time.trim()
      : typeof meeting.fromtime === 'string' && meeting.fromtime.trim()
      ? meeting.fromtime.trim()
      : '';

  if (rawDate && rawTime) {
    const dateParts = rawDate.split('-').map((n) => parseInt(n, 10));
    const timeParts = parseTimeComponents(rawTime);
    if (
      dateParts.length === 3 &&
      timeParts &&
      dateParts.every((n) => Number.isFinite(n))
    ) {
      const [year, month, day] = dateParts;
      const [hour, minute, second] = timeParts;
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
      const startTimeLabel = format12HourTime(startDate);
      const roomSuffix = roomName ? ` • ${roomName}` : '';
      const notifTitle = title;
      const notifBody =
        offsetMinutes === 5
          ? `Starting in 5 min • ${startTimeLabel}${roomSuffix} • Tap Join to enter`
          : `Starts in 30 min • ${startTimeLabel}${roomSuffix}`;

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
 * Ensures the high-priority Android notification channel exists and notification
 * permissions have been requested/granted before scheduling local reminders.
 */
async function ensureReminderChannelAndPermission(Notifications: any): Promise<boolean> {
  if (Platform.OS === 'android' && typeof Notifications.setNotificationChannelAsync === 'function') {
    const maxImportance = Notifications.AndroidImportance?.MAX ?? 5;
    const publicVisibility = Notifications.AndroidNotificationVisibility?.PUBLIC ?? 1;
    await Notifications.setNotificationChannelAsync(MEETING_REMINDER_CHANNEL_ID, {
      name: 'Meeting Reminders',
      description: 'Offline 30-minute and 5-minute alerts before scheduled meetings',
      importance: maxImportance,
      sound: 'default',
      enableVibrate: true,
      vibrationPattern: [0, 250, 250, 250],
      lockscreenVisibility: publicVisibility,
      bypassDnd: false,
    }).catch(() => {});
    await Notifications.setNotificationChannelAsync('default', {
      name: 'General Notifications',
      importance: Notifications.AndroidImportance?.HIGH ?? 4,
      sound: 'default',
      enableVibrate: true,
    }).catch(() => {});
  }

  // Register Google Meet / Calendar-style quick action buttons (Join Meeting / Snooze 5 min / Dismiss)
  if (typeof Notifications.setNotificationCategoryAsync === 'function') {
    await Notifications.setNotificationCategoryAsync(MEETING_REMINDER_CATEGORY_ID, [
      {
        identifier: ACTION_JOIN_MEETING,
        buttonTitle: 'Join Meeting',
        options: { opensAppToForeground: true },
      },
      {
        identifier: ACTION_SNOOZE_5M,
        buttonTitle: 'Snooze 5 min',
        options: { opensAppToForeground: false },
      },
      {
        identifier: ACTION_DISMISS,
        buttonTitle: 'Dismiss',
        options: { opensAppToForeground: false, isDestructive: true },
      },
    ]).catch(() => {});
  }

  const currentPerm = await Notifications.getPermissionsAsync();
  if (currentPerm?.status === 'granted') {
    return true;
  }

  if (typeof Notifications.requestPermissionsAsync === 'function') {
    const requested = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: true,
        allowSound: true,
      },
    });
    return requested?.status === 'granted';
  }

  return false;
}

/**
 * Syncs OS-level local notifications (30 mins & 5 mins before start) so reminders
 * fire reliably on Android and iOS even when the device is completely offline.
 */
export async function syncMeetingReminders(meetings: ReminderMeetingInput[]): Promise<number> {
  if (Platform.OS === 'web') return 0;

  try {
    const Notifications = require('expo-notifications');
    const granted = await ensureReminderChannelAndPermission(Notifications);
    if (!granted) {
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
          color: '#207450',
          categoryIdentifier: MEETING_REMINDER_CATEGORY_ID,
          priority: Notifications.AndroidNotificationPriority?.MAX ?? 'max',
          data: reminder.data,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes?.DATE ?? 'date',
          date: reminder.triggerDate,
          channelId: Platform.OS === 'android' ? MEETING_REMINDER_CHANNEL_ID : undefined,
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

/**
 * Schedules a 5-minute snooze reminder directly from the notification tray action button.
 */
export async function snoozeMeetingReminder(data: Record<string, any>): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const Notifications = require('expo-notifications');
    const title = String(data?.title || 'Scheduled Meeting').trim();
    const roomName = String(data?.roomName || '').trim();
    const roomSuffix = roomName ? ` • ${roomName}` : '';
    const snoozeDate = new Date(Date.now() + 5 * 60 * 1000);
    await Notifications.scheduleNotificationAsync({
      identifier: `${REMINDER_ID_PREFIX}snooze-${data?.inviteId || Date.now()}`,
      content: {
        title,
        body: `Snoozed reminder • Starting now${roomSuffix} • Tap Join to enter`,
        sound: 'default',
        color: '#207450',
        categoryIdentifier: MEETING_REMINDER_CATEGORY_ID,
        priority: Notifications.AndroidNotificationPriority?.MAX ?? 'max',
        data: { ...data, type: 'meeting_reminder' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes?.DATE ?? 'date',
        date: snoozeDate,
        channelId: Platform.OS === 'android' ? MEETING_REMINDER_CHANNEL_ID : undefined,
      },
    });
  } catch (err) {
    console.warn('[MeetingReminderService] Failed to snooze reminder:', err);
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
