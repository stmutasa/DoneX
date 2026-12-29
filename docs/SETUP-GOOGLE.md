# Connect Google Calendar & Gmail

DoneX uses your own Google Cloud OAuth client — no shared app, no third-party
relay. Tokens are stored only in your DoneX database and its backups.

## 1. Create a Google Cloud project

1. Go to [console.cloud.google.com](https://console.cloud.google.com).
2. Top bar → project picker → **New Project**.
3. Name it `DoneX` → **Create**.

## 2. Enable the APIs

1. Left sidebar (or search bar) → **APIs & Services** → **Library**.
2. Search for **Google Calendar API** → **Enable**.
3. Search for **Gmail API** → **Enable**.

## 3. Configure the OAuth consent screen

1. **APIs & Services** → **OAuth consent screen**.
2. User type: **External** → **Create**.
3. App name: `DoneX`. Fill in your own email for support/contact.
4. Scopes step: you can skip adding scopes here — DoneX requests them directly
   at connect time (see below).
5. Test users step: add **your own Google account**.
6. Save. The app stays in **Testing** mode — that's fine for personal use.

> **Testing mode note:** refresh tokens for apps in Testing mode expire after
> **7 days**, so Google will silently disconnect DoneX weekly and you'll need
> to reconnect. To avoid that, go back to the OAuth consent screen (Google also
> calls it **Audience**) and click **Publish App**. An unverified app is fine for
> personal use — Google's verification review is only required for apps used by
> the public. After publishing, connecting will show an "unverified app" warning
> screen; click **Advanced** → **Go to DoneX (unsafe)** / **Continue** to proceed.
> This warning is expected and safe to dismiss for your own app.

## 4. Create OAuth credentials

1. **APIs & Services** → **Credentials** → **Create Credentials** →
   **OAuth client ID**.
2. Application type: **Web application**.
3. Name: anything, e.g. `DoneX web`.
4. Under **Authorized redirect URIs**, add:

   ```
   https://YOUR-APP-DOMAIN/api/google/callback
   ```

   Replace `YOUR-APP-DOMAIN` with your real Railway domain. This must match
   **exactly** — including `https://` and no trailing slash.

   Also add, for local development:

   ```
   http://localhost:3000/api/google/callback
   ```

5. **Create**. Copy the **Client ID** and **Client Secret** shown.

## 5. Connect in DoneX

1. Open DoneX → **Settings** → **Google Calendar & Gmail**.
2. Paste the **Client ID**. It saves itself when you leave the box.
3. Paste the **Client secret** and tap **Save secret**.
4. Tap **Connect Google**. The button reads **Add credentials first** until both
   are saved.
5. You're sent to Google's consent screen. Sign in, and if you see the
   unverified-app warning, click **Continue**.
6. Approve the requested permissions. You're redirected back to DoneX,
   connected. Your mail is checked once an hour from then on; the switch is
   **Scan Gmail hourly**.

**Places on tasks (optional).** In the same Google Cloud project, enable
**Places API (New)**, then make a key under **Credentials** → **Create
Credentials** → **API key**. Paste it into **Maps API key** at the bottom of the
same DoneX page and tap **Save key**; tasks can then carry a place, and Nearby
can sort them by distance.

## Scopes used

| Scope | Why |
|---|---|
| `calendar.events` | Read your events for Today, the briefing, trips and the shared calendar, and newly added ones to tell that something in the inbox has been booked. DoneX never creates or changes an event. |
| `gmail.readonly` | Read the mail that is triaged into the DoneX inbox: unread mail in your inbox from the last 7 days, without what Gmail files under Promotions and Social. Change the search under **Which mail gets pulled in**. To tell what you have already taken care of, triage also looks at the mail you sent in the last two weeks and, while Gmail import is on, at the mail you got in that time, read or not (again without Promotions and Social). The subject and first lines of what may be about a waiting item, and of your latest sent mail, go to your AI provider. Read-only — DoneX never sends or deletes mail, or marks it as read. |

(DoneX also requests `openid` + `email` at connect time, only to show which
Google account is connected.)

## Troubleshooting

**`redirect_uri_mismatch`**
The redirect URI DoneX sent doesn't exactly match one in your OAuth client.
Check scheme (`https://`), host, and that there's no trailing slash. Local
dev must use `http://localhost:3000/api/google/callback` exactly.

**"The Google connection expired" (`invalid_grant`) after a week**
Your OAuth client is still in Testing mode — refresh tokens expire after 7
days. Go to the OAuth consent screen and **Publish App** (see step 3), then tap
**Reconnect Google** in DoneX → **Settings** → **Google Calendar & Gmail**.

**`403 access_denied` on the consent screen**
Your Google account isn't listed as a test user yet (only matters while the
app is in Testing mode). Add it under OAuth consent screen → Test users, or
publish the app.
