// supabase/functions/gemini-proxy/fallback.ts
//
// Pure Web Standard helpers for PanDev text/JSON fallback in `gemini-proxy`.
// Strictly skips any payload containing `inlineData` / binary media parts.

export const DEFAULT_PANDEV_API_BASE = 'https://llmrouter.boyemma.com/v1';
export const PANDEV_MODEL = 'auto';

const TRANSIENT_UPSTREAM_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const BINARY_PART_KEYS = new Set([
  'inlineData',
  'inline_data',
  'fileData',
  'file_data',
]);

export interface PanDevMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface PanDevFallbackOptions {
  apiKey: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

export function isTransientUpstreamStatus(status: number): boolean {
  return TRANSIENT_UPSTREAM_STATUSES.has(status);
}

/**
 * Returns true if the Gemini REST payload contains any `inlineData` or
 * file/media part. Such payloads MUST NEVER be sent to PanDev.
 */
export function hasInlineData(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }

  if (Array.isArray(value)) {
    return value.some((item) => hasInlineData(item));
  }

  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if (BINARY_PART_KEYS.has(key) && child != null) {
      return true;
    }
    if (child && typeof child === 'object' && hasInlineData(child)) {
      return true;
    }
  }

  return false;
}

function extractTextFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) {
    return '';
  }

  const segments: string[] = [];
  for (const part of parts) {
    if (
      part &&
      typeof part === 'object' &&
      typeof (part as { text?: unknown }).text === 'string'
    ) {
      const text = (part as { text: string }).text;
      if (text.length > 0) {
        segments.push(text);
      }
    }
  }
  return segments.join('\n');
}

/**
 * Converts a text-only Gemini REST `generateContent` payload into OpenAI-style
 * chat messages suitable for PanDev `/chat/completions`.
 */
export function geminiPayloadToPanDevMessages(
  payload: Record<string, unknown>,
): PanDevMessage[] {
  const messages: PanDevMessage[] = [];

  const systemInstruction = (payload.systemInstruction ??
    payload.system_instruction) as { parts?: unknown } | undefined;
  if (systemInstruction && typeof systemInstruction === 'object') {
    const sysText = extractTextFromParts(systemInstruction.parts).trim();
    if (sysText.length > 0) {
      messages.push({ role: 'system', content: sysText });
    }
  }

  const contents = payload.contents;
  if (Array.isArray(contents)) {
    for (const item of contents) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as { role?: unknown; parts?: unknown };
      const text = extractTextFromParts(entry.parts).trim();
      if (text.length === 0) continue;

      const rawRole = typeof entry.role === 'string' ? entry.role : 'user';
      const role: PanDevMessage['role'] =
        rawRole === 'model' || rawRole === 'assistant'
          ? 'assistant'
          : rawRole === 'system'
            ? 'system'
            : 'user';

      messages.push({ role, content: text });
    }
  }

  return messages;
}

export function buildPanDevCompletionsUrl(apiBase?: string): string {
  const normalizedBase = (apiBase?.trim() || DEFAULT_PANDEV_API_BASE).replace(
    /\/+$/,
    '',
  );
  return `${normalizedBase}/chat/completions`;
}

/**
 * Calls PanDev `/chat/completions` as a text/JSON fallback and returns
 * `choices[0].message.content`, or `null` when skipped (e.g. `inlineData`)
 * or unavailable.
 */
export async function callPanDevFallback(
  payload: Record<string, unknown>,
  options: PanDevFallbackOptions,
): Promise<string | null> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    return null;
  }

  // Strictly skip image / binary analysis requests.
  if (hasInlineData(payload)) {
    return null;
  }

  const messages = geminiPayloadToPanDevMessages(payload);
  if (messages.length === 0) {
    return null;
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = buildPanDevCompletionsUrl(options.apiBase);

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: PANDEV_MODEL,
        messages,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return null;
    }

    return content;
  } catch {
    return null;
  }
}

/**
 * Wraps a PanDev text response into the Gemini `generateContent` JSON or SSE
 * response shape expected by `CloudGemmaDatasource`.
 */
export function buildGeminiFallbackResponse(
  content: string,
  stream: boolean,
  corsHeaders: Record<string, string>,
): Response {
  const geminiBody = {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text: content }],
        },
        finishReason: 'STOP',
      },
    ],
  };

  if (stream) {
    return new Response(`data: ${JSON.stringify(geminiBody)}\n\n`, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
    });
  }

  return new Response(JSON.stringify(geminiBody), {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}
