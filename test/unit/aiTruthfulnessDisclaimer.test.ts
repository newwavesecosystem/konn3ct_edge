import { describe, it, expect } from 'vitest';
import {
  buildAiTruthfulnessDisclaimer,
  generateMeetingSummaryData,
} from '../../src/ai/summarizer';

describe('STD-RTC v1.2 AI Truthfulness Disclaimer (RTC12-SEC)', () => {
  it('returns complete with null disclaimer when transcript is intact', () => {
    const res = buildAiTruthfulnessDisclaimer(false, 0);
    expect(res.coverageStatus).toBe('complete');
    expect(res.disclaimer).toBeNull();
  });

  it('returns partial with explicit disclaimer when source intervals were missing', () => {
    const res = buildAiTruthfulnessDisclaimer(false, 2);
    expect(res.coverageStatus).toBe('partial');
    expect(res.disclaimer).toContain('2 audio or transcript interval(s) were missing');
  });

  it('flags truncated status and disclaimer on >30,000 char transcripts', async () => {
    const prevOpenAI = process.env.OPENAI_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      const longText = 'Speaker: Discussion point. '.repeat(1500);
      const result = await generateMeetingSummaryData(longText, {
        missingIntervals: [{ reason: 'deepgram_disconnect' }],
      });

      expect(result.truncated).toBe(true);
      expect(result.missingIntervalCount).toBe(1);
      expect(result.coverageStatus).toBe('partial');
      expect(result.disclaimer).toBeTruthy();
    } finally {
      if (prevOpenAI) process.env.OPENAI_API_KEY = prevOpenAI;
      if (prevGemini) process.env.GEMINI_API_KEY = prevGemini;
    }
  });
});
