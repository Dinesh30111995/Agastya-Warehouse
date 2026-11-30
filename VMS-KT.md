# VMS Module — Knowledge Transfer

**Volunteer Management System** (`Agastya_v2/vms`)

Everything below was read from the source in `Agastya_v2/vms` and verified against live
data in the `agastya_db` schema. Row counts are actual counts, not estimates.

---

## Contents

1. [What VMS is for](#1-what-vms-is-for)
2. [The spine: three tables](#2-the-spine-three-tables)
3. [Unique constraints are the business rules](#3-unique-constraints-are-the-business-rules)
4. [The weekly cycle](#4-the-weekly-cycle)
5. [Lookup tables](#5-lookup-tables)
6. [Onboarding documents](#6-onboarding-documents)
7. [Where the code lives](#7-where-the-code-lives)
8. [Gotchas](#8-gotchas)
9. [Data quality warning](#9-data-quality-warning)
10. [Verified numbers](#10-verified-numbers)
11. [Suggested first tasks](#11-suggested-first-tasks)

---

## 1. What VMS is for

Agastya recruits external volunteers — mostly students and freelancers — to teach science
in schools. VMS manages the whole lifecycle:

> sign up → train → assign to a school → **report every week what you taught** → verify

That weekly report is the heart of the system. It is how Agastya evidences its reach to
donors, so most of the schema exists to capture and validate it.

---

## 2. The spine: three tables

Almost everything hangs off this chain:

```
Opportunity          TXN_OPPORTUNITY                   147    "Teach physics in Bangalore, Jun-Dec"
    │
Volunteer            MST_VOLUNTEER                  34,410    the person
    │
    └── VolunteerAssignment
                     TXN_VOLUNTEER_ASSIGNMENT       35,679    this person doing that opportunity
            │
            └── VolunteerPeriodicData
                     TXN_VOLUNTEER_PERIODIC_DATA    95,577    one week of that assignment
```

Read it as:

| Entity | Means |
|---|---|
| **Volunteer** | the person |
| **Assignment** | a job that person took |
| **PeriodicData** | one week of that job |

> **Key consequence:** a volunteer is **not** directly linked to their weekly reports.
> `TXN_VOLUNTEER_PERIODIC_DATA` has no `VOLUNTEER_ID`. You can only reach a volunteer
> via `VOLUNTEER_ASSIGNMENT_ID`. This catches out everyone new to the module.

```sql
-- Correct: two hops to get from a weekly report to the person
SELECT v.NAME, p.WEEK_END_DATE, p.BOYS, p.GIRLS
  FROM TXN_VOLUNTEER_PERIODIC_DATA p
  JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.ID = p.VOLUNTEER_ASSIGNMENT_ID
  JOIN MST_VOLUNTEER v           ON v.ID = a.VOLUNTEER_ID;
```

All 95,577 periodic rows join cleanly through to a volunteer — no orphans.

---

## 3. Unique constraints are the business rules

The fastest way to understand a Django schema is to read `unique_together`. It tells you
what the system considers "the same thing".

```python
class VolunteerAssignment:
    unique_together = (('VOLUNTEER', 'OPPORTUNITY', 'ENGAGEMENT_NO'))

class VolunteerPeriodicData:
    unique_together = (('VOLUNTEER_ASSIGNMENT', 'WEEK'), ('VOLUNTEER_AUTH_KEY',))

class Volunteer:
    unique_together = (('EMAIL',), ('IV_ID',))
```

Translated:

- **A volunteer can take the same opportunity more than once**, distinguished by
  `ENGAGEMENT_NO`. In practice this is *always 1* — the feature exists but is unused.
  Repeat volunteers get a second assignment row instead:

  | Assignments per volunteer | Volunteers |
  |---|---|
  | 1 | 33,102 |
  | 2 | 1,218 |
  | 3 | 37 |
  | 4 | 4 |
  | 5 | 1 |
  | 9 | 1 |

- **One report per assignment per week.** This is what stops the weekly mailer sending
  twice — the scheduler relies on it.
- **Email identifies a volunteer.** One person, one email address.

---

## 4. The weekly cycle

This is the most important flow in the module. A cron job runs:

```
vms_generate_weekly_feedback_link.sh
  └── manage.py weekly_feedback      (vms/management/commands/weekly_feedback.py)
```

### What the scheduler does

1. Determine the current week from `MST_WEEK` — a calendar table of
   week number / year / start date / end date.
2. Fetch volunteers whose assignment status is **`ASSIGNED` only**. Not `CONFIRMED`,
   not `TRAINED` — only actively placed people are asked to report.
3. Skip anyone who already has a `PeriodicData` row for this week
   (the unique constraint from §3).
4. Confirm the engagement dates actually overlap this week
   (`check_sending_feedback_link_criteria`).
5. Create an **empty** `PeriodicData` row with `RESPONSE_STATUS = False` and a unique
   `VOLUNTEER_AUTH_KEY` embedded in a `LINK_URL`.
6. Email the link — **only if the opportunity category is `NORMAL`**.

```python
if opportunities[volunteer.OPPORTUNITY_id].OPPORTUNITY_CATEGORY.NAME == 'NORMAL':
    send_email_func({...})            # link emailed to the volunteer, RVC in cc
else:
    # Corporate volunteers get the row but no email - their company chases them
    self.logger.info(f'... Email is ignored, as its a Corporate Volunteer')
```

### What the volunteer does

They open the link and submit the form (`vms/volunteer/api/volunteer_form/view_volunteer_form.py`).
That fills in the row, sets `RESPONSE_STATUS = True`, and computes exposure:

```python
exposure = (int(no_of_girls) + int(no_of_boys)) * (int(total_no_hours) / 2)
```

### What the mentor does

Reviews the submission and sets `VERIFICATION_STATUS`.

### The three states you can measure

| State | Meaning | Count |
|---|---|---|
| Created, not answered | Link sent, no reply | 49,231 |
| `RESPONSE_STATUS = 1` | Volunteer submitted | 46,332 (**48.5%**) |
| `VERIFICATION_STATUS = 1` | Mentor verified | 5,194 (**11%** of answered) |

### Security model

> There is **no volunteer login**. The `VOLUNTEER_AUTH_KEY` in the URL *is* the
> authentication. That is why it is unique-constrained and 64–200 characters long.
> Treat these links as credentials.

---

## 5. Lookup tables

### Assignment status — `MST_VOLUNTEER_ASSIGNMENT_STATUS`

Carries an `ORDER_NO` that defines workflow order. **Sort by `ORDER_NO`**, not by volume
or alphabetically.

| ORDER_NO | Status | Assignments |
|---:|---|---:|
| -1 | DISCONTINUED | 4,273 |
| 0 | CONFIRMED | 2,675 |
| 1 | IN-TRAINING | 3,416 |
| 2 | TRAINED | 2,440 |
| 3 | **ASSIGNED** | **1,539** |
| 4 | COMPLETED | 14,661 |
| 5 | CLOSED | 6,675 |

`DISCONTINUED` is `-1` because it is an exit, not a stage.
Only the **1,539 `ASSIGNED`** rows receive weekly emails.

### Opportunity — two independent axes

| `MST_OPPORTUNITY_CATEGORY` | Count | Effect |
|---|---:|---|
| NORMAL | 113 | weekly email **is** sent |
| CORPORATE | 34 | weekly email **is not** sent |

| `MST_OPPORTUNITY_TYPE` | Count |
|---|---:|
| TEACHING | 117 |
| NON-TEACHING | 30 |

### LMS status — `MST_VOLUNTEER_ASSIGNMENT_LMS_STATUS`

The e-learning track, separate from assignment status:
`IN-TRAINING`, `REPEAT`, `SATISFACTORY COMPLETION`, `UNSATISFACTORY COMPLETION`.

### Occupation — `MST_VOLUNTEER_OCCUPATION_TYPES`

| Occupation | Volunteers |
|---|---:|
| STUDENT | 14,887 |
| FREELANCER | 12,982 |
| EMPLOYED | 2,067 |
| Not recorded | 4,474 |

---

## 6. Onboarding documents

`MST_VOLUNTEER_DOCS` is a checklist where **`DOC_NO` is the stage (1–5), not an ID**.

| Stage | Documents |
|---:|---|
| 1 | IDC, OBM, SM, VFB, CC, WF |
| 2 | D&D_Doc, LMS_CSM |
| 3 | SLA |
| 4 | P&P, P&P_NU |
| 5 | SP |

`VERIFICATION_REQUIRED` flags whether a human must approve the upload.

Two companion tables implement the exchange:

| Table | Meaning | Rows |
|---|---|---:|
| `TXN_VOLUNTEER_COMMUNICATION_LOG` | we sent you this document | 165,928 |
| `TXN_VOLUNTEER_DOCUMENTS_UPLOADED` | you sent it back | 48,176 |

---

## 7. Where the code lives

```
vms/
├── models.py              State, Week, + re-exports everything else
├── existing_models.py     legacy shared tables (School, Class, Subject, Topic, Program)
├── volunteer/
│   ├── models.py          ← the real VMS models live here
│   ├── services.py        query layer (get_volunteers, create_volunteer_periodic_data)
│   ├── views.py           HTTP handlers
│   └── api/
│       └── volunteer_form/view_volunteer_form.py    ← form submit + exposure formula
├── opportunity/
│   └── models.py          Opportunity, OpportunityType, OpportunityCategory
├── services.py            CommonService (get_week, etc.)
├── urls.py                routes
└── management/commands/
    └── weekly_feedback.py ← the weekly mailer; best single file to read first
```

### Architectural pattern

```
views  →  services  →  models
```

Views do **not** query directly; they call a service class such as `vs.Volunteers()`.
If you are hunting for business logic, it is in `services.py`.

### Table naming convention

| Prefix | Means |
|---|---|
| `MST_` | master / lookup data |
| `TXN_` | transactional data |
| `RPT_` | reporting / denormalised |
| `CONF_` | configuration & mappings |

`existing_models.py` holds the older Agastya core (schools, sessions, programs) that VMS
reuses — that is why those models live outside the `volunteer/` package.

---

## 8. Gotchas

### No `IS_DELETED` on any VMS table

Confirmed absent on all five:
`MST_VOLUNTEER`, `TXN_VOLUNTEER_ASSIGNMENT`, `TXN_VOLUNTEER_PERIODIC_DATA`,
`TXN_OPPORTUNITY`, `TXN_VOLUNTEER_MENTOR`.

The older core tables **do** have it. If you add `.filter(IS_DELETED=0)` out of habit on a
VMS table you will silently get **zero rows**.

### No `VOLUNTEER_ID` on periodic data

Always join through `VOLUNTEER_ASSIGNMENT_ID`. See §2.

### No `CREATED_ON` on `MST_VOLUNTEER`

You **cannot** chart volunteer signups over time. Use assignment `START_DATE` as a proxy.

### Two different `CLASS` fields

| Field | Type | Populated | Example values |
|---|---|---:|---|
| `VolunteerAssignment.CLASS` | FK → `MST_CLASS` | 23,177 | real class records |
| `VolunteerPeriodicData.CLASS` | **free text** | 45,159 | `'8th'`, `'6th'`, `'Multiple'` |

Same name, completely different things. **Never join on the text one.**

### The exposure comment is wrong

`vms/volunteer/models.py:222` says:

```python
EXPOSURE = models.FloatField(null=True, blank=True)
# (10 B + 10 G) * ( SESSION_HOURS / 2)      ← STALE, ignore this
```

The actual code in `view_volunteer_form.py:156` has **no `10` multiplier**:

```python
exposure = (int(no_of_girls) + int(no_of_boys)) * (int(total_no_hours) / 2)
```

Verified: the stored `EXPOSURE` column matches the code formula on **all 46,341** valid
rows. Trust the code, and prefer summing the stored column over recomputing it.

### Field names are UPPERCASE

Models map explicitly with `db_column`, e.g.
`CURRENT_OCCUPATION = models.ForeignKey(..., db_column='OCCUPATION_ID')`.
The Python attribute name and the DB column name differ — check `db_column` before
writing raw SQL.

---

## 9. Data quality warning

**14 of 95,577 weekly reports contain impossible values** and they dominate every total:

| Metric | Raw sum | Excluding those 14 rows |
|---|---:|---:|
| Students reached | 2,149,191,908 | **1,584,399** |
| Exposure | 1,611,531,228,470 | **7,009,022** |
| Session hours | 2,147,887,494 | **398,346** |

Worst offenders:

| Row ID | Problem |
|---|---|
| 87977 | `BOYS = 2147483647` (exactly 32-bit INT_MAX), `GIRLS = 123456`, `MENS = 987654` |
| 58148 | `SESSION_HOURS = 2147483647` |
| several | the **year** typed into `NO_OF_SESSIONS` (2024, 2023, 2022, 202425) |

### Defensible filter

Bounds are physical or taken from the observed distribution — the largest genuine report
has **370 students**, and the next value up is 2.1 billion, a gap of six orders of magnitude.

```sql
COALESCE(BOYS,0) + COALESCE(GIRLS,0) <= 1000   -- real max is 370
AND COALESCE(MENS,0)          <= 1000
AND COALESCE(WOMENS,0)        <= 1000
AND COALESCE(SESSION_HOURS,0) <= 168           -- a week contains 168 hours
AND COALESCE(NO_OF_SESSIONS,0) <= 168          -- cannot exceed hours in a week
```

> **Root cause:** there is **no server-side validation** on these integer fields.
> This will keep happening until bounds are added to the form handler.

---

## 10. Verified numbers

Snapshot of `agastya_db`, weeks covered **2022-05-08 → 2025-03-23**.

### Volunteers

| Metric | Value |
|---|---:|
| Registered | 34,410 |
| With an assignment | 34,363 (99.9%) |
| Submitted ≥1 report | 21,304 (61.9%) |
| Assignments | 35,679 |
| Opportunities | 147 |
| Mentors | 24,043 |

Gender: Female 19,751 · Male 10,443 · Not recorded 4,209 · Other 7

### Weekly reporting (plausible rows only)

| Metric | Value |
|---|---:|
| Reports created | 95,563 |
| Answered | 46,332 (48.5%) |
| Verified | 5,194 (11% of answered) |
| Students reached | 1,584,399 (759,935 boys / 824,464 girls) |
| Adults reached | 83,185 |
| Exposure | 7,009,022 |
| Session hours | 398,346 |
| Sessions | 191,735 |

### Subjects taught

| Subject | Reports | Students |
|---|---:|---:|
| Physics | 12,706 | 450,939 |
| Biology | 8,683 | 300,108 |
| Chemistry | 8,652 | 289,736 |
| Maths | 6,421 | 208,885 |
| Science | 4,385 | 170,521 |

### Two numbers worth raising with stakeholders

- **48.5% response rate** — half the weekly links sent are never answered.
- **11% verification rate** — mentors verify only about one in nine submitted reports.

---

## 11. Suggested first tasks

Self-contained, each teaches a different part of the module:

1. **Chase list** — which `ASSIGNED` volunteers have never submitted a report?
   *(teaches the two-hop join and the status workflow)*
2. **Response rate per RVC** — is one coordinator's cohort lagging?
   *(teaches the Opportunity → RVC relationship)*
3. **Why is verification only 11%?** Is a specific mentor blocked?
   *(teaches the mentor / verification flow)*
4. **Add server-side bounds** to the weekly form so row 87977 cannot recur.
   *(fixes the §9 root cause)*

---

## Live reference

A working dashboard over this data is in this repo:

| File | Purpose |
|---|---|
| `vms.js` | the aggregation queries, with the plausibility rule in one place |
| `public/volunteers.html` | the dashboard page |
| `GET /api/volunteer-dashboard` | JSON behind it |

Run it with `PORT=4567 node server.js`, then open `/volunteers.html`.
