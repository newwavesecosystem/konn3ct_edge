import { describe, it, expect } from 'vitest';
import { SessionDataTracker, formatMB } from '../session-data-tracker';

describe('STD-RTC v1.2 SessionDataTracker (RTC12-DATA)', () => {
  it('accumulates audio and video upload/download bytes monotonically across samples', () => {
    const tracker = new SessionDataTracker();
    const MB = 1024 * 1024;

    tracker.ingestReports([
      { id: 'out-a', direction: 'outbound', kind: 'audio', bytes: 0.5 * MB },
      { id: 'out-v', direction: 'outbound', kind: 'video', bytes: 1.5 * MB },
      { id: 'in-a', direction: 'inbound', kind: 'audio', bytes: 1.0 * MB },
      { id: 'in-v', direction: 'inbound', kind: 'video', bytes: 3.0 * MB },
    ]);

    const snap = tracker.ingestReports([
      { id: 'out-a', direction: 'outbound', kind: 'audio', bytes: 1.0 * MB },
      { id: 'out-v', direction: 'outbound', kind: 'video', bytes: 2.5 * MB },
      { id: 'in-a', direction: 'inbound', kind: 'audio', bytes: 1.5 * MB },
      { id: 'in-v', direction: 'inbound', kind: 'video', bytes: 5.0 * MB },
    ]);

    expect(snap.uploadMB).toBe(3.5);
    expect(snap.downloadMB).toBe(6.5);
    expect(snap.totalMB).toBe(10);
    expect(snap.audioMB).toBe(2.5);
    expect(snap.videoMB).toBe(7.5);
  });

  it('survives transport recreation counter resets without losing prior accumulated bytes', () => {
    const tracker = new SessionDataTracker();
    const MB = 1024 * 1024;

    tracker.ingestReports([
      { id: 'out-v', direction: 'outbound', kind: 'video', bytes: 4 * MB },
    ]);

    // Transport recreated: counter resets to 1 MB
    const snap = tracker.ingestReports([
      { id: 'out-v', direction: 'outbound', kind: 'video', bytes: 1 * MB },
    ]);

    expect(snap.uploadMB).toBe(5);
    expect(formatMB(snap.uploadMB)).toBe('5.00 MB');
  });
});
