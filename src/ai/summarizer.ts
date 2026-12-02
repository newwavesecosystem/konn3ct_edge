import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import { logger } from '../logger';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || 'dummy_key',
});

export interface MeetingSummaryData {
  summary: string;
  actionItems: string;
  minutes: string;
  highlights: string[];
}

function parseInsightsPayload(rawText: string): {
  summary?: string;
  actionItems: string[];
  minutes: string;
  highlights: string[];
} {
  const cleanedText = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
  const parsed = JSON.parse(cleanedText);
  const summary = typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : undefined;
  const actionItems = Array.isArray(parsed.actionItems)
    ? parsed.actionItems.map((item: unknown) => String(item).trim()).filter(Boolean)
    : [];
  const minutes = typeof parsed.minutes === 'string' && parsed.minutes.trim() ? parsed.minutes.trim() : '';
  const highlights = Array.isArray(parsed.highlights)
    ? parsed.highlights.map((item: unknown) => String(item).trim()).filter(Boolean)
    : [];
  return { summary, actionItems, minutes, highlights };
}

export async function generateMeetingSummaryData(fullText: string): Promise<MeetingSummaryData> {
  const MAX_TRANSCRIPT_CHARS = 30000;
  const truncatedText = fullText.length > MAX_TRANSCRIPT_CHARS
    ? fullText.substring(0, MAX_TRANSCRIPT_CHARS) + '\n[Transcript truncated for summarisation]'
    : fullText;

  let summary = "Summary could not be generated.";
  let actionItems = "[]";
  let minutes = "";
  let highlights: string[] = [];

  const systemInstruction = `You are an AI Meeting Assistant. Read the following meeting transcript and produce:
1. "minutes": Formal Minutes of Meeting formatted in markdown with headings:
   ### Attendees
   ### Agenda & Discussion Notes
   ### Decisions Made
   ### Next Steps
2. "highlights": A JSON array of 3 to 7 concise, high-signal takeaway strings capturing the most notable moments, outcomes, or announcements.
3. "summary": An executive meeting summary formatted in markdown using these headings:
   ### Key Discussion Points
   ### Decisions Made
   ### Action Items (with Owners)
4. "actionItems": A JSON array of string action points, each clearly stating the task, owner (if mentioned), and deadline (if mentioned).

Please format your response STRICTLY as a valid JSON object with exactly four fields:
{
  "minutes": "string",
  "highlights": ["string"],
  "summary": "string",
  "actionItems": ["string"]
}

Ensure all sections are detailed, accurate to the transcript, and capture specific names, owners, and decisions.`;

  // Try OpenAI first
  if (process.env.OPENAI_API_KEY) {
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: systemInstruction,
          },
          {
            role: "user",
            content: truncatedText,
          },
        ],
        temperature: 0.3,
      });

      const aiResponse = response.choices[0]?.message?.content?.trim();
      if (aiResponse) {
        const parsed = parseInsightsPayload(aiResponse);
        summary = parsed.summary || summary;
        actionItems = JSON.stringify(parsed.actionItems);
        minutes = parsed.minutes;
        highlights = parsed.highlights;
        logger.info("Summary, minutes, and highlights generated successfully via OpenAI.");
        return { summary, actionItems, minutes, highlights };
      }
    } catch (e) {
      logger.error('OpenAI summarization failed, falling back to Gemini', e);
    }
  }

  // Fallback to Gemini
  if (process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const prompt = `${systemInstruction}

      Transcript:
      ${truncatedText}`;

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt
      });

      if (response.text) {
        const parsed = parseInsightsPayload(response.text);
        summary = parsed.summary || summary;
        actionItems = JSON.stringify(parsed.actionItems);
        minutes = parsed.minutes;
        highlights = parsed.highlights;
        logger.info("Summary, minutes, and highlights generated successfully via Gemini.");
        return { summary, actionItems, minutes, highlights };
      }
    } catch (e) {
      logger.error('Gemini summarization failed', e);
    }
  }

  // If both fail or are unconfigured, return the default failure state.
  return { summary, actionItems, minutes, highlights };
}

export interface CatchUpTranscriptEntry {
  userId?: string;
  name: string;
  text: string;
  timestamp: number;
}

