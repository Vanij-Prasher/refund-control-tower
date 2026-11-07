// Runs in the browser (and in Node for tests). Cleans the three tabs, joins Support and Finance on ticket ID, flags exceptions.
// Plain code on purpose: matching money to tickets must be exact and repeatable.
(function (root) {
  'use strict';
  const REQUIRED = {
    Support_Tracker: ['Ticket ID', 'Agent', 'Route', 'Refund Amount (INR)', 'Request Date', 'Last Updated', 'Status', 'Handled By'],
    Finance_Tracker: ['Ref No', 'Agent Name', 'Sector', 'Amount Paid (INR)', 'Deduction (INR)', 'Received On', 'Processed On', 'Payout Status', 'Approved By', 'Remarks'],
    Escalations: ['Escalation ID', 'Raised On', 'Related Ticket / Ref', 'Agent / Team', 'Complaint', 'Status', 'Days Open'],
  };
  const APPROVAL_THRESHOLD = 20000; // assumption: sign-off needed above ~20k (inferred from the data)
  const STUCK_DAYS = 5;             // assumption: pending 5+ days = stuck
  const MS = 86400000;
  const nz = (v) => (v === undefined || v === null || v === '' || (typeof v === 'number' && isNaN(v)) ? null : v);
  const iso = (d) => (d == null ? null : new Date(d * MS).toISOString().slice(0, 10));
  const Q = { textDates: 0 };

  // amounts may arrive as numbers or text like "₹12,400"; status words may differ in case. Normalise both so comparisons are exact.
  const toNum = (v) => { v = nz(v); if (v == null || typeof v === 'number') return v; const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n; };
  const tc = (v) => (nz(v) == null ? null : String(v).replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase()));
  const normId = (v) => { const m = nz(v) == null ? null : String(v).match(/(\d{3,5})/); return m ? 'RF-' + m[1] : null; };
  const normAgent = (v) => (nz(v) == null ? null : String(v).replace(/\s+/g, ' ').trim().toLowerCase().replace(/[a-z]+/g, (w) => w[0].toUpperCase() + w.slice(1)));
  const ymd = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? Math.floor(Date.UTC(y, m - 1, d) / MS) : null);
  function day(v) { // returns whole days since 1970-01-01, reading day-first text dates
    v = nz(v);
    if (v == null) return null;
    if (typeof v === 'number') return Math.floor(v) - 25569; // Excel serial date
    if (v instanceof Date) return ymd(v.getFullYear(), v.getMonth() + 1, v.getDate());
    Q.textDates++;
    const s = String(v).trim();
    let m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})$/);
    if (m) return ymd(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return ymd(+m[1], +m[2], +m[3]);
    const t = Date.parse(s + ' UTC');
    return isNaN(t) ? null : Math.floor(t / MS);
  }

  function readSheet(XLSX, wb, name) {
    const found = wb.SheetNames.find((s) => s.trim().toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`Tab "${name}" not found. Expected tabs: ${Object.keys(REQUIRED).join(', ')}. Found: ${wb.SheetNames.join(', ')}.`);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[found], { header: 1, raw: true, defval: null });
    const canon = Object.fromEntries(REQUIRED[name].map((c) => [c.toLowerCase(), c]));
    const head = (rows[0] || []).map((h) => canon[String(h).trim().toLowerCase()] || String(h).trim());
    const missing = REQUIRED[name].filter((c) => !head.includes(c));
    if (missing.length) throw new Error(`Tab "${name}" is missing column(s): ${missing.join(', ')}.`);
    return rows.slice(1).filter((r) => r.some((x) => nz(x) != null)).map((r) => Object.fromEntries(head.map((h, i) => [h, nz(r[i])])));
  }

  function analyze(XLSX, buffer, snapshotIso) {
    Q.textDates = 0;
    const wb = XLSX.read(buffer, { type: 'array', raw: true });
    const sup = readSheet(XLSX, wb, 'Support_Tracker'), fin = readSheet(XLSX, wb, 'Finance_Tracker'), esc = readSheet(XLSX, wb, 'Escalations');
    const rawAgents = new Set();
    sup.forEach((r) => { r.id = normId(r['Ticket ID']); r.req = day(r['Request Date']); r.upd = day(r['Last Updated']); r.Status = tc(r.Status); r['Refund Amount (INR)'] = toNum(r['Refund Amount (INR)']); r.Route = nz(r.Route) == null ? null : String(r.Route).trim().toUpperCase(); r['Handled By'] = nz(r['Handled By']) == null ? null : String(r['Handled By']).trim(); r.agent = normAgent(r.Agent); rawAgents.add(r.Agent); });
    fin.forEach((r) => { r.id = normId(r['Ref No']); r.rec = day(r['Received On']); r.proc = day(r['Processed On']); r['Payout Status'] = tc(r['Payout Status']); r['Amount Paid (INR)'] = toNum(r['Amount Paid (INR)']); r['Deduction (INR)'] = toNum(r['Deduction (INR)']); r.Sector = nz(r.Sector) == null ? null : String(r.Sector).trim().toUpperCase(); r.agent = normAgent(r['Agent Name']); rawAgents.add(r['Agent Name']); });
    esc.forEach((r) => { r.id = normId(r['Related Ticket / Ref']); r.raised = day(r['Raised On']); r.Status = tc(r.Status); r.agent = normAgent(r['Agent / Team']); });

    // de-duplicate (keep the Closed copy if Support copies disagree; the conflict still gets reported)
    const bySup = new Map(); sup.filter((r) => r.id).forEach((r) => bySup.set(r.id, [...(bySup.get(r.id) || []), r]));
    const dupSup = [...bySup.values()].filter((g) => g.length > 1);
    const conflicting = dupSup.filter((g) => new Set(g.map((x) => x['Refund Amount (INR)']).filter((x) => x != null)).size > 1 || new Set(g.map((x) => x.Status).filter(Boolean)).size > 1).map((g) => g[0].id);
    const cmp = (a, b) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : a < b ? -1 : 1);
    const supD = new Map([...sup.filter((r) => r.id)].sort((a, b) => cmp(a.Status, b.Status)).reverse().map((r) => [r.id, r]));
    const finD = new Map(); let finDup = 0;
    fin.filter((r) => r.id).forEach((r) => (finD.has(r.id) ? finDup++ : finD.set(r.id, r)));

    const ids = [...new Set([...supD.keys(), ...finD.keys()])].sort();
    const rows = ids.map((id) => {
      const s = supD.get(id) || null, f = finD.get(id) || null;
      const amtS = s ? s['Refund Amount (INR)'] : null, amtP = f ? f['Amount Paid (INR)'] : null;
      return { id, s, f, src: s && f ? 'both' : s ? 'left_only' : 'right_only', agent: (s && s.agent) || (f && f.agent) || null,
        route: (s && s.Route) || (f && f.Sector) || null, amtS, amtP, amt: amtS ?? amtP };
    });
    if (!sup.length || !fin.length) throw new Error('Support_Tracker or Finance_Tracker has no data rows.');
    const reqs = sup.map((r) => r.req).filter((x) => x != null);
    if (!reqs.length && !snapshotIso) throw new Error('No readable Request Date values in Support_Tracker; pick an "As of" date.');
    // default snapshot = latest of Support request/update dates and Finance received dates, so ages are not understated
    // (Finance "Processed On" is left out: it can run a day past the others and would shift the sample numbers)
    const allDates = [...sup.flatMap((r) => [r.req, r.upd]), ...fin.map((r) => r.rec)].filter((x) => x != null);
    const maxReq = allDates.length ? Math.max(...allDates) : null;
    const snap = snapshotIso ? Math.floor(Date.parse(snapshotIso + 'T00:00:00Z') / MS) : maxReq;
    const exceptions = findExceptions(rows, snap);
    return { exceptions, summary: summarize(rows, esc, exceptions, snap, { dupSup: dupSup.length, conflicting, finDup, rawAgents: rawAgents.size, cleanAgents: new Set([...sup, ...fin].map((r) => r.agent).filter(Boolean)).size, textDates: Q.textDates }),
      tickets: rows.filter((r) => r.s).map((r) => ({ id: r.id, agent: r.agent, route: r.route, req: iso(r.s.req), support_status: r.s.Status, finance_status: r.f ? r.f['Payout Status'] : null })),
      agents: [...new Set(rows.map((r) => r.agent).filter(Boolean))].sort(), routes: [...new Set(rows.map((r) => r.route).filter(Boolean))].sort(), maxId: Math.max(...ids.map((i) => +i.slice(3))), snapshot: iso(snap) };
  }

  function findExceptions(rows, snap) {
    const out = [], age = (d) => (d == null ? null : Math.max(0, snap - d)), f0 = (n) => Math.round(n);
    for (const r of rows) {
      const st = r.s ? r.s.Status : null, fs = r.f ? r.f['Payout Status'] : null, hb = r.s ? r.s['Handled By'] : null;
      const owner = hb != null ? hb : 'Support lead (no owner on ticket)';
      const add = (issue, severity, own, action, a) => out.push({ id: r.id, agent: r.agent, route: r.route, amount: r.amt ?? null, issue, severity, owner: own, next_action: action, age_days: a, support_status: st, finance_status: fs, handled_by: hb });
      if (r.src === 'left_only' && st === 'Closed') add('CLOSED_NEVER_REACHED_FINANCE', 'Critical', owner, 'Re-send to Finance today, tell the agent it is being paid, reopen the ticket', age(r.s.upd));
      else if (r.src === 'both' && st === 'Closed' && fs === 'Pending Payout') add('CLOSED_BUT_NOT_PAID', 'High', owner, 'Reopen ticket, chase Finance, correct what the agent was told', age(r.f.rec));
      else if (r.src === 'both' && st === 'Closed' && fs === 'Declined') add('CLOSED_BUT_DECLINED', 'Critical', owner, "Agent was told 'done' but Finance declined: reopen and explain the decline", r.f.proc != null ? age(r.f.proc) : 0);
      else if (r.src === 'both' && (st === 'Working' || st === 'Escalated') && fs === 'Declined') add('DECLINED_SUPPORT_UNAWARE', 'High', owner, 'Finance already declined; update ticket and send the reason to the agent', r.f.proc != null ? age(r.f.proc) : 0);
      if (r.src !== 'left_only' && fs === 'Pending Payout') {
        const a = age(r.f.rec), big = r.amt != null && r.amt > APPROVAL_THRESHOLD;
        if (a != null && (a >= STUCK_DAYS || (big && a >= 3))) {
          const rem = r.f.Remarks == null ? 'nan' : String(r.f.Remarks);
          add(big || rem.includes('approval') || rem.includes('sign-off') ? 'STUCK_APPROVAL' : 'STUCK_ON_HOLD', a < 14 ? 'High' : 'Critical', 'Finance approver', `Finance remark: '${rem}'. Decide or escalate; no approver is named on this row`, a);
        }
      }
      if (r.src === 'both' && fs === 'Refund Done' && r.amtS != null && r.amtP != null && r.amtS !== r.amtP) {
        const ded = r.f['Deduction (INR)'] != null ? r.f['Deduction (INR)'] : 0, explained = Math.abs(r.amtS - r.amtP - ded) < 1;
        add('SHORT_PAY', explained ? 'Medium' : 'High', owner, `Support quoted ${f0(r.amtS)}, Finance paid ${f0(r.amtP)} (${explained ? 'deduction logged in Finance only' : 'UNEXPLAINED difference'}). Tell the agent why`, age(r.f.proc));
      }
      if (r.src === 'right_only') add('FINANCE_ONLY_NO_TICKET', 'Medium', 'Support lead', 'Finance holds a refund Support has never logged. Create the ticket, link the agent', age(r.f.rec));
    }
    const sev = { Critical: 0, High: 1, Medium: 2 };
    return out.sort((a, b) => sev[a.severity] - sev[b.severity] || (b.age_days ?? -1) - (a.age_days ?? -1));
  }

  function summarize(rows, esc, exc, snap, quality) {
    const closed = rows.filter((r) => r.s && r.s.Status === 'Closed'), lost = closed.filter((r) => r.src === 'left_only');
    const ym = (d) => (d == null ? null : iso(d).slice(0, 7)), months = {};
    const bump = (m, k, n = 1) => { if (m) (months[m] = months[m] || { requests: 0, escalations: 0, closed: 0, lost: 0 })[k] += n; };
    rows.filter((r) => r.s).forEach((r) => bump(ym(r.s.req), 'requests'));
    closed.forEach((r) => { bump(ym(r.s.req), 'closed'); if (r.src === 'left_only') bump(ym(r.s.req), 'lost'); });
    esc.forEach((e) => bump(ym(e.raised), 'escalations'));
    const monthly = Object.keys(months).sort().slice(-5).map((m) => ({ month: m, requests: months[m].requests, escalations: months[m].escalations, pct_closed_not_in_finance: months[m].closed ? Math.round((1000 * months[m].lost) / months[m].closed) / 10 : 0 }));
    return { closed_never_reached_finance: lost.length, inr_promised_not_in_finance: lost.reduce((t, r) => t + (r.amtS || 0), 0), open_escalations: esc.filter((e) => e.Status === 'Open').length,
      exceptions_total: exc.length, exceptions_critical: exc.filter((e) => e.severity === 'Critical').length, monthly, quality, escalations_logged_from: esc.length ? ym(Math.min(...esc.map((e) => e.raised).filter((x) => x != null))) : null };
  }

  const api = { analyze, REQUIRED };
  if (typeof module !== 'undefined') module.exports = api; else root.Recon = api;
})(this);
