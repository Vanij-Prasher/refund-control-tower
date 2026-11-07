// The only file that talks to Gemini. The key comes from the GEMINI_API_KEY environment variable, never from the browser.
// Optional: GEMINI_MODEL (default below) and GEMINI_FALLBACK_MODEL (tried last if the main model keeps failing, e.g. a lighter model).
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || '';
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
  const key = process.env.GEMINI_API_KEY;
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

module.exports = { askGemini, MODEL };
