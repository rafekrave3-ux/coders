// Coders (كودرز) — explain a code post with Gemini (free tier).
//
// The "اشرح الكود" button on a code post calls POST /api/posts/:id/explain,
// which calls this once per post and caches the Arabic explanation in the
// `post_explanations` table, so a post is explained once, not per reader.
//
// No SDK: plain fetch against the Generative Language API. The key comes
// from the GEMINI_API_KEY env var (Google AI Studio, free, no card).
// GEMINI_API_BASE is overridable so tests can point it at a local stub
// instead of Google; GEMINI_MODEL defaults to gemini-3.5-flash-lite
// (the current free model for new API keys — older flash models 404 for
// new keys: gemini-2.0-flash and gemini-2.5-flash are gone for them).
const DEFAULT_BASE = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MAX_CODE_CHARS = 4000;

export function geminiConfigured(env = process.env) {
  return !!env.GEMINI_API_KEY;
}

function buildPrompt(code, lang) {
  const short = String(code).slice(0, MAX_CODE_CHARS);
  return 'اشرح الكود التالي باللغة العربية (لهجة مصرية مبسطة) لمطوّر مبتدئ. اذكر باختصار: ماذا يفعل الكود؟ وما الفكرة الأساسية؟ ولو فيه نقطة مهمة أو خطأ شائع، اذكرها في سطر. اجعل الشرح قصيرًا ومنظّمًا في نقاط، ولا تكتب كودًا إضافيًا.\nلغة الكود: ' + (lang || 'code') + '\n\n```\n' + short + '\n```';
}

export async function explainCode({ code, lang }, env = process.env, fetchFn = fetch) {
  const key = env.GEMINI_API_KEY;
  if (!key) {
    const e = new Error('AI explanations are not configured yet');
    e.status = 503;
    throw e;
  }
  const base = String(env.GEMINI_API_BASE || DEFAULT_BASE).replace(/\/+$/, '');
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  let res;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(code, lang) }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 800 },
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    const err = new Error('could not reach the AI service');
    err.status = 502;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(res.status === 429 ? 'AI rate limit reached, try again later' : 'the AI service returned an error');
    err.status = res.status === 429 ? 429 : 502;
    throw err;
  }
  const data = await res.json().catch(() => null);
  const text = (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('')
    .trim();
  if (!text) {
    const err = new Error('the AI service returned an empty explanation');
    err.status = 502;
    throw err;
  }
  return text;
}
