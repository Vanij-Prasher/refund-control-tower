# Refund control tower

Live app: https://refund-control-tower.vercel.app (open it and click "Use sample data")
Code: https://github.com/Vanij-Prasher/refund-control-tower

This is my prototype for the BharatTrip refund problem. Support and Finance each keep their own spreadsheet, and refunds fall into the gap between them. The app reads both sheets, matches them on ticket ID, and lists the refunds that are broken, with who should fix each one and what to do next. It can also read a messy agent message and draft a reply, and write a short status update for an agent. The data is synthetic.

## The three tabs

**Exceptions.** Every refund where the two sheets disagree, ranked by severity, with an owner, an age in days and a next action. You can filter, search and download the list as CSV.

**Intake agent.** Paste an email or WhatsApp message, in English or Hinglish. The app pulls out the route, how long the agent has waited, how urgent it is and what details are missing. It checks whether a similar ticket already exists, gives the message a ticket ID, and drafts a reply that asks for whatever is missing.

**Update drafter.** Pick an exception and get a short, plain message for the agent. A person reads it, edits it and copies it into email or WhatsApp. Nothing is sent automatically.

To use it, upload the refund workbook or click "Use sample data". The file is read in your browser and is never sent to a server. "As of" is optional: it sets the date that ages are counted from, and if you leave it empty the latest request date in the file is used. "Clear data" takes you back to the start.

## What the AI does and what it does not

I kept the money matching in plain code, because matching refunds to tickets has to be exact and repeatable. That is `public/recon.js`.

Gemini is used for two things: reading free-form messages (intake) and wording the agent updates. Everything it returns is checked by code before it is shown:

- Intake fields are validated one by one, and a route is only accepted if its first airport code really appears in the message.
- An agent update is thrown out, and a template used instead, if it leaves out the ticket ID or contains a number that is not in the data.
- Any wait of 7 days or more is set to high urgency by code, whatever Gemini guessed.
- If there is no key, or Gemini is down, busy or slow, the app falls back to rules and templates. Each result says which one produced it.

People still decide on sending messages, and on approving or declining refunds.

After a message is triaged, the page also compares it with your workbook and shows "Check before sending" if something looks wrong: an airport code that is not in the data (it suggests the likely fix, for example DEL-DXB for DEL-DXA), a route no ticket uses, a wait over 180 days, a message date far from the data, or a message that names a different agent from the one selected. The ticket is still logged.

## How exceptions are decided

Rows are matched on a cleaned ticket ID. One ticket can raise more than one exception.

- **Closed, never reached Finance** (Critical): Support says Closed and Finance has no row.
- **Closed, not paid yet** (High): Support says Closed and Finance says Pending Payout.
- **Closed, but Finance declined** (Critical): Support says Closed and Finance says Declined.
- **Declined, Support unaware** (High): Support still has it Working or Escalated and Finance has declined.
- **Stuck at approval or on hold** (High, Critical after 14 days): Pending Payout for 5 or more days, or 3 or more days when the amount is above 20,000. It counts as an approval case when the amount is large or the remark mentions approval or sign-off. Owner is the Finance approver.
- **Paid less than quoted** (Medium if the logged deduction explains the gap, otherwise High).
- **In Finance, no ticket** (Medium): Finance has a refund that Support never logged.

Cleaning that happens automatically: ticket IDs written in different ways become RF-1234, dates typed as text are read day first, agent names are merged across spelling and spacing, amounts typed as text are read as numbers, and duplicate rows are removed (for duplicate Support rows the Closed one is kept and the conflict is counted).

Two numbers are my assumptions: the 20,000 sign-off limit and the 5-day "stuck" rule. I inferred both from the data. They are at the top of `public/recon.js` if the business wants different values.

## The workbook

It needs three tabs with these columns. Capital letters and extra spaces in the headers are fine, and extra columns are ignored. If a tab or column is missing, the page says exactly which one.

- Support_Tracker: Ticket ID, Agent, Route, Refund Amount (INR), Request Date, Last Updated, Status, Handled By
- Finance_Tracker: Ref No, Agent Name, Sector, Amount Paid (INR), Deduction (INR), Received On, Processed On, Payout Status, Approved By, Remarks
- Escalations: Escalation ID, Raised On, Related Ticket / Ref, Agent / Team, Complaint, Status, Days Open

## Running it on your machine

You need Node 18 or newer and the Vercel CLI.

```
npm i -g vercel
cp .env.example .env.local
vercel dev
```

Put your Gemini key in `.env.local` before starting, then open the address it prints (usually http://localhost:3000). If you change `.env.local` later, stop `vercel dev` and start it again. The page loads the Excel reader and a font from the internet, so it needs a connection.

Settings, all optional:

- `GEMINI_API_KEY`: your key from Google AI Studio. Without it the app runs on rules and templates.
- `GEMINI_MODEL`: the main model. The default is `gemini-3.5-flash`.
- `GEMINI_FALLBACK_MODEL`: a second model to try if the main one keeps failing, for example a lighter one.

The key stays on the server and never reaches the browser. Temporary Gemini errors (busy, rate limit, timeout) are retried up to three times before the fallback is used. Each visitor is limited to 20 AI calls per 10 minutes, after which the app uses rules, so a public link cannot use up the quota.

## Putting it on Vercel

1. Push the folder to GitHub.
2. On vercel.com, add a new project from the repo. Set the framework to "Other" and leave the build settings empty. `vercel.json` already points to the `public` folder.
3. In the project's Environment Variables, add `GEMINI_API_KEY` (and the two optional ones if you want them), then deploy. After changing a variable, redeploy.
4. If the link asks you to log in to Vercel, turn off Deployment Protection for production in the project settings.

## What is where

- `public/index.html`: the whole front end.
- `public/recon.js`: reads the workbook, cleans it, matches it and flags exceptions. Runs in the browser.
- `public/sample/`: the workbook behind "Use sample data".
- `api/intake.js`: reads a pasted message with Gemini and drafts the reply.
- `api/draft.js`: writes an agent update for one exception.
- `api/status.js`: tells the page whether a key is set.
- `api/_lib/`: the Gemini call (`gemini.js`), the checks and templates (`rules.js`) and request helpers (`http.js`).
- `_old/`: my first Python version, kept for reference. The site does not use it.

## If something looks wrong

- "AI off" although you added a key: restart `vercel dev`.
- "Gemini was unavailable (503)": Google was busy. The app already retried and used its fallback. Try again later, or set `GEMINI_FALLBACK_MODEL`.
- "Gemini was unavailable (404)": the model name is not available for your key. Check AI Studio and change `GEMINI_MODEL`.
- "Could not read this file": the message names the missing tab or column.

## Limits

- Tickets created in the intake tab are not saved. In real use they would go into one shared ledger, and that is the biggest gap, since the real problem is two trackers that drift apart.
- Gemini needs a real key to test. Try one message and one draft after adding yours.
- On the free tier Google may use prompts to improve its products, so do not paste real customer data.
- The duplicate check uses agent, route and a 21-day window. It does not use booking references.
- The draft endpoint trusts the exception row the browser sends. That is fine for a demo, but a production version should recompute it on the server.
