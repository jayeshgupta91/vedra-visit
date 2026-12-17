# Entry Gate: Visitor Management System (VMS) Plan

Prepared by Vedra Tech for the client's visitor tracking requirement.

---

## 1. What we are building

A **configuration-driven Visitor Management System**. Security guards and receptionists at the gate record every visitor: who they are, who they are meeting, when they came in and when they left. The client's admin can change **what is captured and how the process works without any code changes**: fields, visitor types, approval rules, badge layout, notifications and data retention.

Key principle: **one codebase, behaviour driven by configuration.** That also lets Vedra Tech sell the same product to the next client (manufacturing, IT park, hospital, school, residential society) by changing config only.

---

## 2. Users & roles

| Role | What they do |
|---|---|
| **Super Admin** (Vedra Tech) | Creates client tenants and sites, manages licences |
| **Client Admin** | Configures forms, visitor types, gates, users, rules, reports |
| **Security Guard / Receptionist** | Check-in, check-out, prints badges, sees who is inside |
| **Host Employee** | Gets notified, approves or rejects, pre-invites visitors |
| **Visitor** (optional) | Self-registers through a pre-invite link or a kiosk |

Permissions are role-based (RBAC), and the roles themselves can be configured.

---

## 3. What is configurable (the main selling point)

| Area | Examples of what the admin can change |
|---|---|
| **Visitor form builder** | Add, remove or reorder fields; field types (text, number, phone, email, dropdown, date, photo, file, signature, checkbox); mandatory or optional; validation (regex, length) |
| **Visitor types** | Guest, Vendor, Contractor, Interview candidate, Delivery, VIP, Govt. official. Each type has its own form, approval rule and badge colour |
| **Sites / Buildings / Gates** | Multiple locations, each with its own gates and guards |
| **Approval workflow** | None, host approval, or multi-level approval; auto-approve for pre-invited visitors; timeout rules |
| **ID proof types** | Aadhaar (masked), PAN, Driving Licence, Passport, Company ID. Mandatory per visitor type |
| **Badge / Pass template** | Logo, colours, fields shown, QR code, validity time, printer size |
| **Notifications** | Channels (SMS, Email, WhatsApp), templates, triggers (on arrival, approval, overstay) |
| **Rules** | Working hours, max visit duration, overstay alerts, blocked days, max visitors per host |
| **Watchlist / Blacklist** | Blocked phone numbers or IDs, with the reason |
| **Data retention** | Auto-delete or anonymise visitor data after N days (needed for compliance) |
| **Branding & language** | Logo, theme, English, Hindi and regional languages |
| **Consent / NDA text** | Editable declaration and NDA shown before check-in |

Configs are stored as **JSON (JSON Schema) in the database**, versioned, so old visit records still render with the form that was active when they were captured.

---

## 4. Feature list (what you can offer)

### Phase 1: MVP (core, must have)
1. **Guard check-in screen** (tablet- or desktop-friendly): fills the configured form
2. **Mobile number + OTP verification** for the visitor
3. **Live photo capture** through a webcam or tablet camera
4. **ID proof capture**: photo of the ID, with the number masked
5. **Host (employee) selection** from the employee directory, with search
6. **Visitor pass / badge printing** with a QR code
7. **Check-out** by scanning the QR code or by searching
8. **Repeat visitor auto-fill**: enter the mobile number and the old details load
9. **Live "Currently Inside" dashboard**: count and list of visitors on premises
10. **Visit history & search**: by date, host, visitor type, gate
11. **Reports & export** to Excel / PDF (daily register, monthly summary)
12. **Admin configuration panel**: form builder, visitor types, gates, users
13. **Audit log**: who did what, and when

