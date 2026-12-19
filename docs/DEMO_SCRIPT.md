# Vedra Visit: client demo script (2026-12-18, 13:00)

Click-by-click guide for the presenter. About 15 minutes plus questions.
The story and the reasons behind it are in [DEMO_PLAN.md](DEMO_PLAN.md); this file is what you do and say.

---

## 1. Before the demo

### The night before / morning (≈ 15 min)

1. **Reset the demo data** so the numbers are clean (repo root, Git Bash or PowerShell):
   ```
   # stop the API first (Ctrl+C in its terminal, or Stop-Process -Id <pid>)
   npm run db:reset
   npm run db:migrate
   npm run db:seed
   npm run build -w @entrygate/api
   npm run dev            # API :4100 + web :5173
   ```
   On the live server instead: `SEED=1 DEMO_PASSWORD=… DOMAIN=visit.vedratech.com bash deploy/vps/deploy.sh` (see deploy/vps/README.md). **The live site uses your own DEMO_PASSWORD for every login (hosts and director too), not Demo@1234.**
2. **Give Rahul a photo** (so the repeat-visitor scene shows "we already have his photo"): check in `9876543210` once as the guard with a real photo, approve as Asha (E001), then check him out. This is also your rehearsal.
3. Open the browser windows (section 2) and log in. Allow the **camera** and turn on **"Enable alerts"** on the host window (one tap; needed for the ring sound).
4. Laptop: charger in, notifications/Do-Not-Disturb on, volume up (for the ring), zoom 100–110 %.
5. Have a phone ready if you show the host on a phone (live site only: the phone needs HTTPS).

### Accounts

One login screen for everybody: **"Email or mobile number" + password** (no organisation, no PIN).

| Role | Email | or mobile | Local password |
|---|---|---|---|
| Admin | `admin@demo.local` | | `Demo@1234` |
| Security supervisor | `security@demo.local` | | `Demo@1234` |
| Guard | `guard@demo.local` | `9820011010` | `Demo@1234` |
| Auditor | `auditor@demo.local` | | `Demo@1234` |
| Host | `asha@demo.local` (E001 Asha Rao, Management) | `9820011001` | `Demo@1234` |
| Director (admin + host) | `director@demo.local` | `9820011006` | `Demo@1234` |

Other hosts: `vikram@` (Engineering, 9820011002), `priya@` (Finance, …003), `rahul@` (HR, …004), `neha@demo.local` (Sales, …005). The director lands on the host screens by default and uses **Switch screen** to reach the admin or gate screens. Reopening the app returns to the screen last used on that device (clear site data to reset).
Repeat visitor: **9876543210, Rahul Sharma, ABC Traders (Vendor)**.

---

## 2. Screen setup

| Window | What | Why |
|---|---|---|
| A: Chrome, normal | **Guard** (tablet-sized window, or the actual tablet) | The gate |
| B: Chrome **incognito** (or the phone) | **Host Asha** (`asha@demo.local` or `9820011001`) | One login per browser profile: the guard and host must be in different profiles |
| C: Chrome normal, second tab | **Admin** (log in after the guard scenes, or use Edge) | Configuration, reports, audit |

> Tip: if Admin and Guard are in the same normal profile, logging in as one logs out the other. Use Edge or a second Chrome profile for Admin.

---

## 3. The story

### Opening (30 s)
"Today a guard writes visitors in a register. Nobody knows who is inside, hosts are called on the phone, and nothing can be audited.
**Vedra Visit**: smart visits, seamless check-ins. Every visitor is photographed, approved by the person they visit, badged, and every action is recorded."

### Scene 1: Make it yours (Admin, 2 min)
1. Admin → **Config Studio** → Visitor types → **Vendor** → Form.
2. **Add field** → label "Laptop serial no.", type Text, not required → **Publish**. Point out the toast and the version number going up.
3. Tab **Visitor identifier**: show the choices (Mobile / Email / Government ID / Custom like "Employee code"). Leave it on **Mobile**.
   - Say: *"No code change. Each of your sites can capture what it needs, and every change is versioned and audited."*

### Scene 2: First-time visitor (Guard, 2 min)
1. Guard → **Check-in** → type a new mobile (e.g. `9812345678`).
2. Type **Vendor** → **photo** (camera) → the new "Laptop serial no." field is there → fill it.
3. Host: type "Asha" → **Asha Rao** → purpose chip "Meeting" → review → consent tick → **Check in**.
   - Say: *"Guided steps, big buttons, works on any tablet or phone."*
   - Note the **badge number** shown later (e.g. `HQ-261218-0001`): you search the audit log with it in Scene 10.
   - Use **Vendor** (or Contractor) here: those types need host approval. **Guest enters directly** without approval, which is itself a talking point: *"approval is a per-type setting"*.

