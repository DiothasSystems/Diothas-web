---
name: ScriptumIQ
subtitle: Write it down today. Wake up to a plan.
status: BETA
tags: WEB
liveUrl: https://scriptumiq.com
liveLabel: Try the beta
icon: icon.png
monogram: S
variant: gold
order: 7
summary: >
  Handwritten notes on a reMarkable tablet, read overnight and handed back by
  morning as an action list, meeting notes and a schedule. No app to learn, and
  the pen stays in charge.
draft: false
---

Some people think with a pen. They try every task app, go back to paper, and the commitments written on page six of a meeting notebook stay on page six. ScriptumIQ is for them. Write on a reMarkable tablet the way you always have. Just after midnight it reads the pages you changed that day, and by morning the tablet holds a planner, a running Action List and a Notes document of what you wrote, with each meeting also sent to you by email. Tick a box on the paper and the next night reads the tick. This page is about how it is being built.

![A brass analytical engine in a study at midnight: handwritten pages feed in on the left under a clock reading 00:01, a glowing brain turns in a glass dome, and a daily plan, action list, schedule and meeting summary roll out on the right as the sun comes up.](scriptumiq-engine.webp "The ScriptumIQ engine, in the Workshop's idiom: today's ink goes in at one minute past midnight, and tomorrow's plan comes out with the sunrise.")

## How it was built

**Requirements first, as a pack.** The requirements were written in [PrismPRD](/workshop/prismprd/), and before any code they became a set of documents: an architecture, the unit economics, a capacity plan, a phased build plan, and a rules file for Claude Code listing the domain rules the code must never break. The first prompt asked for the first phase in four milestones, each shown working before the next: a pipeline spike against my own tablet, the real pipeline, the web app, then the admin portal and the deploy.

**Where the build departed from them.** The plan was a starting point, and the code argued with it:

- **The decoder.** The plan said Claude Haiku would read the pages. Measured on my own handwriting, Haiku was clearly the worst of the three, and Claude Sonnet the most accurate. The code now refuses a retired model whatever the configuration says.
- **The run time.** The nightly run moved from 3 AM to one minute past midnight, local to each account, and reads only the files modified during the day that just ended.
- **Sign-in.** It started as a magic link. It became a password, then an emailed link, so the mailbox alone no longer signs anyone in.
- **The Notes.** The first version kept meetings only, and a day of ordinary writing produced an empty notebook while the same pages filled the Action List. Now every day with new writing gets its own Notes document, one section per notebook.
- **The news brief.** It began as a search per customer on topics they typed, a cost that grew with every subscriber. It became one edition a night on a fixed topic list, written once and shared.
- **The typesetting.** Typst was the plan. pdf-lib with bundled fonts replaced it, so the server needs no external binary.

**Design.** The brand, the landing page, the tablet pages and the email were designed in Claude Design and handed over as high-fidelity HTML prototypes. The tablet pages are drawn at three times the scale of the mock-ups, in grayscale for e-ink. The product began as dayMarkable and was renamed ScriptumIQ, with new artwork. The animated hero on the landing page is the logo itself, cut into pieces from the master artwork by a script, so the compass points can turn while the emblem acts as the machine.

**The stack.**

- **App framework:** TypeScript throughout, in a pnpm monorepo. Next.js serves both the public site and the signed-in service from one server. The phone app is Expo and React Native and reuses the server's typed API.
- **Tablet:** the reMarkable cloud, through `rmapi-js`, kept behind one interface so nothing else touches an unofficial API. A small Python service renders pages to images with `rmscene`.
- **Database:** Postgres through Drizzle. Everything a customer wrote, typed or set is encrypted by the application before it is written.
- **Sign-in:** written in-house. Passwords are scrypt hashes, and a session is created in exactly one place, from an emailed link.
- **Email:** Resend, for sending and for receiving. Each account has its own address that takes forwarded calendar invites, and PDF or EPUB attachments, which go straight onto the tablet.
- **Payments:** Stripe, on the website only, never inside the app.
- **Hosting:** a Hostinger VPS running Docker Compose: the app, the database and the render service.
- **AI models:** Claude Sonnet reads every changed page, through the Batch API at night and the standard API for an on-demand sync. Claude Opus re-reads only the pages Sonnet was unsure of. Claude Haiku writes the shared news brief and the crossword's words and clues.
- **Admin portal:** its own login with an emailed code, rate limited, with every action written to an append-only audit log. It shows counts, costs and ratings, never note content.
- **Tests:** Vitest for the packages and the server, against an in-memory Postgres, with fixtures rendered from my own pages. Jest for the phone app. The whole suite runs with no network and no API keys.

