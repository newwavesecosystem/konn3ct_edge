import { Router, Request, Response } from 'express';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import { db } from '../db';
import { redis } from '../redis';
import { logger } from '../logger';
import { requireAuth } from '../middleware/auth';
import { roomTranscripts, rooms } from '../signaling/server';
import { synthesizeSpeechMp3 } from '../services/ttsService';

export const aiRouter = Router();

aiRouter.use(requireAuth);

// --- Live Voice Interpretation TTS (Binary audio/mpeg) ---
aiRouter.post('/tts', async (req: Request, res: Response) => {
  try {
    const { text, targetLanguage, speakerId } = req.body || {};
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Missing text for speech synthesis' });
    }

    const audioBuffer = await synthesizeSpeechMp3(
      text,
      typeof targetLanguage === 'string' ? targetLanguage : 'en',
      typeof speakerId === 'string' ? speakerId : undefined
    );

    if (!audioBuffer) {
      return res.status(502).json({ error: 'Speech synthesis unavailable' });
    }

    const isWav =
      audioBuffer.length >= 4 && audioBuffer.subarray(0, 4).toString('ascii') === 'RIFF';
    res.setHeader('Content-Type', isWav ? 'audio/wav' : 'audio/mpeg');
    res.setHeader('Content-Length', String(audioBuffer.length));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(audioBuffer);
  } catch (error: any) {
    logger.error(`Error synthesizing speech in /api/ai/tts: ${error?.message || error}`);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// --- 1. Get Transcription ---
aiRouter.get('/transcription/:roomId', async (req: Request, res: Response) => {
  try {
    const roomId = req.params.roomId as string;
    const userId = req.user!.userId;

    // Verify room access
    const room = await db.room.findUnique({
      where: { id: roomId },
      include: { team: { include: { members: true } } }
    });

    if (!room) return res.status(404).json({ error: 'Room not found' });
    
    if (room.aiFeaturesEnabled === false) {
      logger.info(`ai_disabled_for_room: room ${roomId}`);
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    let hasAccess = room.ownerId === userId;
    if (!hasAccess && room.team) {
      hasAccess = room.team.members.some((m: any) => m.userId === userId);
    }
    if (!hasAccess) return res.status(403).json({ error: 'Forbidden' });

    const transcriptions = await db.transcription.findMany({
      where: { roomId },
      orderBy: { createdAt: 'asc' }
    });

    res.status(200).json(transcriptions);
  } catch (error) {
    logger.error('Error fetching transcription', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- 2. Get All AI Summaries (Past Meetings) ---
aiRouter.get('/summaries', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    
    // Find all rooms the user owns or is a team member of
    const rooms = await db.room.findMany({
      where: {
        OR: [
          { ownerId: userId },
          { team: { members: { some: { userId } } } }
        ],
        aiFeaturesEnabled: true
      },
      select: { id: true, name: true, slug: true }
    });
    
    const roomIds = rooms.map((r: any) => r.id);
    
    // Fetch all summaries for those rooms
    const summaries = await db.meetingSummary.findMany({
      where: { roomId: { in: roomIds } },
      orderBy: { createdAt: 'desc' }
    });
    
    // Attach room details
    const pastMeetings = summaries.map((s: any) => {
      const room = rooms.find((r: any) => r.id === s.roomId);
      return {
        ...s,
        roomName: room?.name || 'Unknown Room',
        roomSlug: room?.slug || ''
      };
    });
    
    res.status(200).json(pastMeetings);
  } catch (error) {
    logger.error('Error fetching summaries', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- 3. Generate/Get AI Summary ---
aiRouter.post('/summary/:roomId', async (req: Request, res: Response) => {
  try {
    if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
      return res.status(503).json({ error: 'AI summarisation is not configured on this server.' });
    }

    const roomId = req.params.roomId as string;
    const userId = req.user!.userId;

    // Verify ownership (only owners/admins should generate expensive AI summaries)
    const room = await db.room.findUnique({ where: { id: roomId } });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    
    if (room.aiFeaturesEnabled === false) {
      logger.info(`ai_disabled_for_room: room ${roomId}`);
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }
    const roomWithTeam = await db.room.findUnique({
      where: { id: roomId },
      include: { team: { include: { members: true } } }
    });
    let hasAccess = room.ownerId === userId;
    if (!hasAccess && roomWithTeam?.team) {
      hasAccess = roomWithTeam.team.members.some((m: any) => m.userId === userId && ['owner', 'admin'].includes(m.role));
    }
    if (!hasAccess) return res.status(403).json({ error: 'Forbidden. Only room owners and team admins can generate AI summaries.' });

    // Fetch all transcriptions for this room
    const transcriptions = await db.transcription.findMany({ 
      where: { roomId },
      orderBy: { createdAt: 'asc' }
    });
    
    if (transcriptions.length === 0) {
      return res.status(400).json({ error: 'No transcriptions found to summarize.' });
    }

    const fullText = transcriptions.map((t: { content: string }) => t.content).join('\n');

    const { generateMeetingSummaryData } = require('../ai/summarizer');
    const { summary: summaryText, actionItems, minutes, highlights } = await generateMeetingSummaryData(fullText);

    if (summaryText === "Summary could not be generated.") {
      return res.status(502).json({ error: 'AI processing failed' });
    }

    const latestTranscription = transcriptions[transcriptions.length - 1];
    const existingSummary = latestTranscription?.meetingInstanceId
      ? await db.meetingSummary.findUnique({ where: { meetingInstanceId: latestTranscription.meetingInstanceId } })
      : await db.meetingSummary.findFirst({ where: { roomId }, orderBy: { createdAt: 'desc' } });

    const summary = existingSummary
      ? await db.meetingSummary.update({
          where: { id: existingSummary.id },
          data: {
            actionItems,
            summary: summaryText,
            minutes: minutes || null,
            highlights,
            title: existingSummary.title || room.name,
          }
        })
      : await db.meetingSummary.create({
          data: {
            roomId,
            meetingInstanceId: latestTranscription?.meetingInstanceId || null,
            externalMeetingId: latestTranscription?.externalMeetingId || null,
            title: room.name,
            actionItems,
            summary: summaryText,
            minutes: minutes || null,
            highlights,
            endedAt: new Date(),
          }
        });

    logger.info(`AI Summary generated for room ${roomId}`);
    res.status(200).json(summary);
  } catch (error) {
    logger.error('Error generating AI summary', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- 4. Live Konn3ct AI Chat ---
aiRouter.post('/chat/:roomSlug', async (req: Request, res: Response) => {
  try {
    const { question, userName } = req.body;
    const roomSlugOrId = req.params.roomSlug as string;
    const userId = req.user!.userId;

    if (!question) {
      return res.status(400).json({ error: "Missing question" });
    }

    if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Neither OpenAI nor Gemini API Key is configured on the server." });
    }

    // Verify room access (try by ID first, then fallback to slug)
    let room = await db.room.findUnique({
      where: { id: roomSlugOrId },
      include: { 
        team: { include: { members: true } },
        owner: { select: { name: true } }
      }
    });

    if (!room) {
      room = await db.room.findUnique({
        where: { slug: roomSlugOrId },
        include: { 
          team: { include: { members: true } },
          owner: { select: { name: true } }
        }
      });
    }

    if (!room) return res.status(404).json({ error: 'Room not found' });
    
    if (room.aiFeaturesEnabled === false) {
      logger.info(`ai_disabled_for_room: room ${roomSlugOrId}`);
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    const roomId = room.id;

    let hasAccess = room.ownerId === userId;
    if (!hasAccess && room.team) {
      hasAccess = room.team.members.some((m: any) => m.userId === userId);
    }
    if (!hasAccess && ((req.user as any).roomId === roomId || (req.user as any).roomId === room.slug)) {
      hasAccess = true;
    }
    if (!hasAccess) return res.status(403).json({ error: 'Forbidden' });

    // Fetch live transcript from memory + Redis (so multi-pod signaling servers always see the full transcript)
    let transcripts = [...(roomTranscripts.get(roomId) || roomTranscripts.get(room.slug) || [])];
    try {
      const rawRedis = await redis.lrange(`room:${roomId}:transcripts`, 0, -1).catch(() => [] as string[]);
      if (rawRedis && rawRedis.length > 0) {
        const parsedRedis = rawRedis
          .map((item: string) => {
            try { return JSON.parse(item); } catch { return null; }
          })
          .filter(Boolean);
        if (parsedRedis.length > transcripts.length) {
          transcripts = parsedRedis;
        }
      }
    } catch {
      // Ignore Redis read error and use in-memory transcripts
    }

    const transcriptText = transcripts
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(t => `[${new Date(t.timestamp).toLocaleTimeString()}] ${t.name}: ${t.text}`)
      .join('\n');

    const roomClients = rooms.get(roomId);
    const activeAttendeesCount = roomClients ? roomClients.size : 0;
    const hostName = (room.owner as any)?.name || 'Unknown Host';
    const requesterName = userName || 'Unknown Participant';

    const systemPrompt = `You are Konn3ct AI, a helpful, polite, and intelligent in-meeting assistant. 
Your job is to answer the user's question based strictly on the provided meeting transcript and meeting metadata.
If the answer is not in the transcript or metadata, politely say that you don't have that information.
If the transcript is completely empty, politely inform the user that nobody has spoken yet or transcription just started.
Keep your answers clear and well-structured, formatting them with markdown (bullet points, bold text).

IMPORTANT RULES FOR "HAS MY NAME BEEN MENTIONED?" OR SELF-REFERENCE QUESTIONS:
- The user asking you this question is named: "${requesterName}" (also check for their first name or last name in spoken dialogue).
- Do NOT count transcript lines where "${requesterName}" is simply the speaker label prefix (i.e. "[time] ${requesterName}: ...") as someone mentioning their name.
- Look for places where OTHER participants mentioned "${requesterName}" (or their first/last name) in spoken text, or directly addressed/assigned something to them.
- If their name WAS mentioned by others, you MUST explain:
  1. **Who** mentioned them (and the time),
  2. **What their name was mentioned for** (the specific topic, question asked, feedback, or action item/task assigned), and
  3. A brief quote or summary of what was said.
- If nobody else has mentioned their name in the spoken dialogue yet, clearly state that no other participant has mentioned their name so far (and optionally note if they themselves have spoken in the meeting).

Meeting Metadata:
- The Host (owner) of this meeting is: ${hostName}.
- Current active attendees in the room: ${activeAttendeesCount}.
- The user asking you this question is named: ${requesterName}. If the user asks about "me" or "my name", they are referring to ${requesterName}.

Here is the meeting transcript so far:
---
${transcriptText || "[No transcript available yet. The meeting just started or nobody has spoken.]"}
---`;

    let answer: string | undefined;

    // 1. Try OpenAI first
    if (process.env.OPENAI_API_KEY) {
      try {
        const openai = new OpenAI({
          apiKey: process.env.OPENAI_API_KEY,
          timeout: 8000,
          maxRetries: 0,
        });

        const response = await openai.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: question },
          ],
          temperature: 0.2,
        });

        answer = response.choices[0]?.message?.content?.trim();
      } catch (openaiErr: any) {
        logger.warn(`[Konn3ct AI] OpenAI failed (${openaiErr?.status || ''} ${openaiErr?.code || openaiErr?.message}), falling back to Gemini`);
      }
    }

    // 2. Fallback to Google Gemini (gemini-2.5-flash)
    if (!answer && process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
        const geminiRes = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: `${systemPrompt}\n\nUser Question: ${question}`,
        });
        answer = geminiRes.text?.trim();
      } catch (geminiErr: any) {
        logger.error(`[Konn3ct AI] Gemini fallback failed: ${geminiErr?.message || geminiErr}`);
      }
    }

    // 3. Deterministic heuristic fallback if both LLM providers are unavailable/quota-exhausted
    if (!answer) {
      if (transcripts.length === 0) {
        answer = "Nobody has spoken yet or live transcription just started, so there is no meeting transcript to analyze yet.";
      } else {
        const qLower = question.toLowerCase();
        if (qLower.includes("name") && qLower.includes("mention")) {
          const firstName = requesterName.split(/\s+/)[0]?.toLowerCase() || '';
          const mentions = transcripts.filter(
            t => t.name !== requesterName && firstName.length >= 2 && t.text.toLowerCase().includes(firstName)
          );
          answer = mentions.length > 0
            ? `Yes, **${requesterName}** was mentioned ${mentions.length} time(s):\n` +
              mentions.slice(-5).map(m => `- **${m.name}**: "${m.text}"`).join('\n')
            : `No, **${requesterName}** has not been mentioned in the transcript so far.`;
        } else {
          const recent = transcripts.slice(-12);
          const speakers = Array.from(new Set(transcripts.map(t => t.name)));
          answer =
            `### Meeting Highlights So Far\n` +
            `- **Active Speakers:** ${speakers.join(', ')}\n` +
            `- **Recent Discussion:**\n` +
            recent.map(t => `  - **${t.name}**: ${t.text}`).join('\n');
        }
      }
    }

    res.status(200).json({ answer });
  } catch (error: any) {
    logger.error(`Konn3ct AI error: ${error?.message || error}`);
    res.status(500).json({ error: "Failed to generate AI response" });
  }
});

aiRouter.get('/summary/:roomId', async (req: Request, res: Response) => {
  try {
    const roomId = req.params.roomId as string;
    const userId = req.user!.userId;

    // Verify access
    const room = await db.room.findUnique({
      where: { id: roomId },
      include: { team: { include: { members: true } } }
    });

    if (!room) return res.status(404).json({ error: 'Room not found' });
    
    if (room.aiFeaturesEnabled === false) {
      logger.info(`ai_disabled_for_room: room ${roomId}`);
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    let hasAccess = room.ownerId === userId;
    if (!hasAccess && room.team) {
      hasAccess = room.team.members.some((m: any) => m.userId === userId);
    }
    if (!hasAccess) return res.status(403).json({ error: 'Forbidden' });

    const summary = await db.meetingSummary.findFirst({
      where: { roomId },
      orderBy: { createdAt: 'desc' }
    });

    if (!summary) {
      return res.status(404).json({ error: 'No summary generated yet.' });
    }

    res.status(200).json(summary);
  } catch (error) {
    logger.error('Error fetching AI summary', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});
