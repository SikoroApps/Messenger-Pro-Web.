import { GoogleGenAI, Type } from '@google/genai';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isAiConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export async function runAiTextTask(params: {
  mode: 'chat' | 'draft' | 'rewrite' | 'grammar' | 'translate' | 'summarize' | 'accessibility';
  input: string;
  targetLanguage?: string;
  tone?: string;
  contextMessages?: string[];
}): Promise<{ text: string; model: string }> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }

  const systemMap: Record<typeof params.mode, string> = {
    chat: 'You are Messenger Pro AI Assistant. Be concise, accurate, and practical for workplace and personal messaging.',
    draft: `Draft a clear, natural message based on the user's intent. Tone: ${params.tone || 'professional'}. Return only the ready-to-send message.`,
    rewrite: `Rewrite the following message to be ${params.tone || 'clear and concise'} while preserving meaning. Return only the rewritten message.`,
    grammar: 'Correct grammar, spelling, and punctuation in the following message without changing its voice. Return only the corrected message.',
    translate: `Translate the following text accurately into ${params.targetLanguage || 'Spanish'}. Return only the translation.`,
    summarize: 'Summarize the following conversation concisely with key decisions and open follow-ups.',
    accessibility: 'Generate a concise, clear screen-reader accessible description of the provided message or media caption.',
  };

  const contextBlock =
    params.contextMessages && params.contextMessages.length > 0
      ? `Recent conversation context:\n${params.contextMessages.join('\n')}\n\nRequest:\n`
      : '';

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `${contextBlock}${params.input}`,
    config: {
      systemInstruction: systemMap[params.mode],
    },
  });

  return {
    text: (response.text ?? '').trim(),
    model: 'gemini-4-hydrogen',
  };
}

export async function generateSmartReplies(messages: string[]): Promise<string[]> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Conversation:\n${messages.slice(-6).join('\n')}\n\nProvide 3 short, natural reply options.`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '[]').trim()) as unknown;
  return Array.isArray(parsed) ? parsed.slice(0, 3).map(String) : [];
}

export async function extractTasksFromConversation(messages: string[]): Promise<Array<{ title: string; dueHint: string }>> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Extract actionable follow-up tasks from this chat transcript:\n${messages.join('\n')}`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            dueHint: { type: Type.STRING },
          },
          required: ['title', 'dueHint'],
        },
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '[]').trim()) as unknown;
  return Array.isArray(parsed) ? (parsed as Array<{ title: string; dueHint: string }>) : [];
}

export async function analyzeModerationRisk(text: string): Promise<{
  flagged: boolean;
  category: string;
  confidence: number;
  rationale: string;
}> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Evaluate this user message for spam, phishing, or abuse:\n"${text}"`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          flagged: { type: Type.BOOLEAN },
          category: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          rationale: { type: Type.STRING },
        },
        required: ['flagged', 'category', 'confidence', 'rationale'],
      },
    },
  });

  return JSON.parse((response.text ?? '{}').trim()) as {
    flagged: boolean;
    category: string;
    confidence: number;
    rationale: string;
  };
}
