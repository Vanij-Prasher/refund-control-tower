// The only file that talks to Gemini. The key comes from the GEMINI_API_KEY environment variable, never from the browser.
// Optional: GEMINI_MODEL (default below) and GEMINI_FALLBACK_MODEL (tried last if the main model keeps failing, e.g. a lighter model).
const fs = require('fs');
const path = require('path');

// Local development only: `vercel dev` does not always pass .env.local to the functions, so if a variable is missing
// we read it from .env.local ourselves. On Vercel the real environment variable is always present and this file does not exist.
function localEnv(name) {
  for (const p of [path.join(process.cwd(), '.env.local'), path.join(__dirname, '..', '..', '.env.local')]) {
    try {
      const m = fs.readFileSync(p, 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* file not there: fine */ }
  }
  return '';
}
const getKey = () => process.env.GEMINI_API_KEY || localEnv('GEMINI_API_KEY');
const MODEL = process.env.GEMINI_MODEL || localEnv('GEMINI_MODEL') || 'gemini-3.5-flash';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || localEnv('GEMINI_FALLBACK_MODEL') || '';
const TIMEOUT_MS = 8000; // per attempt; up to 3 attempts must fit inside the 30s function limit in vercel.json

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(model, system, user, key) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
      signal: ctrl.signal,
    });
    if (!r.ok) {
      const err = new Error(`Gemini returned HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
    const data = await r.json();
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    return JSON.parse(text.replace(/```json|```/g, '').trim());
  } finally {
    clearTimeout(timer);
  }
}

// Returns { json, model } or null when no key is set. Temporary failures (overload 503, rate limit 429, 5xx, timeout,
// network error, unreadable JSON, unknown model 404) are retried once on the same model, then on the fallback model if one is set.
// Auth or bad-request errors (400/401/403) are thrown straight away because retrying cannot fix them.
async function askGemini(system, user) {
  const key = getKey();
  if (!key) return null;
  const plan = [[MODEL, 0], [MODEL, 1000]];
  if (FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) plan.push([FALLBACK_MODEL, 500]);
  let last;
  for (const [model, wait] of plan) {
    if (wait) await sleep(wait);
    try {
      return { json: await call(model, system, user, key), model };
    } catch (e) {
      last = e;
      const temporary = e.name === 'AbortError' || e.name === 'SyntaxError' || e.name === 'TypeError' || [404, 429, 500, 502, 503, 504].includes(e.status);
      if (!temporary) throw e;
    }
  }
  throw last;
}

// Plain-English reason shown on the page when Gemini cannot be used.
function describeError(e) {
  if (e.status === 401 || e.status === 403) return `Gemini rejected the API key (${e.status}). Check GEMINI_API_KEY in .env.local or Vercel, then restart`;
  if (e.status === 429) return 'Gemini rate limit reached (429)';
  if (e.status === 404) return `Gemini does not know the model "${MODEL}" (404). Check GEMINI_MODEL`;
  if (e.status === 400) return 'Gemini rejected the request (400)';
  if (e.status) return `Gemini is unavailable (${e.status})`;
  if (e.name === 'AbortError') return 'Gemini took too long to answer';
  return `Gemini is unavailable (${e.name})`;
}

module.exports = { askGemini, describeError, getKey, MODEL };
