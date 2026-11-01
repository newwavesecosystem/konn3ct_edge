import type { Participant } from '@/lib/types/meeting';

/**
 * Returns true if the participant is an internal bot, recorder, or system entity.
 */
export function isSystemParticipant(p: Participant | any): boolean {
  if (!p) return false;
  const role = (p.role || '').toLowerCase().trim();
  const name = (p.name || '').toLowerCase().trim();
  const id = (p.id || '').toLowerCase().trim();
  const userId = (p.userId || '').toLowerCase().trim();

  // Explicit headless recorder / system participant markers
  if (
    role === 'recorder' ||
    p.isRecorder === true ||
    p.isSystemParticipant === true ||
    id === 'bot_recorder' ||
    userId === 'bot_recorder' ||
    id.startsWith('recorder_') ||
    userId.startsWith('recorder_') ||
    name.includes('recordingbot') ||
    name.includes('recorder_bot') ||
    name === 'recorder bot' ||
    name === 'recording bot' ||
    name.includes('recorder')
  ) {
    return true;
  }

  // Headless system bots without a real human display name
  const hasGenericBotName =
    !name ||
    name === 'guest' ||
    name === 'bot' ||
    name.startsWith('bot_') ||
    name.startsWith('bot ') ||
    name.includes('recording');

  if (
    hasGenericBotName &&
    (role === 'bot' || p.isBot === true || id.startsWith('bot_') || userId.startsWith('bot_'))
  ) {
    return true;
  }

  return false;
}

/**
 * Canonical selector for visible human participants in meeting surfaces.
 */
export function getVisibleHumanParticipants(participants: (Participant | any)[]): Participant[] {
  if (!Array.isArray(participants)) return [];
  return participants.filter(p => !isSystemParticipant(p));
}