### Phase 2: Value adds (upsell)
14. **Pre-registration / invite**: host sends an invite link, the visitor fills details in advance and gets a QR code, then a fast entry at the gate
15. **Host approval** on WhatsApp, SMS or email (Approve / Reject buttons)
16. **Watchlist / blacklist** alert at check-in
17. **Vehicle entry log**: vehicle number, type, parking slot
18. **Material / asset in-out register**: laptops, tools, returnable gate pass
19. **Contractor / vendor long-term passes** with validity dates and daily attendance
20. **Digital NDA / e-signature** and safety induction video or checklist
21. **Overstay alerts** to the guard and the host
22. **Emergency evacuation / muster list**: one click shows everyone inside right now
23. **Analytics dashboard**: peak hours, visits by type, top hosts, average visit duration

### Phase 3: Enterprise (premium)
24. **Self-service visitor kiosk** at reception
25. **Face recognition** for repeat visitors
26. **ANPR** (automatic number plate recognition) camera integration
27. **Access control integration**: turnstiles, boom barriers, door locks
28. **HRMS / Active Directory sync** for the employee list
29. **Multi-site central dashboard** for groups with several plants or offices
30. **Guard mobile app** (Android) with **offline mode** that syncs when the network returns
31. **Delivery / courier management**: parcel received, notify the employee

---

## 5. Visitor flow (standard)

```
Visitor arrives at gate
   → Guard enters mobile no. → OTP verify (configurable)
   → Existing visitor? auto-fill : fill configured form
   → Capture photo + ID proof
   → Blacklist check ──(match)──► Alert guard / admin, block
   → Select host + purpose
   → Approval required? ──yes──► Notify host → Approve / Reject
   → Print badge with QR (valid till X time)
   → Visitor inside (shown on live dashboard)
   → Exit: scan QR → check-out time recorded
   → Overstay? → alert guard + host
```

Pre-invited flow: host invites → visitor fills the form online → gets a QR code → guard scans it at the gate → photo → badge. Takes under 30 seconds.

---

## 6. Recommended tech stack

| Layer | Choice | Why |
|---|---|---|
| Frontend (Admin + Guard) | **React + TypeScript + Vite**, built as a **PWA** | Runs on tablet, desktop or mobile browser; camera access; installable |
| UI kit | Ant Design or MUI | Ready-made forms and tables, fast to build |
| Dynamic forms | Render from JSON Schema (e.g. `react-jsonschema-form` or a custom renderer) | Makes the configurable form builder possible |
| Backend | **Node.js + NestJS (TypeScript)** | Structured and modular; one language across the whole stack |
| Database | **PostgreSQL** | Relational data plus **JSONB** for the dynamic form values |
| ORM | Prisma or TypeORM | Migrations, type safety |
| File storage | Local disk / **MinIO** (on-prem) or S3 (cloud) | Photos, ID images, signatures |
| Cache / queue | Redis + BullMQ | OTP, notifications, scheduled retention cleanup |
| Notifications | Adapter pattern: SMS (MSG91 / Twilio), Email (SMTP), WhatsApp Business API | Provider can be swapped by config |
| Auth | JWT + refresh tokens, RBAC | |
| Deployment | **Docker Compose** | Same setup on the client's on-prem server or on a cloud VM |

Deployment options to offer the client:
- **On-premise**: installed on the client's own server. Data stays inside the company, which security teams usually prefer.
- **Cloud SaaS** (multi-tenant): Vedra Tech hosts it and charges a monthly subscription.

---

## 7. Local folder structure

