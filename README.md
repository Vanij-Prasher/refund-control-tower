# Refund control tower

A small web app for BharatTrip's refund problem. Support and Finance each keep their own refund spreadsheet and the two disagree. This app reads both, finds the refunds that are broken, says who should fix each one today, triages messy agent messages, and drafts status updates for a person to send.

**Live demo:** [refund-control-tower.vercel.app](https://refund-control-tower.vercel.app)

**How to view it (one line):** open the live link, click **Use sample data**, then try the three tabs. Or run it locally with the steps under [Run locally](#run-locally).

Built for the BharatTrip AI Operations Associate take-home. The write-up explains the diagnosis (closed tickets that never reached Finance, stalled sign-offs, unexplained deductions, requests with no ticket); this app is the working prototype for the reconciliation, intake and update-drafting slice of the solution.

## Try it in two minutes

1. Click **Use sample data** to load the bundled BharatTrip workbook. You should see 187 exceptions, 69 of them closed tickets that never reached Finance.
2. Open **Intake agent** and click each sample: the Peak Journeys email, the Nomad Travel WhatsApp message in Hinglish, and the vague message. Check the extracted route, waiting time, missing details and the drafted reply.
3. Edit the message and change a route code, for example `DEL-DXB` to `DEL-DXA`. The page warns that `DXA` is not in the workbook and suggests `DEL-DXB`.
4. Open **Update drafter**, pick an exception and read the draft. Every draft lists the facts it was built from so a person can check it before sending.
5. Optional: upload your own workbook with the same tabs and columns to see the tool run on different data.

## What it does

| Tab                | What you get                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Exceptions**     | Upload the workbook. Support and Finance are matched on ticket ID and every mismatch is ranked by severity, with an owner, an age and a next action. Filter, search and download as CSV.                             |
| **Intake agent**   | Paste an email or WhatsApp message (English or Hinglish). You get a ticket ID, the extracted details, what is still missing, a duplicate check against existing tickets, and a draft reply in the sender's language. |
| **Update drafter** | Pick an exception and get a short plain-language update for the agent. A person edits it and copies it into email or WhatsApp. Nothing is sent automatically.                                                        |

## Who does what: AI or code

| Job                                                                                                     | Done by                                           | Why                                                         |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| Clean both sheets, match them, flag and rank exceptions                                                 | Code, no AI (`public/recon.js`)                   | Matching money to tickets must be exact and repeatable.     |
| Read a messy message: intent, route, days waited, missing details, urgency guess, one-line summary      | Gemini (`api/intake.js`)                          | Free text in two languages is what a model is good at.      |
| Wording of the update to the agent                                                                      | Gemini, with a template fallback (`api/draft.js`) | Tone matters, facts must not change.                        |
| Ticket ID, duplicate check, checking Gemini's output, "7+ days waiting means high urgency", route check | Code (`api/_lib/rules.js`, `public/index.html`)   | Gemini's output is never trusted until code has checked it. |
| Sending messages, approvals, declines                                                                   | A person                                          | Money decisions stay human.                                 |

If there is no API key, or Gemini is down, rate-limited or rejects the key, everything still works with rule-based fallbacks. The page says which mode produced each result and why.

## The workbook

Upload an `.xlsx` with these tabs and columns. Capital letters and stray spaces in headers are tolerated.

| Tab               | Columns                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Support_Tracker` | Ticket ID, Agent, Route, Refund Amount (INR), Request Date, Last Updated, Status, Handled By                                   |
| `Finance_Tracker` | Ref No, Agent Name, Sector, Amount Paid (INR), Deduction (INR), Received On, Processed On, Payout Status, Approved By, Remarks |
| `Escalations`     | Escalation ID, Raised On, Related Ticket / Ref, Agent / Team, Complaint, Status, Days Open                                     |

If a tab or column is missing, the page tells you exactly which one. The file is read inside your browser and is never uploaded to a server.

**Cleaned automatically:** ticket IDs written several ways (`RF-1234`, `rf 1234`, `RF1234`), dates typed as text (read day-first), many spellings of one agent name, duplicate Support or Finance rows, and amounts typed as text.

**"As of" date:** ages are counted from this date. By default it is the latest date in the Support request/update and Finance received columns. Set it yourself in the upload bar to look at the data as of an earlier day.

### Exception types

| Issue                         | Severity                                        | Meaning                                                       |
| ----------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| Closed, never reached Finance | Critical                                        | Support closed it, Finance has no record.                     |
| Closed, but Finance declined  | Critical                                        | The agent was told it was done, but it was declined.          |
| Stuck on hold / at approval   | High or Critical                                | Pending in Finance for 5+ days (3+ days if above 20,000 INR). |
| Closed, not paid yet          | High                                            | Closed in Support, still pending payout in Finance.           |
| Declined, Support unaware     | High                                            | Finance declined while Support still shows it as in progress. |
| Paid less than quoted         | High (unexplained) or Medium (deduction logged) | Support and Finance amounts differ.                           |
| In Finance, no ticket         | Medium                                          | Finance paid something Support never logged.                  |

The 20,000 INR sign-off limit and the 5-day "stuck" rule are assumptions. Change `APPROVAL_THRESHOLD` and `STUCK_DAYS` at the top of `public/recon.js`.

## Checks on pasted messages

The intake tab checks what was extracted against the loaded workbook and shows a **Check before sending** box. It never blocks the ticket.

- **Unknown route code.** If the message says `DEL-DXA` and `DXA` is not an airport code in your workbook, you are asked if the agent meant `DEL-DXB`. The draft reply also asks the agent to confirm the route, and the duplicate check is skipped.
- **Route not in the data.** The codes are known but no ticket uses that pair.
- **Very long waits.** More than 180 days is flagged as unusual.
- **Message date far from the data.** The duplicate check looks 21 days back from the message date, so a date months away would find nothing.
- **Another agent named in the text.** The message mentions a different agent than the sender you picked.
- **Missing details.** The ticket is still created with status "Logged, waiting for details" and the reply asks for the route, booking reference, cancellation date and passenger name, whichever are missing.

## The sample message buttons

The three "Try a sample" buttons (Peak Journeys email, Nomad WhatsApp, Vague message) fill the form from the `SAMPLES` list near the top of the script in `public/index.html`. They are the two informal requests from the brief plus one deliberately vague message. A button sets the sender, channel, date and text. If the sample's agent is not in your uploaded workbook, the first agent is used, and if the sample date is far from your data the date is set to your snapshot. You can edit any field after that, which is how you test bad values such as a mistyped route. Add your own by adding an entry to `SAMPLES` and a button with the next `data-s` number.

## Run locally

Needs Node 18 or newer.

1. `npm i -g vercel`
2. Copy `.env.example` to `.env.local` and set `GEMINI_API_KEY`. Leave it empty to run on the rule-based fallbacks.
3. `vercel dev`, then open the address it prints (usually http://localhost:3000).
4. After changing `.env.local`, stop `vercel dev` with Ctrl+C and start it again.

Check `http://localhost:3000/api/status`. It shows whether a key is present and which model is set. It cannot tell whether the key is valid. The first triage will tell you: a rejected key shows "Gemini rejected the API key (401)" on the page.

### Settings

| Variable                | Default            | Notes                                                                    |
| ----------------------- | ------------------ | ------------------------------------------------------------------------ |
| `GEMINI_API_KEY`        | none               | Required for AI. Never put it in code or in the browser.                 |
| `GEMINI_MODEL`          | `gemini-3.5-flash` | Check Google AI Studio for models available on your key.                 |
| `GEMINI_FALLBACK_MODEL` | empty              | Tried last if the main model keeps failing, for example a lighter model. |

## Deploy on Vercel

1. Push this folder to GitHub. `.env` and `.env.local` are git-ignored.
2. On vercel.com choose Add New, Project, and import the repo. Framework preset: **Other**. Leave build settings empty; `vercel.json` already serves the `public` folder.
3. Open Settings, then Environment Variables, and add `GEMINI_API_KEY` (and `GEMINI_MODEL` if needed).
4. Deploy. Changing an environment variable needs a redeploy.

## Troubleshooting

| What you see                           | What it means                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Chip says "AI off, using rules"        | No key was found. Add it and restart `vercel dev`.                                                           |
| "Gemini rejected the API key (401)"    | The key is wrong, expired or not enabled. Make a new one in AI Studio.                                       |
| "Gemini does not know the model (404)" | Fix `GEMINI_MODEL`.                                                                                          |
| "Gemini is unavailable (503)"          | Google is overloaded. The app retries, then falls back. Try again, or set a lighter `GEMINI_FALLBACK_MODEL`. |
| "Gemini rate limit reached (429)"      | Free tier limit. Wait a minute.                                                                              |
| "Could not read this file"             | The message names the missing tab or column.                                                                 |

## Limits

- Tickets created in the intake tab are not saved anywhere. In real use they would be written to a shared refund ledger.
- Free-tier Gemini prompts may be used by Google to improve its products. Do not paste real customer data.
- The AI-rate limit per visitor is a speed bump kept in memory, not a hard guarantee.
- The 20,000 INR limit and the 5-day "stuck" rule are assumptions.
- The reconciliation runs in the browser with SheetJS loaded from a CDN, so the page needs an internet connection.

## Files

```
public/index.html      the whole front end (three tabs, upload, checks)
public/recon.js        cleaning, matching and exceptions (runs in the browser)
public/sample/         bundled sample workbook
api/intake.js          message triage
api/draft.js           update drafting
api/status.js          reports whether a key is set
api/_lib/gemini.js     the only file that calls Gemini (retries, fallback model, error wording)
api/_lib/rules.js      validation, templates and fallback rules
api/_lib/http.js       request helpers and rate limit
vercel.json            serves public/, sets function timeout
```
