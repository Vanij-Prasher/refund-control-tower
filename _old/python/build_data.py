"""Run this whenever the workbook changes:  python python/build_data.py data/BharatTrip_Refund_Data.xlsx
It writes the JSON files the website and the API functions read. No server-side pandas is needed on Vercel."""
import json, sys, os
import pandas as pd
from recon import reconcile, find_exceptions, summary, SNAPSHOT

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "data", "BharatTrip_Refund_Data.xlsx")
root = os.path.join(os.path.dirname(__file__), "..")
try:
    m, esc, log = reconcile(path)
except ValueError as e:
    sys.exit(f"\nCould not read the workbook:\n  {e}\n")
exc = find_exceptions(m)
s = summary(m, exc, esc, log)

m["month"] = m["req"].dt.to_period("M").astype(str)
req = m[m["_merge"] != "right_only"].groupby("month").size()
closed = m[m["Status"] == "Closed"]
lost = (closed["_merge"] == "left_only").groupby(closed["month"]).mean() * 100
esc["month"] = esc["raised"].dt.to_period("M").astype(str)
escm = esc.groupby("month").size()
monthly = [{"month": k, "requests": int(req.get(k, 0)), "escalations": int(escm.get(k, 0)),
            "pct_closed_not_in_finance": round(float(lost.get(k, 0)), 1)} for k in sorted(req.index) if k >= "2026-02"]
s["monthly"] = monthly
s["snapshot"] = str(SNAPSHOT.date())
s["inr_promised_not_in_finance"] = float(s["inr_promised_not_in_finance"])
s["dedupe_log"] = {k: (v if not isinstance(v, list) else v) for k, v in s["dedupe_log"].items()}

def clean(df):
    df = df.copy()
    for c in df.columns:
        if str(df[c].dtype).startswith("datetime"):
            df[c] = df[c].dt.strftime("%Y-%m-%d")
    return json.loads(df.to_json(orient="records"))

exc = exc.sort_values(["severity", "age_days"], ascending=[True, False])
rows = clean(exc)
json.dump(rows, open(os.path.join(root, "public/data/exceptions.json"), "w"))
json.dump(rows, open(os.path.join(root, "api/_data/exceptions.json"), "w"))  # server-side copy so /api/draft looks facts up itself
json.dump(s, open(os.path.join(root, "public/data/summary.json"), "w"), indent=1, default=str)

# small lookup used by /api/intake for the duplicate check and ID assignment (not served to the browser)
t = m[m["_merge"] != "right_only"][["id", "agent", "route", "req", "Status", "Payout Status"]].copy()
t["req"] = t["req"].dt.strftime("%Y-%m-%d")
t = t.rename(columns={"Status": "support_status", "Payout Status": "finance_status"})
agents = sorted(a for a in m["agent"].dropna().unique())
json.dump({"tickets": json.loads(t.to_json(orient="records")), "agents": agents,
           "max_id": int(max(int(i[3:]) for i in m["id"]))}, open(os.path.join(root, "api/_data/tickets.json"), "w"))
print(f"OK: {len(exc)} exceptions, {len(agents)} agents, {len(t)} tickets written.")
