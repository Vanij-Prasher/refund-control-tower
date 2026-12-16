// Everything here is plain code: checks, IDs, duplicates, fallbacks. Gemini's output is never trusted until it passes through here.
const ROUTE_RE = /\b([A-Z]{3})\s*(?:-|–|→|to)\s*([A-Z]{3})\b/;
const INTENTS = ['refund_request', 'status_chase', 'other'];
const URGENCY = ['low', 'medium', 'high'];
const CHECKLIST = {
  route: 'the route (for example DEL-DXB)',
  booking_reference: 'the booking reference or PNR',
  cancellation_date: 'the date the booking was cancelled',
  passenger_name: 'the passenger or client name',
};

const CHECKLIST_HI = {
  route: 'route (jaise DEL-DXB)',
  booking_reference: 'booking reference ya PNR',
  cancellation_date: 'cancellation ki date',
  passenger_name: 'passenger ka naam',
};

// a month name only counts as a date when a day number sits next to it, so "may" or "marked" alone do not
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_RE = new RegExp(`\\d{1,2}[\\/\\-.]\\d{1,2}|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b|\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b(?:today|yesterday|kal)\\b`, 'i');

function missingFromText(text) {
  const miss = [];
  if (!ROUTE_RE.test(text)) miss.push('route');
  if (!/\b(RF[- ]?\d{3,5}|[A-Z0-9]{6})\b/.test(text) || /(no|don't have any|dont have any)\s+(a\s+)?reference/i.test(text)) miss.push('booking_reference');
  if (!DATE_RE.test(text)) miss.push('cancellation_date');
  miss.push('passenger_name');
  return miss;
}

function replyText(lang, ticketId, missing) {
  if (lang === 'hinglish') {
    const ask = missing.map((m) => CHECKLIST_HI[m]).filter(Boolean);
    const q = ask.length ? ` Please ye details bhej dijiye: ${ask.join(', ')}.` : '';
    return `Hi, aapka refund request log ho gaya hai. Ticket ID: ${ticketId}.${q} Hamari team 1 working day ke andar update degi.`;
  }
  const ask = missing.map((m) => CHECKLIST[m]).filter(Boolean);
  const q = ask.length ? ` To move this faster, could you send ${ask.length === 1 ? ask[0] : ask.slice(0, -1).join(', ') + ' and ' + ask[ask.length - 1]}?` : '';
  return `Hi, thanks for flagging this. We have logged your refund request under ticket ${ticketId}.${q} A named owner will update you within 1 working day.`;
}

function fallbackIntake(text) {
  const route = text.match(ROUTE_RE);
  const wk = text.match(/(\d+)\s*(hafte|week)/i);
  const dy = text.match(/(\d+)\s*(din|day)/i);
  const days = wk ? +wk[1] * 7 : dy ? +dy[1] : /last week/i.test(text) ? 7 : null;
  const hinglish = /\b(bhai|kya|hua|hafte|wala|koi|nahi|jawab|kab|paisa)\b/i.test(text);
  return {
    intent: 'refund_request',
    route: route ? `${route[1]}-${route[2]}` : null,
    language: hinglish ? 'hinglish' : 'en',
    days_waiting: days,
    urgency: days >= 7 ? 'high' : 'medium',
    missing_info: missingFromText(text),
    summary: `Agent is asking about a refund${route ? ' on ' + route[0] : ''}${days ? `, waiting about ${days} days` : ''}.`,
  };
}

// Validates whatever Gemini sent back; anything malformed is repaired or dropped.
function sanitize(raw, text) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const out = {};
  out.intent = INTENTS.includes(raw.intent) ? raw.intent : 'other';
  const route = typeof raw.route === 'string' ? raw.route.toUpperCase().replace(/\s+/g, '') : null;
  out.route = route && /^[A-Z]{3}-[A-Z]{3}$/.test(route) && text.toUpperCase().includes(route.slice(0, 3)) ? route : null;
  out.language = raw.language === 'hinglish' ? 'hinglish' : 'en';
  out.days_waiting = Number.isFinite(+raw.days_waiting) && raw.days_waiting !== null && +raw.days_waiting >= 0 ? Math.round(+raw.days_waiting) : null;
  out.urgency = URGENCY.includes(raw.urgency) ? raw.urgency : 'medium';
  out.missing_info = Array.isArray(raw.missing_info) ? raw.missing_info.filter((m) => Object.hasOwn(CHECKLIST, m)) : missingFromText(text);
  out.missing_info = [...new Set(out.missing_info)];
  if (out.route) out.missing_info = out.missing_info.filter((m) => m !== 'route');
  else if (!out.missing_info.includes('route')) out.missing_info.unshift('route');
  out.summary = typeof raw.summary === 'string' ? raw.summary.slice(0, 240) : '';
  return out;
}

// Business rule that overrides the model: a long wait is always at least "high".
function applyRules(x) {
  if (x.days_waiting !== null && x.days_waiting >= 7 && x.urgency !== 'high') {
    x.urgency = 'high';
    x._urgency_rule = true;
  }
  return x;
}

const TEMPLATES = {
  CLOSED_NEVER_REACHED_FINANCE: 'Hi {agent}, sorry for the wait on refund {id} ({route}). It was marked complete on our side before it reached payments. We are re-sending it to payments and will confirm the status.',
  CLOSED_BUT_NOT_PAID: 'Hi {agent}, refund {id} ({route}) is still waiting for payout, although our ticket was marked closed. We are chasing it today and will confirm.',
  CLOSED_BUT_DECLINED: 'Hi {agent}, we told you refund {id} ({route}) was done, but payments have declined it. That should not have been communicated as done. Someone will call you with the reason.',
  DECLINED_SUPPORT_UNAWARE: 'Hi {agent}, refund {id} ({route}) was declined. We are confirming the reason and will send it to you in writing.',
  STUCK_APPROVAL: 'Hi {agent}, refund {id} ({route}) is waiting on an internal sign-off. We are following it up and will update you.',
  STUCK_ON_HOLD: 'Hi {agent}, refund {id} ({route}) is on hold while we confirm details. We will update you by tomorrow.',
  SHORT_PAY: 'Hi {agent}, the payout for refund {id} ({route}) was lower than the amount first quoted. We are checking why and will send you the breakdown.',
  FINANCE_ONLY_NO_TICKET: 'Hi {agent}, we found refund {id} ({route}) in our payments records and are linking it to a ticket. We will confirm the status shortly.',
  default: 'Hi {agent}, an update on refund {id} ({route}): we are looking into it and will confirm shortly.',
};
const fill = (t, r) => t.replace(/\{(\w+)\}/g, (_, k) => r[k] ?? '');

module.exports = { fallbackIntake, sanitize, applyRules, replyText, TEMPLATES, fill, ROUTE_RE };