### Scene 3: Host approval (Host window, 1 min)
1. Window B rings full-screen with the visitor's **photo**, name, company, purpose.
2. Tap **Approve**.
   - Say: *"No WhatsApp, no email, no phone call. The person being visited approves from their own phone, and the guard never decides alone."*
   - If asked "what if the host doesn't answer?": after 60 s the guard can **Call host**; the guard sees "Ask a supervisor", and a security supervisor (security@demo.local) sees **Admit without approval**, which needs a written reason and goes into the audit trail.

### Scene 4: Badge (Guard, 30 s)
1. The guard screen turns **green** → badge with **QR code** and badge number → **Print**.

### Scene 5: Repeat visitor (Guard, 1 min)
1. **Check-in** → `9876543210` → the card shows **Rahul Sharma, his photo, visit count, last host**.
2. **Same as last time** → review → **Check in** (a few taps; no new photo needed).
   - Say: *"Regular vendors are through in seconds. You can identify visitors by mobile, email, government ID or your own code: it's a setting."*
3. Approve in window B.

### Scene 6: Who is inside (Guard, 1 min)
1. **Inside now**: everyone inside with host and time. **Arun Nair is in red: overstaying** (stayed longer than his visitor type allows).
2. **Emergency list** → print view.
   - Say: *"In an evacuation, you know exactly who is in the building and who their host is."*

### Scene 7: Check-out (Guard, 30 s)
1. **Check-out** → scan the badge QR with the camera (or search the name) → **Check out**.
2. Optional: scan the same badge again → refused (a badge can't be reused).

### Scene 8: People (Admin, 1 min)
1. Admin → **Users**: one list of everybody (guards, hosts, admins, auditors); set or reset a password, lock/unlock.
2. Add a user with role **Host** (or any role with **Receives visitors** on), an email or mobile and a password. They can sign in and approve visitors at once; deactivate them and they disappear from the guard's host list. **Import users** loads a CSV of hosts.

### Scene 9: Management (Admin, 1.5 min)
1. **Dashboard**: today's visitors, inside now, overstays, 7-day chart.
2. **Reports** → last 14 days: by type, by day, by hour, top hosts → **Export to Excel** (mobile numbers masked).

### Scene 10: Trust (Admin or Auditor, 2 min)
1. **Audit log**: every login, check-in, approval, check-out, configuration and user change, with who, when, from where.
2. Search the **badge number** from Scene 2/4 (audit records are labelled by badge, not by visitor name: privacy) → open the visit **timeline**: approval requested → approved → checked in → checked out.
3. **Integrity check** → **OK**.
   - Say: *"The audit trail is tamper-evident: each record is chained to the previous one with a cryptographic hash. If anyone edits the database directly, this check fails. Even viewing a visitor's photo or exporting a report is recorded."*

### Scene 11: It's an app (30 s)
1. Browser menu → **Install Vedra Visit** (or on the phone: Add to Home screen). Opens full-screen like a native app.
2. Optional: preferences → dark / high-contrast theme.

### Close (1 min)
"Everything you saw is configuration: visitor types, forms, identifiers, approvals, durations, users. It runs on a small server and works on the phones and tablets you already have. Next steps: we take your list of sites, gates, visitor types and employees, and set it up for you."

---

## 4. If something goes wrong

| Problem | Do this |
|---|---|
| Host window doesn't ring | Check window B is logged in as Asha (E001) and "Enable alerts" was tapped; open **Approvals** there and approve from the list |
| Camera blocked | Click the camera icon in the address bar → Allow; or use the file-picker fallback on the photo step |
| Logged out in one window | The guard and host share a browser profile: use incognito/another browser for the host |
| "Too many attempts" at login | Wait 1 minute (rate limit), or log in as security@demo.local |
| "Too many wrong passwords. Please wait …" | Wait the time shown (it starts at 1 second and grows up to 5 minutes; the account is never locked, ADR-047), sign in from another device, or Admin → Users & hosts → Unlock |
| "Only JPEG, PNG or WebP photos" | A HEIC photo from an iPhone gallery was picked: take the photo with the app camera instead |
| Numbers look odd (dashboard) | Data from rehearsals: reset with section 1 step 1 |
| Typing `EMP0042` (or another code) shows a repeat visitor | It already exists from testing: use a new value, or reset the data |
| Something else breaks | Move on: "Let me show you the reports meanwhile", and come back |

## 5. Questions the client may ask

- **"Can it work without internet?"** The app installs and shows an offline banner; check-in needs the server. Offline queueing is on the roadmap.
- **"WhatsApp / SMS / email approvals?"** Supported by the design; switched on when you have a provider account. Today: app ring, which costs nothing.
- **"Multiple gates and sites?"** Yes: each gate is selected on the guard device; reports filter by site.
- **"Aadhaar / ID numbers?"** Stored only masked (last 4) with a one-way hash for matching; never in full.
- **"Blacklist?"** Yes: watchlist with ALERT (warn the guard) or BLOCK (refuse entry), matched on mobile or ID.
- **"Our own logo and colours?"** Yes, per client (branding settings).
- **"Hosting?"** Our cloud (visit.vedratech.com) or your own server.
