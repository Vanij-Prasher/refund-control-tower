# Refund control tower (BharatTrip take-home)

A small web app that finds broken refunds across the Support and Finance sheets, triages messy agent messages with Gemini, and drafts agent updates for a human to send.

## What does what
| Part | Who does it | Where |
|---|---|---|
| Read the uploaded workbook, clean both tabs, match on ticket ID, flag and rank exceptions | Plain code, no AI (money matching must be exact and repeatable) | `public/recon.js`, runs in the browser |
| Read a messy email/WhatsApp (English or Hinglish): intent, route, days waited, missing details, first urgency guess, summary | **Gemini** | `api/intake.js` |
| Ticket ID, duplicate check, validating Gemini's output, "7+ days = high urgency", ticket ID in the reply | Code | `api/_lib/rules.js` and `public/index.html` |
| Wording of the update to the agent | **Gemini**, with a template fallback; code rejects any draft with a number not in the data | `api/draft.js` |
| Sending messages, eligibility, declines, approvals | A human | |

No key set, or Gemini down or rate-limited? Everything still works with rule-based fallbacks, and the page says which mode was used.

## Using the site
Open the page, then either upload your refund workbook (.xlsx) or click "Use sample data". The file is read inside your browser and is never uploaded to a server. Only a single exception row (for drafting) or a pasted message (for intake) is sent to the API.

The workbook needs tabs `Support_Tracker`, `Finance_Tracker` and `Escalations` with the same column names (case and stray spaces are tolerated). If a tab or column is missing, the page names exactly what is missing. The optional "As of" date sets the snapshot used for ageing; by default it is the latest request date in the file.

## Run locally
1. `npm i -g vercel`
2. Copy `.env.example` to `.env.local` and paste your Gemini key.
3. `vercel dev` and open the URL it prints.

## Deploy on Vercel
1. Push this folder to GitHub (`.env` files are git-ignored, so your key stays out).
2. On vercel.com: Add New, Project, import the repo. Framework preset: Other. Leave build settings empty (`vercel.json` sets the output folder to `public`).
3. Before the first deploy, open Settings, Environment Variables and add `GEMINI_API_KEY` and optionally `GEMINI_MODEL` (default `gemini-3.5-flash`; check AI Studio for models free on your key).
4. Deploy. Changing env vars needs a redeploy.

## Honest limits
- Tickets created by the intake tab are not saved anywhere; it is a demo of the triage step.
- The Gemini calls were never run live from the build environment. Do one real test after adding your key.
- On the free tier Google may use prompts to improve its products. Do not paste real customer data.
- The 20,000 INR sign-off limit and the 5-day "stuck" rule are assumptions (see `public/recon.js`).
- `_old/` holds the earlier Python version for reference; the site does not use it.
