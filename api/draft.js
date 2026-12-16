const { askGemini, describeError } = require('./_lib/gemini');
const R = require('./_lib/rules');
const { readBody, overLimit } = require('./_lib/http');

const SYSTEM = `You write short status notes from a B2B travel company's refund team to a travel agent.
Rules: at most 3 sentences, warm and plain, no jargon, no blame. Use ONLY the facts provided. Do not mention any amount, date or reason
that is not in the facts. Do not promise a payout date. Do not say an action is already done. Say what happened, what we will do, and that we will confirm.
Return ONLY JSON: {"message":"..."}`;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const body = readBody(req);
  // the browser sends the exception row (it holds the uploaded data); validate it before using it
  const b = body.row || {}, num = (v) => (v !== null && v !== '' && Number.isFinite(+v) ? +v : null), str = (v, n) => String(v ?? '').slice(0, n);
  const row = { id: str(b.id, 12), agent: str(b.agent, 80), route: str(b.route, 20), issue: str(b.issue, 40), age_days: num(b.age_days), amount: num(b.amount),
                support_status: str(b.support_status, 40), finance_status: str(b.finance_status, 40), next_action: str(b.next_action, 300) };
  // Object.hasOwn so inputs like "constructor" or "toString" cannot slip through; "default" is not a real issue
  if (!/^RF-\d{3,6}$/.test(row.id) || row.issue === 'default' || !Object.hasOwn(R.TEMPLATES, row.issue)) return res.status(400).json({ error: 'Invalid exception.' });

  const facts = { agent: row.agent, id: row.id, route: row.route, issue: row.issue, days_open: row.age_days,
                  amount_inr: row.amount, support_status: row.support_status, finance_status: row.finance_status, what_we_will_do: row.next_action };
  const template = R.fill(R.TEMPLATES[row.issue], row);
  let message = template, mode = 'template', warning = null;
  try {
    if (overLimit(req)) {
      warning = 'Too many AI requests from your network just now, so the template was used.';
    } else {
      const res2 = await askGemini(SYSTEM, `Facts: ${JSON.stringify(facts)}`);
      const out = res2 && res2.json;
      if (out && typeof out.message === 'string') {
        const msg = out.message.trim().slice(0, 700);
        // guard: every whole number in the draft must match a whole number in the facts, and the ticket ID must be present
        const numbers = (s) => s.replace(/(\d),(?=\d)/g, '$1').match(/\d+/g) || [];
        const allowed = new Set(Object.values(facts).flatMap((v) => numbers(String(v ?? ''))));
        const nums = numbers(msg);
        if (!msg) warning = 'Gemini returned an empty draft, so the template was used.';
        else if (!msg.includes(row.id)) warning = 'Gemini draft left out the ticket ID, so the template was used.';
        else if (nums.some((n) => !allowed.has(n))) warning = 'Gemini draft contained a number that is not in the data, so the template was used.';
        else { message = msg; mode = `gemini (${res2.model})`; }
      }
    }
  } catch (e) {
    warning = `${describeError(e)}, so the template was used.`;
  }
  res.status(200).json({ message, mode, warning, facts });
};
