import { MediasoupService } from '../../webrtc/MediasoupService';
import { useMeetingStore } from '../../store/useMeetingStore';
import { Konn3ctEngineOptions } from '../types';

/**
 * Konn3ctEngine - Headless SDK facade for managing Konn3ct meeting lifecycle and media streams.
 */
export class Konn3ctEngine {
  private service: MediasoupService | null = null;
  private isConnecting = false;

  constructor(private options: Konn3ctEngineOptions) {
    this.service = new MediasoupService(options.roomId);
    if (options.user?.name) {
      this.service.displayName = options.user.name;
    }
  }

  /**
   * Connect to the Konn3ct signal server and initialize media transports.
   */
  public async connect(): Promise<string> {
    if (!this.service) {
      throw new Error('Konn3ctEngine instance has been destroyed.');
    }
    if (this.isConnecting) {
      return 'connecting';
    }
    this.isConnecting = true;
    try {
      const result = await this.service.connect(
        this.options.meetingToken,
        this.options.signalUrl,
        this.options.user?.name
      );
      return result;
    } finally {
      this.isConnecting = false;
    }
  }

  /**
   * Leave the active meeting session and disconnect media transports.
   */
  public leave(): void {
    if (this.service) {
      try {
        this.service.sendLeaveMeeting();
        this.service.disconnect();
      } catch (err) {
        console.warn('[Konn3ctEngine] Error leaving meeting:', err);
      } finally {
        this.service = null;
      }
    }
  }

  /**
   * Access the underlying MediasoupService instance for advanced operations.
   */
  public getService(): MediasoupService | null {
    return this.service;
  }

  /**
   * Access the Zustand meeting store for reactive state subscriptions.
   */
  public getStore() {
    return useMeetingStore;
  }
}
