# server-notify: Telegram alerts for any Linux server

A small, standalone tool. It sends messages to a Telegram chat and watches basic server health.
It has no link to any one project: copy this folder to another project or server and use it there.
Vedra Visit uses it for its backup reports and app checks, and other apps on the same server can use it too.

| Part | Installed as | What it does |
|---|---|---|
| `server-notify.sh` | `/usr/local/bin/server-notify` | Sends one message: `server-notify send --level error --project "My App" -- "text"` |
| `server-watch.sh` | `/usr/local/bin/server-watch` (cron every 5 min) | Disk, memory, PostgreSQL, HTTP URLs, PM2 apps and project checks. Messages only when something changes |
| `install.sh` | | Installs both, the cron entry and logrotate. Safe to run again: it never overwrites your config or token |

Needs Debian or Ubuntu, bash, curl and jq (`install.sh` installs curl and jq).

## Set up on a server (5 minutes)

1. **Create the bot.** In Telegram, open **@BotFather**, send `/newbot` and pick a name. Copy the **token** it gives you.
   Treat it like a password: anyone with it can post as your bot.
2. **Create the chat.** Make a Telegram group (for example "Server Alerts"), add the bot to it and send any message in the group.
   You can add teammates to the group later.
3. **Install:** copy this folder to the server, then run `sudo bash install.sh`.
4. **Add the token on the server yourself**, so it never travels by chat or e-mail:
   `sudo nano /etc/server-notify/telegram.secrets` and fill in `NOTIFY_TELEGRAM_TOKEN=<token>`.
5. **Find the chat id:** `sudo server-notify chats` lists the chats the bot has seen. Put the group id, minus sign included, in
   `/etc/server-notify/notify.conf` as `NOTIFY_TELEGRAM_CHAT_ID=-100…`.
6. **Test:** run `sudo server-notify test`. A message should arrive in the group.
7. **Optional, but it is the only alert you get if the whole server dies:** create a free check at healthchecks.io
   (period 5 min, grace 10 min), connect its Telegram integration to the same group, and put its ping URL in
   `/etc/server-notify/watch.conf` as `WATCH_HEARTBEAT_URL=`.

Check the watcher without sending anything: `sudo server-watch --dry-run`.

## How alerts behave

- **Alerts only on change.** A problem is reported when it has been seen on 2 runs in a row (about 10 minutes), so an app restart does not raise an alarm.
  "Resolved" is sent when the problem clears. While it lasts, a reminder is sent every 6 hours.
- **Telegram unreachable:** the message is queued in `/var/lib/server-notify/queue` and sent, marked "(delayed)", on the next call.
- **Planned maintenance:** set `NOTIFY_ENABLED=0` in `notify.conf` to silence all messages.

Example messages:

```
🔴 Vedra Visit · vps-x6r2
Disk / 91% used, 1 GB free (since 19 Dec 14:05 UTC)

✅ vps-x6r2
Resolved: Disk / 72% used, 5 GB free (lasted 2 h 10 min)
```

## Adding a project (no change to this tool)

1. **URLs and PM2 apps:** add `/etc/server-notify/watch.d/<project>.conf` (root 600):
   ```
   WATCH_HTTP+=" myapp-api=http://127.0.0.1:3000/health"
   WATCH_PM2+=" myuser:myapp-api"
   ```
2. **Own checks:** add an executable `/etc/server-notify/checks.d/<project>`, owned by root and not writable by others.
   It must print one line per check, in this form: `key|ok|warn|crit|message`. For example:
   `myapp-backup|crit|My App: no successful backup for 30 h`
3. **From your own scripts:** call `server-notify send --level ok --project "My App" -- "Nightly job done: 120 rows"`.
   Levels are `info`, `ok`, `warn` and `error`.

## Security

- The token sits only in `/etc/server-notify/telegram.secrets` (root 600). curl reads it from stdin, so it never appears in `ps`.
- Config files and checks are run as root, so they are skipped unless owned by root and not writable by group or others.
- **Messages go to an outside service (Telegram): send status and counts only, never personal data**
  (no names, phone numbers or ids of people).
- **To move to a new server:** copy this folder, run `install.sh`, put the token back, and copy `notify.conf`, `watch.conf` and `watch.d/` over.
  The same bot and group keep working.
