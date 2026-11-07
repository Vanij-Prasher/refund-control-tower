// Small request helpers shared by the API handlers.

// Parses the JSON body without throwing on bad input.
function readBody(req) {
  try {
    return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body && typeof req.body === 'object' ? req.body : {};
  } catch {
    return {};
  }
}

// Best-effort limit so a public link cannot burn your Gemini quota: max `max` AI calls per IP per window.
// Memory is per serverless instance, so this is a speed bump, not a hard guarantee.
const hits = new Map();
function overLimit(req, max = 20, windowMs = 10 * 60 * 1000) {
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > max;
}

module.exports = { readBody, overLimit };
