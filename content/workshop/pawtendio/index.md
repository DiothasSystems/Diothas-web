---
name: Pawtendio
subtitle: Your pet's care routine, handed to the sitter as a live checklist.
status: BETA
tags: ANDROID · iOS · WEB
liveUrl: https://pawtendio.com
liveLabel: Visit pawtendio.com
icon: icon.png
monogram: P
variant: cyan
order: 10
summary: >
  A pet Parent writes the care routine once, and the sitter gets it as a daily
  checklist for the dates of the trip. Check-offs, photos and questions come
  back to the Parent while they are away.
draft: false
---

Leaving a pet with a sitter usually means a page of notes on the counter, a run of text messages, and a Parent who spends the trip wondering whether the evening medication happened. Pawtendio turns the care routine into a checklist the sitter works through each day. The Parent writes each pet's feeding, medication, walks and quirks once. Before a trip they invite a sitter for its dates, and every check-off, photo and question comes back to them while they are away. The sitter sees the house and the pets only for the dates of the trip, and the house codes only once it starts. This page is about how it was built.

## How it was built

**Requirements first, then a decision log.** The requirements were written in [PrismPRD](/workshop/prismprd/): 52 of them, covering the app, security and the operations portal, each with acceptance criteria. Each requirement maps to at least one test. Where the build departed from them, the change went into a separate decision log, which overrides the PRD wherever the two disagree. It holds 43 decisions so far. The departures that mattered most:

- **Sitter reminders.** The PRD asked for an email for every missed task. The build sends a push for each one and a single daily email to the sitter, at an hour they choose.
- **Trip photos.** They are deleted a day after the trip ends, not kept for the rest of it, and the Parent can download any photo before then.
- **Sitter invites.** They began expiring after 24 hours. Sitters accept late, so an invite now stays open until the trip ends.
- **What is free.** Signing up as a sitter and then adding pets quietly gave away Parent features. The line between free and subscribed was redrawn, and the database enforces it.
- **Planning a trip.** "Invite a sitter" became "Plan trip": dates, pets, and a day plan where the Parent can change a single day without touching the pets' everyday schedule. The sitter comes last, by email or by a link the Parent texts themselves.

**Design.** The brand and the screens arrived as a design system and a set of screen artboards, handed to Claude Code as a written guide in tokens rather than values. The visual language comes from the logo: a sage shield, a clipboard with olive checks, a clay paw with a heart, on warm cream paper. The guide sets the rules the code has to keep: one clay element per screen, no strikethrough on finished tasks, and two themes, Meadow and Evening, at phone, iPad and web widths. The UI calls the owner "Parent" everywhere, in English, Spanish, French and Brazilian Portuguese. Claude drafted the translations for native speakers to review.

**The stack.**

- **App framework:** Expo and React Native with Expo Router and TypeScript. One codebase builds Android, iOS and the web app for subscribers at [app.pawtendio.com](https://app.pawtendio.com).
- **Database:** Supabase Postgres, with row-level security on every table, Storage for photos, and Realtime so a Parent's edit reaches the sitter within seconds.
- **Sign-in:** Supabase Auth, with an optional emailed two-step code and Face ID or fingerprint unlock on the phone.
- **Email:** Resend, for invites, sign-in codes and the sitter's daily summary. Push notifications go through Expo Push.
- **Hosting:** Hostinger serves the Astro marketing site, the web app and the admin portal, and redeploys all three on every merge to main. Mobile builds run on EAS.
- **Payments:** one annual household subscription through the stores, with RevenueCat in between. Sitters are always free.
- **AI models:** none in the product. Claude wrote the code, the translations and the first drafts of the legal pages.
- **Admin portal:** a small Node server, built to the Diothas SaaS admin portal standard from the first release.
- **Tests:** the real migrations load into PGlite, Postgres compiled to WebAssembly, so every rule can be tested as a sitter, a Parent, a stranger or the server with no cloud project. The admin portal and the app have their own suites, and CI runs all of it on every pull request.

**The hard parts.**

- **Access that opens and closes on time.** A sitter can read a household's pets only between the trip's start and end. The database enforces that window, not the app, and every table has a test proving that a sitter can't read outside it and that one household can't read another.
- **Secrets with a start time.** Lockbox, alarm and Wi-Fi codes are encrypted in the database and stay hidden from the sitter until the trip begins.
- **Photos that leave on schedule.** Trip photos sit in a private bucket and are served through short-lived links. Each pet is limited to three uploads a day, a limit the server enforces. A logged job deletes the photos and their records after the trip, and the deletion shows in the audit log.
- **Jobs that can't run twice.** The [Air Savvy](/workshop/air-savvy/) lesson was that a host can run two copies of a scheduled job. Nothing here is scheduled on the web host. Every job runs in the database and claims its time slot first.
- **Mail only if the change happens.** Emails and pushes are written to an outbox inside the same transaction as the change they announce. If the change rolls back, nobody hears about something that didn't happen. That pattern, and the admin portal's emailed code, came from [ScriptumIQ](/workshop/scriptumiq/).
- **One notice for many edits.** When a Parent changes today's plan mid-trip, the sitter gets one push about two minutes after the last edit, not one per change.
- **An admin sign-in that hides the email.** The portal requires an authenticator app, with recovery codes and an emailed code as fallback. Admins sign in with a username, so the address that receives those codes is never typed in or shown on screen.

**The machines.** Everything so far was built in Claude Code on Windows: the app, the database, the site and the portal, with the Android builds made on EAS and uploaded to Google Play. The layout and many patterns were copied from [Curricle](/workshop/curricle/), which runs the same stack. The iOS listing is set up, and the iOS build comes from the Mac mini.

## What it taught me

**Enforce the rule where the data lives.** The free-versus-paid gap was invisible in the app and obvious in the database. Every limit (time windows, photos, invite expiry, retention) now lives in the database or a server function, and the app only shows the result.

**Keep the PRD, and log the departures.** Rewriting requirements as the build changes them loses the reason for each change. A numbered decision that says what it amends keeps both the old rule and why it moved.

**The store can ask for code you don't use yet.** Google Play wouldn't take a subscription until the app bundled a current billing library. The subscription screen waits for beta feedback, so the library shipped first, unused.

**Copy the sister projects, scars included.** Curricle gave the structure, Air Savvy the duplicate-job lesson, and ScriptumIQ the outbox and the admin sign-in. Most of what was hard here had already been hard somewhere else.

**Set the launch price on the high side.** Lowering a subscription price later needs nothing. Raising it needs store notices and sometimes each subscriber's consent.

**The roadmap.**

- **Website** at pawtendio.com *(live)*
- **Web app** for subscribers at app.pawtendio.com *(live)*
- **Android beta** through Google Play testing, with free access for invited testers *(live)*
- **In-app subscription** through RevenueCat, once the beta testers have reported
- **iOS release** on the App Store, built on the Mac mini
- **Public release** on Google Play and the App Store

## Where it stands

Pawtendio is in beta. The site is live at [pawtendio.com](https://pawtendio.com), and the Android app is with invited testers through Google Play. The subscription and the iOS release come next, shaped by what those testers report.