**The hard parts.**

- **The model reads, the code decides.** Claude turns a page image into structured data, each item with a confidence. Merging, deduplicating, carrying over and ordering the Action List is ordinary deterministic code, and the list is append-only: an item leaves only by a tick or an explicit drop. Anything read with low confidence waits in an Inbox to be confirmed.
- **Every printed page is a form, so it gets read back.** A box printed filled would be read that night as my tick, so the priority boxes are printed empty, with the current priority as a word beneath. ScriptumIQ's own documents are never fed back to the decoder, or tomorrow's run would add every printed task to the list again.
- **Accuracy per writer, without fine-tuning.** Vision models can't be fine-tuned, so each account carries context instead: a handwriting sample written from a passage tailored to the writer's own work, a lexicon of the names and acronyms they use, and the corrections they make. The printed passage is cropped off the sample before scoring, or the model reads the answer instead of the handwriting.
- **Only what changed.** Pages are compared by hash against the last run. For the daily Notes, each page's last reading is kept as keyed word fingerprints, never as text, so the report holds only the new lines.
- **One crossword, laid out by code.** A model asked to draw an interlocking grid produces letter runs it can't clue. So the model supplies words and clues, and code builds the grid, where an unintended run is impossible by construction. Everyone gets the same puzzle on the same day.
- **Webhooks keep score.** The email provider switched off the inbound endpoint after one message that could never be accepted was answered with an error on every retry for days. Now only a bad signature is refused, only a fault a retry can cure asks for a retry, and everything else is accepted and recorded as dropped.
- **A rename that keeps the data.** The name changed everywhere a customer looks. The names that hold state were kept or moved in place, because a careless rename looks exactly like losing every account, and a renamed tablet folder could have fed my own printed planners back in as handwriting.

**The machines.** Everything so far was built in Claude Code on Windows: the server, the website, and the Android app, signed and bundled there for Google Play. The iOS build is prepared for the Mac mini, with a handoff document that is where a session there starts.

## What it taught me

**Measure the model on the real job.** The cheapest model was a reasonable plan on paper and the wrong one for handwriting. A side-by-side comparison on my own pages settled it in a way an assumption never would have.

**Let the model extract and the code organize.** Keeping task state out of the model is what makes a re-run produce the same planner instead of duplicates, and what makes a bug something I can find.

**When the output is also the input, design for the loop.** Every page that goes back to the tablet can be read again. What is printed on it, and what is never read back, decided more of the design than any feature did.

**Privacy promises belong in the code.** The privacy page and the data handling sheet say exactly what is kept, encrypted and sent, and they change in the same commit as the code they describe.

**The roadmap.**

- **Web service**, the nightly planner, Action List, daily Notes and meeting emails *(live, in beta)*
- **Forwarded invites and mail-to-tablet**, meetings and documents sent to the account's own address *(live)*
- **Android app**, the Action List and calendar on the phone, with a daily reminder of what is due
- **iOS app**, built on the Mac mini from the same code
- **Connected calendars**, Google and Outlook overlaid on the planner

## Where it stands

ScriptumIQ is in beta on the web at [scriptumiq.com](https://scriptumiq.com), with a free trial. The Android app is going through Google Play, and iOS follows on the Mac mini. ScriptumIQ is an independent product and is not affiliated with reMarkable AS.