export interface CatchUpSummaryResult {
  bullets: string[];
  mentionedYou: boolean;
  mentionSnippets: string[];
  utteranceCount: number;
  awayDurationSec: number;
}

export async function generateCatchUpSummary(
  entries: CatchUpTranscriptEntry[],
  userName: string,
  awayDurationSec: number
): Promise<CatchUpSummaryResult> {
  const validEntries = entries.filter(e => e && typeof e.text === 'string' && e.text.trim().length > 0);
  const cleanUserName = (userName || '').trim();
  const nameTokens = cleanUserName
    .toLowerCase()
    .split(/\s+/)
    .filter(t => t.length >= 3 && t !== 'guest' && t !== 'user');

  const mentionSnippets: string[] = [];
  for (const entry of validEntries) {
    const lowerText = entry.text.toLowerCase();
    if (nameTokens.length > 0 && nameTokens.some(token => lowerText.includes(token))) {
      mentionSnippets.push(`${entry.name}: "${entry.text.trim()}"`);
    }
  }
  const mentionedYou = mentionSnippets.length > 0;

  if (validEntries.length === 0) {
    return {
      bullets: ['No spoken discussion occurred while your connection was degraded.'],
      mentionedYou: false,
      mentionSnippets: [],
      utteranceCount: 0,
      awayDurationSec,
    };
  }

  const formattedTranscript = validEntries
    .slice(-80)
    .map(t => `[${new Date(t.timestamp).toLocaleTimeString()}] ${t.name}: ${t.text}`)
    .join('\n');

  if (process.env.OPENAI_API_KEY) {
    try {
      const response = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: `You are a concise AI Meeting Catch-Up Assistant. A participant named "${cleanUserName || 'Participant'}" had a poor connection for ${awayDurationSec} seconds. Summarize what was discussed during this brief window into 2 to 4 short, high-signal bullet points. Return STRICTLY a JSON object: { "bullets": ["point 1", "point 2"] }.`,
          },
          {
            role: 'user',
            content: formattedTranscript,
          },
        ],
        temperature: 0.2,
      });

      const aiResponse = response.choices[0]?.message?.content?.trim();
      if (aiResponse) {
        const cleaned = aiResponse.replace(/```json/g, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed.bullets) && parsed.bullets.length > 0) {
          return {
            bullets: parsed.bullets.slice(0, 4).map((b: any) => String(b)),
            mentionedYou,
            mentionSnippets: mentionSnippets.slice(0, 3),
            utteranceCount: validEntries.length,
            awayDurationSec,
          };
        }
      }
    } catch (e) {
      logger.warn('OpenAI catch-up summary fallback to Gemini/extractive', e);
    }
  }

  if (process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const prompt = `A participant named "${cleanUserName || 'Participant'}" had a poor connection for ${awayDurationSec} seconds. Summarize what was discussed in 2 to 4 short bullet points. Return STRICTLY a JSON object: { "bullets": ["point 1", "point 2"] }.\n\nTranscript:\n${formattedTranscript}`;
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
      });
      if (response.text) {
        const cleaned = response.text.replace(/```json/g, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed.bullets) && parsed.bullets.length > 0) {
          return {
            bullets: parsed.bullets.slice(0, 4).map((b: any) => String(b)),
            mentionedYou,
            mentionSnippets: mentionSnippets.slice(0, 3),
            utteranceCount: validEntries.length,
            awayDurationSec,
          };
        }
      }
    } catch (e) {
      logger.warn('Gemini catch-up summary fallback to extractive', e);
    }
  }

  // Deterministic extractive fallback so catch-up works even without external LLM keys
  const speakers = Array.from(new Set(validEntries.map(e => e.name)));
  const recentHighlights = validEntries
    .slice(-3)
    .map(e => `${e.name}: "${e.text.length > 110 ? e.text.slice(0, 107) + '...' : e.text}"`);

  const bullets = [
    `${speakers.join(', ')} spoke (${validEntries.length} statement${validEntries.length === 1 ? '' : 's'} while your link was weak).`,
    ...recentHighlights,
  ].slice(0, 4);

  return {
    bullets,
    mentionedYou,
    mentionSnippets: mentionSnippets.slice(0, 3),
    utteranceCount: validEntries.length,
    awayDurationSec,
  };
}
