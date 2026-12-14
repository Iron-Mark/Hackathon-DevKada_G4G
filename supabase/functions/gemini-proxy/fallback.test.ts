import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  DEFAULT_PANDEV_API_BASE,
  PANDEV_MODEL,
  buildGeminiFallbackResponse,
  callPanDevFallback,
  geminiPayloadToPanDevMessages,
  hasInlineData,
  isTransientUpstreamStatus,
} from './fallback.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('hasInlineData detects inlineData, inline_data, fileData, and ignores text-only payloads', () => {
  assert.equal(
    hasInlineData({
      systemInstruction: { parts: [{ text: 'You are Butty.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
    }),
    false,
  );

  assert.equal(
    hasInlineData({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
            { text: 'Evaluate this drawing.' },
          ],
        },
      ],
    }),
    true,
  );

  assert.equal(
    hasInlineData({
      contents: [
        {
          role: 'user',
          parts: [{ inline_data: { mime_type: 'image/jpeg', data: 'abc' } }],
        },
      ],
    }),
    true,
  );

  assert.equal(
    hasInlineData({
      contents: [
        {
          role: 'user',
          parts: [{ fileData: { fileUri: 'gs://bucket/file.png' } }],
        },
      ],
    }),
    true,
  );
});

test('geminiPayloadToPanDevMessages maps systemInstruction and user/model turns', () => {
  const messages = geminiPayloadToPanDevMessages({
    systemInstruction: { parts: [{ text: 'Baybayin tutor' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Ano ang bahay?' }] },
      { role: 'model', parts: [{ text: 'Bahay means house.' }] },
      { role: 'user', parts: [{ text: 'Salamat!' }] },
    ],
  });

  assert.deepEqual(messages, [
    { role: 'system', content: 'Baybayin tutor' },
    { role: 'user', content: 'Ano ang bahay?' },
    { role: 'assistant', content: 'Bahay means house.' },
    { role: 'user', content: 'Salamat!' },
  ]);
});

test('callPanDevFallback strictly skips inlineData payloads without making any network call', async () => {
  let called = false;
  const result = await callPanDevFallback(
    {
      systemInstruction: { parts: [{ text: 'Identify Baybayin' }] },
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/png', data: 'base64data' } },
            { text: 'Evaluate this drawing.' },
          ],
        },
      ],
    },
    {
      apiKey: 'pandev-synthetic-key',
      fetchImpl: async () => {
        called = true;
        throw new Error('PanDev must never be called for inlineData payloads');
      },
    },
  );

  assert.equal(result, null);
  assert.equal(called, false);
});

test('callPanDevFallback sends strict PanDev request and reads choices[0].message.content only', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  const result = await callPanDevFallback(
    {
      systemInstruction: { parts: [{ text: 'You are Butty.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Generate a challenge' }] }],
    },
    {
      apiKey: 'pandev-synthetic-key',
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '{"type":"translateWord","prompt":"Translate","answer":"bahay"}',
                  reasoning_content: 'hidden thinking must be ignored',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  assert.equal(
    result,
    '{"type":"translateWord","prompt":"Translate","answer":"bahay"}',
  );
  assert.equal(capturedUrl, `${DEFAULT_PANDEV_API_BASE}/chat/completions`);
  assert.equal(capturedInit?.method, 'POST');

  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer pandev-synthetic-key');

  const body = JSON.parse(String(capturedInit?.body));
  assert.equal(body.model, PANDEV_MODEL);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'You are Butty.' },
    { role: 'user', content: 'Generate a challenge' },
  ]);
});

test('callPanDevFallback respects PANDEV_API_BASE override and ignores reasoning-only replies', async () => {
  let capturedUrl = '';
  const result = await callPanDevFallback(
    {
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
    },
    {
      apiKey: 'pandev-synthetic-key',
      apiBase: 'https://custom-pandev.example.invalid/v1/',
      fetchImpl: async (input) => {
        capturedUrl = String(input);
        return new Response(
          JSON.stringify({
            choices: [{ message: { reasoning_content: 'only thinking' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  assert.equal(
    capturedUrl,
    'https://custom-pandev.example.invalid/v1/chat/completions',
  );
  assert.equal(result, null);
});

test('buildGeminiFallbackResponse wraps JSON and SSE responses matching CloudGemmaDatasource contract', async () => {
  const cors = { 'Access-Control-Allow-Origin': '*' };

  const jsonRes = buildGeminiFallbackResponse('Kumusta!', false, cors);
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.headers.get('Content-Type'), 'application/json');
  const parsed = await jsonRes.json();
  assert.equal(parsed.candidates[0].content.parts[0].text, 'Kumusta!');

  const sseRes = buildGeminiFallbackResponse('Kumusta!', true, cors);
  assert.equal(sseRes.status, 200);
  assert.equal(sseRes.headers.get('Content-Type'), 'text/event-stream');
  const sseText = await sseRes.text();
  assert.ok(sseText.startsWith('data: '));
  assert.ok(sseText.endsWith('\n\n'));
  const ssePayload = JSON.parse(sseText.slice(6).trim());
  assert.equal(ssePayload.candidates[0].content.parts[0].text, 'Kumusta!');
});

test('isTransientUpstreamStatus flags transient errors only', () => {
  for (const status of [408, 429, 500, 502, 503, 504]) {
    assert.equal(isTransientUpstreamStatus(status), true);
  }
  for (const status of [200, 400, 401, 403, 404]) {
    assert.equal(isTransientUpstreamStatus(status), false);
  }
});

test('index.ts preserves JWT auth, 10 req/60s rate limit, Gemini primary, and inlineData guard', () => {
  const indexSource = readFileSync(join(__dirname, 'index.ts'), 'utf8');
  assert.match(indexSource, /const RATE_LIMIT_MAX = 10;/);
  assert.match(indexSource, /const RATE_LIMIT_WINDOW_MS = 60_000;/);
  assert.match(indexSource, /supabase\.auth\.getUser\(jwt\)/);
  assert.match(indexSource, /if \(isRateLimited\(userId\)\)/);
  assert.match(indexSource, /!hasInlineData\(payload\)/);
  assert.match(indexSource, /isTransientUpstreamStatus\(upstreamRes\.status\)/);
});
