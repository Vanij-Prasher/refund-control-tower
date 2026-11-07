"""Clean the two trackers, join them on a normalised ticket ID, and flag exceptions.
Deterministic on purpose: matching money to tickets is not something I want an LLM guessing at."""
import re
import numpy as np
import pandas as pd

SNAPSHOT = pd.Timestamp("2026-06-30")
APPROVAL_THRESHOLD = 20000   # assumption: Finance needs a sign-off above ~20k (inferred from data, nobody wrote it down)
STUCK_DAYS = 5               # assumption: a payout still pending after 5 days is "stuck"


def norm_id(x):
    m = re.search(r"(\d{3,5})", str(x)) if pd.notna(x) else None
    return f"RF-{m.group(1)}" if m else np.nan


def norm_date(x):
    if pd.isna(x):
        return pd.NaT
    if isinstance(x, (pd.Timestamp, __import__("datetime").datetime)):
        return pd.Timestamp(x)
    s = str(x).strip()
    for fmt in ("%d-%m-%Y", "%d/%m/%y", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            return pd.to_datetime(s, format=fmt)
        except ValueError:
            pass
    return pd.to_datetime(s, errors="coerce", dayfirst=True)


def norm_agent(x):
    return re.sub(r"\s+", " ", str(x)).strip().title() if pd.notna(x) else np.nan


REQUIRED = {
    "Support_Tracker": ["Ticket ID", "Agent", "Route", "Refund Amount (INR)", "Request Date", "Last Updated", "Status", "Handled By"],
    "Finance_Tracker": ["Ref No", "Agent Name", "Sector", "Amount Paid (INR)", "Deduction (INR)", "Received On",
                        "Processed On", "Payout Status", "Approved By", "Remarks"],
    "Escalations": ["Escalation ID", "Raised On", "Related Ticket / Ref", "Agent / Team", "Complaint", "Status", "Days Open"],
}


def read_sheet(path, sheet):
    """Read one tab, ignoring stray spaces/case in headers, and fail with a readable message if the layout is different."""
    xl = pd.ExcelFile(path)
    by_lower = {s.strip().lower(): s for s in xl.sheet_names}
    if sheet.lower() not in by_lower:
        raise ValueError(f"Tab '{sheet}' not found. This tool expects tabs: {', '.join(REQUIRED)}. Found: {', '.join(xl.sheet_names)}")
    df = xl.parse(by_lower[sheet.lower()])
    canon = {c.lower(): c for c in REQUIRED[sheet]}
    df.columns = [canon.get(str(c).strip().lower(), str(c).strip()) for c in df.columns]
    missing = [c for c in REQUIRED[sheet] if c not in df.columns]
    if missing:
        raise ValueError(f"Tab '{sheet}' is missing column(s): {', '.join(missing)}. Rename them or edit REQUIRED in recon.py.")
    return df


def load(path):
    sup = read_sheet(path, "Support_Tracker")
    fin = read_sheet(path, "Finance_Tracker")
    esc = read_sheet(path, "Escalations")
    sup["id"] = sup["Ticket ID"].map(norm_id)
    fin["id"] = fin["Ref No"].map(norm_id)
    esc["id"] = esc["Related Ticket / Ref"].map(norm_id)
    sup["req"] = sup["Request Date"].map(norm_date)
    sup["upd"] = sup["Last Updated"].map(norm_date)
    fin["rec"] = fin["Received On"].map(norm_date)
    fin["proc"] = fin["Processed On"].map(norm_date)
    esc["raised"] = esc["Raised On"].map(norm_date)
    sup["Status"] = sup["Status"].str.strip()
    sup["agent"] = sup["Agent"].map(norm_agent)
    fin["agent"] = fin["Agent Name"].map(norm_agent)
    esc["agent"] = esc["Agent / Team"].map(norm_agent)
    return sup, fin, esc


def dedupe(sup, fin):
    """Return deduped frames plus a log of what was removed or conflicting."""
    log = {}
    dup_ids = sup[sup.id.duplicated(keep=False)]
    conf = dup_ids.groupby("id").agg(a=("Refund Amount (INR)", "nunique"), s=("Status", "nunique"))
    log["support_dup_ids"] = dup_ids.id.nunique()
    log["support_conflicting_dups"] = sorted(conf[(conf.a > 1) | (conf.s > 1)].index)
    # when copies disagree, prefer the 'Closed' copy (alphabetical sort puts it first) so the tool is
    # consistent, but the conflict is still flagged as an exception for a human to settle
    sup_d = sup.sort_values("Status").drop_duplicates("id", keep="first")
    log["finance_dup_ids"] = fin[fin.id.duplicated()].id.nunique()
    fin_d = fin.drop_duplicates("id", keep="first")
    return sup_d, fin_d, log


def reconcile(path, snapshot=SNAPSHOT):
    sup, fin, esc = load(path)
    sup_d, fin_d, log = dedupe(sup, fin)
    m = sup_d.merge(fin_d, on="id", how="outer", suffixes=("_s", "_f"), indicator=True)
    m["agent"] = m["agent_s"].fillna(m["agent_f"])
    m["route"] = m["Route"].fillna(m["Sector"])
    m["amt_support"] = m["Refund Amount (INR)"]
    m["amt_paid"] = m["Amount Paid (INR)"]
    m["amt"] = m["amt_support"].fillna(m["amt_paid"])
    return m, esc, log


def _row(r, code, severity, owner, action, age):
    return {"id": r["id"], "agent": r["agent"], "route": r["route"], "amount": r["amt"], "issue": code,
            "severity": severity, "owner": owner, "next_action": action, "age_days": age,
            "support_status": r.get("Status"), "finance_status": r.get("Payout Status"),
            "handled_by": r.get("Handled By")}


def find_exceptions(m, snapshot=SNAPSHOT):
    out = []
    for _, r in m.iterrows():
        st, fs, src = r.get("Status"), r.get("Payout Status"), r["_merge"]
        owner_s = r.get("Handled By") if pd.notna(r.get("Handled By")) else "Support lead (no owner on ticket)"
        if src == "left_only" and st == "Closed":
            out.append(_row(r, "CLOSED_NEVER_REACHED_FINANCE", "Critical", owner_s,
                            "Re-send to Finance today, tell the agent it is being paid, reopen the ticket",
                            (snapshot - r["upd"]).days))
        elif src == "both" and st == "Closed" and fs == "Pending Payout":
            out.append(_row(r, "CLOSED_BUT_NOT_PAID", "High", owner_s,
                            "Reopen ticket, chase Finance, correct what the agent was told",
                            (snapshot - r["rec"]).days))
        elif src == "both" and st == "Closed" and fs == "Declined":
            out.append(_row(r, "CLOSED_BUT_DECLINED", "Critical", owner_s,
                            "Agent was told 'done' but Finance declined: reopen and explain the decline",
                            (snapshot - r["proc"]).days if pd.notna(r["proc"]) else 0))
        elif src == "both" and st in ("Working", "Escalated") and fs == "Declined":
            out.append(_row(r, "DECLINED_SUPPORT_UNAWARE", "High", owner_s,
                            "Finance already declined; update ticket and send the reason to the agent",
                            (snapshot - r["proc"]).days if pd.notna(r["proc"]) else 0))
        if src != "left_only" and fs == "Pending Payout":
            age = (snapshot - r["rec"]).days
            big = pd.notna(r["amt"]) and r["amt"] > APPROVAL_THRESHOLD
            if age >= STUCK_DAYS or (big and age >= 3):
                rem = str(r.get("Remarks"))
                code = "STUCK_APPROVAL" if big or "approval" in rem or "sign-off" in rem else "STUCK_ON_HOLD"
                out.append(_row(r, code, "High" if age < 14 else "Critical", "Finance approver",
                                f"Finance remark: '{rem}'. Decide or escalate; no approver is named on this row", age))
        if src == "both" and fs == "Refund Done" and pd.notna(r["amt_support"]) and pd.notna(r["amt_paid"]) \
                and r["amt_support"] != r["amt_paid"]:
            ded = r["Deduction (INR)"] if pd.notna(r["Deduction (INR)"]) else 0
            why = "deduction logged in Finance only" if abs(r["amt_support"] - r["amt_paid"] - ded) < 1 else "UNEXPLAINED difference"
            out.append(_row(r, "SHORT_PAY", "Medium" if "deduction" in why else "High", owner_s,
                            f"Support quoted {r['amt_support']:.0f}, Finance paid {r['amt_paid']:.0f} ({why}). Tell the agent why",
                            (snapshot - r["proc"]).days))
        if src == "right_only":
            out.append(_row(r, "FINANCE_ONLY_NO_TICKET", "Medium", "Support lead",
                            "Finance holds a refund Support has never logged. Create the ticket, link the agent",
                            (snapshot - r["rec"]).days))
    return pd.DataFrame(out)


def summary(m, exc, esc, log):
    cl = m[m.Status == "Closed"]
    lost = (cl["_merge"] == "left_only")
    return {
        "support_rows_clean": int((m["_merge"] != "right_only").sum()),
        "finance_rows_clean": int((m["_merge"] != "left_only").sum()),
        "closed_never_reached_finance": int(lost.sum()),
        "pct_closed_never_reached_finance": round(100 * lost.mean(), 1),
        "inr_promised_not_in_finance": float(cl[lost]["amt"].sum()),
        "open_escalations": int((esc["Status"] == "Open").sum()),
        "exceptions_total": len(exc),
        "exceptions_critical": int((exc.severity == "Critical").sum()),
        "dedupe_log": log,
    }
