# DoneX

Your AI-enabled task companion — tasks, notes, a sorted inbox and a morning briefing, on your own server.

- **Tasks** with plain-English quick add, projects, tags, subtasks, recurrence
- **A shared list and calendar** ("Ours"): your partner signs in with their own PIN and sees nothing else
- **Morning briefing**, and a **weekly review** with streaks
- **Keep-style notes & checklists**
- **Unified inbox** with AI triage, fed by Gmail + an SMS webhook
- **Google Calendar** awareness
- **Push reminders**
- **Installable PWA** that also works offline, dark/light
- **AI chat, voice and nearby errands** — these three start switched off; turn them on in Settings → Features

Next.js 15 (App Router, TypeScript, strict) + SQLite (`better-sqlite3`) + Tailwind CSS.
Ships as a single Docker image with `output: "standalone"` — no external database, no
required third-party services beyond your own AI provider key.

## Quick start (local)

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. First run creates your PIN.

## Deploy on Railway

1. Push this repo to GitHub.
2. Railway → New Project → **Deploy from GitHub repo**.
3. Add a **Volume**, mount path `/data`.
4. Service Variables: `APP_URL=https://<your-domain>` (set this after Railway assigns
   a domain — Settings → Networking → Generate Domain) and your AI key (next section).
   Leave `DATA_DIR` out: the image already sets it to `/data`.
5. Deploy, open the URL, create your PIN.

> SQLite lives on the volume — run **one replica only**, don't scale horizontally.

> Railway switches to a new version only once `/api/health` answers, and that needs a
> database that opens, so a broken version never replaces a working one. If the
> database file itself is ever damaged, no new version gets through either. Then open a
> shell in the running service with [`railway ssh`](https://docs.railway.com/cli/ssh),
> move `donex.db`, `donex.db-wal` and `donex.db-shm` out of `/data`, and restart it.
> DoneX starts empty; once you have created a PIN, Settings → Backups still lists the
> backups kept in `/data/backups`.

## Connect your AI

The app reads AI keys from environment variables and never takes one itself. In Railway,
open your DoneX service → **Variables** and add the ones you use: `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or `CUSTOM_AI_API_KEY` for an OpenAI-compatible
endpoint (OpenRouter, a local server, etc). Then press **Deploy**: Railway holds a
changed variable back until you do. Locally, copy `.env.example` to `.env.local`
and fill them in there, without the `#` in front.

Then pick the provider, the model and a backup in Settings → AI models, and press
**Save and test**.

## Install on your phone

- **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install**.
- **iPhone (Safari):** Share → **Add to Home Screen**.
- Push notifications on iOS need iOS 16.4+ and the installed (Home Screen) app —
  they don't work in the Safari tab.

## Google Calendar & Gmail

Connect Google in Settings to see today's calendar events on Today and in your
briefing, and to pull unread inbox mail into DoneX's inbox for AI triage.

Setup walkthrough: [docs/SETUP-GOOGLE.md](docs/SETUP-GOOGLE.md)

## Text-message capture

Forward SMS messages into your DoneX inbox from an Android phone (MacroDroid/Tasker
→ webhook), so texted reminders and errands show up for AI triage alongside email.

Setup walkthrough: [docs/SETUP-SMS.md](docs/SETUP-SMS.md)

## Voice

Walk mode (Settings → Features) uses your browser's own speech recognition and system
voices. The browser may send what you say to its maker to turn it into text; Chrome
sends it to Google. Works best in Chrome on Android. **Hands-free** keeps listening
after each reply.

## Data & backup

- **Settings → Backups** saves everything each Sunday evening, on the server: tasks,
  projects, notes, inbox, history, briefings, reviews, chats, triage lessons, token
  usage, settings and the Google connection. **Download** one to keep a copy elsewhere,
  and treat that file like a password. **Add from a file** puts it back on the list, and
  from there you can restore it with or without its settings.
- **Settings → Data → Export JSON** holds tasks, projects, notes, history and inbox only.
  It is the only file **Import** reads.
- **Copying the database by hand:** stop the app first. Copy `donex.db` from `$DATA_DIR`
  together with `donex.db-wal` and `donex.db-shm` if they are there; the latest changes
  can still be in the `-wal` file. Before you put files back, delete the old three, so an
  old `-wal` never sits beside a restored `donex.db`. **Download** in Settings → Backups
  is the easier way.

## Development

| Script | What it does |
|---|---|
| `npm run dev` | Start the dev server |
| `npm run build` | Production build (`output: "standalone"`) |
| `npm run start` | Run the production build locally |
| `npm test` | Run the test suite (Vitest) |

How the code is laid out: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Security notes

- Two PINs, yours and your partner's, scrypt-hashed, with rate-limited login attempts.
  Your partner's opens the shared list and nothing else.
- AI provider keys come only from environment variables. Google credentials are stored
  in the SQLite database. Settings shows only whether a key or secret is set and its last
  four characters. A downloaded backup does hold the Google ones.
- Sessions use an httpOnly cookie.
- Put DoneX behind HTTPS — Railway does this for you automatically.
