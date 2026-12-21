/**
 * Konn3ct Mobile SDK Type Definitions
 */

export interface Konn3ctUser {
  id?: string;
  name: string;
  email?: string;
  avatar?: string;
}

export interface Konn3ctConfig {
  serverUrl?: string;
  backendDomain?: string;
}

export interface Konn3ctMeetingProps {
  roomId: string;
  meetingToken?: string;
  signalUrl?: string;
  user?: Konn3ctUser;
  micOn?: boolean;
  cameraOn?: boolean;
  onLeave?: (reason?: string) => void;
  onError?: (error: Error) => void;
}

export type Konn3ctMeetingConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface Konn3ctEngineOptions {
  roomId: string;
  meetingToken: string;
  signalUrl?: string;
  user?: Konn3ctUser;
}