```
entry-gate/
├── PLAN.md
├── README.md
├── docker-compose.yml           # postgres, redis, minio, api, web
├── .env.example
├── docs/
│   ├── requirements.md          # client discovery answers
│   ├── api.md
│   └── config-reference.md      # every configurable key explained
├── config/
│   └── defaults/                # seed configs for a new client
│       ├── visitor-types.json
│       ├── forms/
│       │   ├── guest.form.json
│       │   ├── vendor.form.json
│       │   └── contractor.form.json
│       ├── badge-template.json
│       ├── notifications.json
│       └── settings.json        # retention, working hours, OTP on/off …
├── backend/                     # NestJS API
│   ├── src/
│   │   ├── main.ts
│   │   ├── common/              # guards, interceptors, filters, utils
│   │   ├── config/              # env config loader
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── users/           # guards, admins, roles
│   │   │   ├── tenants/         # client companies
│   │   │   ├── sites/           # sites, buildings, gates
│   │   │   ├── employees/       # hosts directory
│   │   │   ├── configuration/   # form schemas, visitor types, rules (versioned)
│   │   │   ├── visitors/        # visitor master (person)
│   │   │   ├── visits/          # check-in / check-out (each visit)
│   │   │   ├── approvals/
│   │   │   ├── invites/         # pre-registration
│   │   │   ├── badges/          # pass PDF + QR
│   │   │   ├── watchlist/
│   │   │   ├── notifications/   # sms / email / whatsapp adapters
│   │   │   ├── files/           # photo / ID upload (local / minio / s3)
│   │   │   ├── reports/
│   │   │   ├── audit/
│   │   │   └── retention/       # scheduled data purge job
│   │   └── database/
│   │       └── migrations/
│   ├── prisma/schema.prisma
│   ├── test/
│   └── package.json
├── frontend/                    # React PWA
│   ├── src/
│   │   ├── app/                 # routing, auth context
│   │   ├── components/
│   │   │   ├── DynamicForm/     # renders form from JSON schema
│   │   │   ├── CameraCapture/
│   │   │   ├── QrScanner/
│   │   │   └── BadgePreview/
│   │   ├── pages/
│   │   │   ├── guard/           # CheckIn, CheckOut, InsideNow
│   │   │   ├── host/            # MyVisitors, Invite, Approvals
│   │   │   ├── admin/           # FormBuilder, VisitorTypes, Gates, Users, Settings
│   │   │   └── reports/
│   │   ├── services/            # API client
│   │   └── i18n/                # en, hi …
│   └── package.json
└── scripts/
    ├── seed-demo-data.ts
    └── backup-db.sh
```

---

## 8. Core data model

```
tenants            (id, name, logo, plan, status)
sites              (id, tenant_id, name, address)
gates              (id, site_id, name)
users              (id, tenant_id, name, email, phone, role_id, site_ids[])
roles              (id, tenant_id, name, permissions[])
employees          (id, tenant_id, name, dept, phone, email)        ← hosts
visitor_types      (id, tenant_id, name, color, form_config_id,
                    approval_rule, max_duration_min, id_required)
form_configs       (id, tenant_id, version, schema JSONB, is_active)
visitors           (id, tenant_id, phone, name, photo_url,
                    id_type, id_number_masked, extra JSONB)          ← person
visits             (id, visitor_id, visitor_type_id, host_id, gate_in_id,
                    gate_out_id, purpose, status, check_in_at, check_out_at,
                    badge_no, form_config_version, form_data JSONB,
                    created_by)                                      ← each visit
approvals          (id, visit_id, approver_id, status, acted_at, remarks)
invites            (id, host_id, visitor_phone, valid_from, valid_to, token, status)
vehicles           (id, visit_id, number, type)
materials          (id, visit_id, item, qty, returnable, returned_at)
watchlist          (id, tenant_id, phone, id_number_hash, reason, added_by)
notification_templates (id, tenant_id, event, channel, template)
settings           (tenant_id, key, value JSONB)
audit_logs         (id, tenant_id, user_id, action, entity, entity_id, before, after, at)
```

Visit status: `PENDING_APPROVAL → APPROVED → CHECKED_IN → CHECKED_OUT` (or `REJECTED`, `EXPIRED`, `BLOCKED`).

