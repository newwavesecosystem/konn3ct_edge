import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateCatchUpSummary, generateMeetingSummaryData, CatchUpTranscriptEntry } from '../../src/ai/summarizer';

vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('AI Summarizer & While-You-Were-Out Catch-Up Summary', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('generateCatchUpSummary', () => {
    it('returns a clean empty-state summary when no spoken discussion occurred', async () => {
      const result = await generateCatchUpSummary([], 'Alice Johnson', 45);

      expect(result.utteranceCount).toBe(0);
      expect(result.mentionedYou).toBe(false);
      expect(result.mentionSnippets).toEqual([]);
      expect(result.awayDurationSec).toBe(45);
      expect(result.bullets).toEqual([
        'No spoken discussion occurred while your connection was degraded.',
      ]);
    });

    it('detects direct name mentions (case-insensitive) and returns mention snippets', async () => {
      const entries: CatchUpTranscriptEntry[] = [
        { name: 'Bob Smith', text: 'Let us review the Q3 budget numbers first.', timestamp: Date.now() - 30000 },
        { name: 'Carol Danvers', text: 'Can Alice confirm if the engineering roadmap is approved?', timestamp: Date.now() - 20000 },
        { name: 'Dave', text: 'I think Johnson mentioned it yesterday.', timestamp: Date.now() - 10000 },
      ];

      const result = await generateCatchUpSummary(entries, 'Alice Johnson', 35);

      expect(result.mentionedYou).toBe(true);
      expect(result.mentionSnippets.length).toBe(2);
      expect(result.mentionSnippets[0]).toContain('Carol Danvers');
      expect(result.mentionSnippets[0]).toContain('Alice');
      expect(result.mentionSnippets[1]).toContain('Johnson');
      expect(result.utteranceCount).toBe(3);
    });

    it('ignores generic user names like Guest or User when checking mentions', async () => {
      const entries: CatchUpTranscriptEntry[] = [
        { name: 'Bob', text: 'We have a guest speaker joining the user research session.', timestamp: Date.now() - 15000 },
      ];

      const result = await generateCatchUpSummary(entries, 'Guest User', 20);
      expect(result.mentionedYou).toBe(false);
      expect(result.mentionSnippets).toEqual([]);
    });

    it('produces deterministic extractive bullets when LLM keys are not configured', async () => {
      const longText = 'A'.repeat(130);
      const entries: CatchUpTranscriptEntry[] = [
        { name: 'Host Sarah', text: 'We decided to launch the beta on Monday morning.', timestamp: Date.now() - 40000 },
        { name: 'Lead Eng', text: longText, timestamp: Date.now() - 20000 },
      ];

      const result = await generateCatchUpSummary(entries, 'Michael', 60);

      expect(result.bullets.length).toBeGreaterThanOrEqual(2);
      expect(result.bullets[0]).toContain('Host Sarah, Lead Eng spoke (2 statements while your link was weak).');
      expect(result.bullets[1]).toContain('Host Sarah: "We decided to launch the beta on Monday morning."');
      // Long text (>110 chars) is cleanly truncated with ellipsis
      expect(result.bullets[2]).toContain('...');
      expect(result.awayDurationSec).toBe(60);
    });
  });

  describe('generateMeetingSummaryData', () => {
    it('returns graceful fallback summary, empty actionItems, minutes, and highlights when API keys are unconfigured', async () => {
      const res = await generateMeetingSummaryData('Alice: Hello everyone.\nBob: Let us begin.');
      expect(res.summary).toBe('Summary could not be generated.');
      expect(res.actionItems).toBe('[]');
      expect(res.minutes).toBe('');
      expect(res.highlights).toEqual([]);
    });

    it('handles transcripts exceeding 30,000 characters without throwing', async () => {
      const hugeTranscript = 'Speaker: Discussion point.\n'.repeat(1500);
      expect(hugeTranscript.length).toBeGreaterThan(30000);

      const res = await generateMeetingSummaryData(hugeTranscript);
      expect(res).toHaveProperty('summary');
      expect(res).toHaveProperty('actionItems');
      expect(res).toHaveProperty('minutes');
      expect(res).toHaveProperty('highlights');
    });
  });
});