### Example: configurable form (`config/defaults/forms/vendor.form.json`)
```json
{
  "visitorType": "VENDOR",
  "version": 1,
  "fields": [
    { "key": "fullName",    "label": "Full Name",     "type": "text",     "required": true },
    { "key": "mobile",      "label": "Mobile",        "type": "phone",    "required": true, "otp": true },
    { "key": "company",     "label": "Company Name",  "type": "text",     "required": true },
    { "key": "idType",      "label": "ID Proof",      "type": "dropdown", "options": ["Aadhaar","PAN","DL","Passport"], "required": true },
    { "key": "idNumber",    "label": "ID Number",     "type": "text",     "mask": "last4", "required": true },
    { "key": "photo",       "label": "Photo",         "type": "camera",   "required": true },
    { "key": "vehicleNo",   "label": "Vehicle No.",   "type": "text",     "required": false },
    { "key": "laptopCarry", "label": "Carrying Laptop?", "type": "checkbox" }
  ],
  "approval": { "mode": "HOST", "timeoutMinutes": 10, "onTimeout": "NOTIFY_ADMIN" },
  "badge": { "color": "#F59E0B", "validityHours": 8 }
}
```

---

## 9. Security & compliance (important in India)

- **DPDP Act 2023**: take visitor **consent** before data capture, state the purpose, allow data deletion, and set a **retention period** (e.g. auto-delete after 90/180 days).
- **Aadhaar**: never store the full Aadhaar number. Store **only the last 4 digits** (masked) and avoid storing the Aadhaar card image unless the client insists and has a legal basis for it.
- Encrypt sensitive fields at rest; HTTPS everywhere.
- Hash ID numbers for watchlist matching.
- Role-based access: guards see only their site; hosts see only their visitors.
- Full audit trail; daily DB backups.
- Photo URLs are signed and expire; no public image links.

---

## 10. Questions to ask the client (discovery)

1. How many sites and gates? How many visitors per day (average and peak)?
2. Visitor types they deal with? Which details must be captured for each?
3. Is host approval needed before entry? For which visitor types?
4. Hardware available at the gate: tablet, PC, webcam, badge printer (thermal / A4), QR scanner?
5. Internet reliability at the gate? (decides whether offline mode is needed)
6. On-premise server or cloud?
7. Notifications: SMS, email, WhatsApp? Do they already have a provider?
8. Is there an existing HRMS / employee directory to sync with?
9. Vehicles, materials and contractors: do these need tracking too?
10. How long must records be kept? Any audit or ISO requirements?
11. Integration with turnstiles or boom barriers now or later?
12. Languages needed for guards?

---

## 11. Delivery roadmap (indicative)

| Phase | Scope | Duration (approx.) |
|---|---|---|
| 0. Discovery & design | Requirements, UI wireframes, config model sign-off | 1 week |
| 1. MVP | Features 1–13, single site, on-prem Docker install | 5–6 weeks |
| UAT & go-live | Guard training, pilot at one gate | 1–2 weeks |
| 2. Value adds | Features 14–23 | 4–6 weeks |
| 3. Enterprise | Features 24–31, depending on what is picked | As scoped |

---

## 12. Commercial packaging ideas

| Plan | Includes |
|---|---|
| **Basic** | Check-in/out, photo, badge, live list, reports, form configuration |
| **Standard** | Basic + pre-invite, host approvals, WhatsApp/SMS, vehicles & materials, watchlist, analytics |
| **Enterprise** | Standard + multi-site, kiosk, face recognition / ANPR, access control, HRMS sync, offline app |

Pricing models to choose from:
- **On-prem**: one-time licence + implementation fee + yearly AMC (support and updates).
- **SaaS**: per site or per gate, per month, billed yearly.
- Hardware (tablet, printer, scanner) as a pass-through or a bundled kit.

---

## 13. Next steps

1. Share this feature list with the client and run the discovery questions (section 10).
2. Freeze the MVP scope and the visitor types / fields.
3. Make clickable wireframes (guard check-in, live dashboard, admin form builder).
4. Scaffold the repo using the folder structure in section 7 and start the MVP.
