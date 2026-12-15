# Events Center — scalability and load test

Run on 15 December 2026 against the PR's final code, in an isolated environment. Production was not touched.
The harness is `tools/load/events-load.cjs`; the raw results are in `load-results-2026-12-15.json` beside this
file. A run takes about five minutes, and anyone can repeat it:

```bash
npm run build
```

```bash
LOAD_ADMIN_URL=postgresql://<superuser>@localhost:5433/postgres LOAD_PG_LOG=<postgresql log file> node tools/load/events-load.cjs <out-dir>
```

## Registered users and simultaneous users are different numbers

- **Registered users: 20,000.** These are accounts in the database: 20 in each of 1,000 clubs (an administrator,
  three head coaches, an analyst, a medical lead, seven players and seven parents), plus the platform Owner.
- **Simultaneous users: 10, 25, 50, 100 and 200.** These are requests in flight at the same moment. Each simulated
  user sends a request, waits for the answer and immediately sends the next, with no pause to read. On each pass
  it acts as a different registered user picked at random, so the whole population is exercised.

With no pause to read, one simulated user is far busier than a person. People pause between clicks, so the number of
people one instance can serve is several times the simultaneous-user figure. This is an estimate (Little's law),
not a measurement: at 165 requests a second and a person sending one request every 10 seconds, about 1,650 people
could be active at once. That estimate holds only while their requests look like this mix.

## The environment

| | |
|---|---|
| Machine | 4 vCPU (Intel Xeon 2.3 GHz), 16 GB, shared by the load generator, PostgreSQL and the application |
| Application | The built `dist/app`, one Node 22 process, `NODE_ENV=production`, row-level security on (`DB_RLS_CONTEXT=on`), pool of 25 connections (the production default) |
| Database | PostgreSQL 16, 128 MB shared buffers, a role with no superuser and no BYPASSRLS, its own database, dropped afterwards |
| Limits | The per-address, per-club and per-account limits were raised because every request came from one address. The edge flood guard (1,200 requests a minute per identity) was left at its production setting. |
| Not running | Background workers, Redis, clustering. Production runs one worker per core (`WEB_CONCURRENCY: auto`, once Redis is verified); this test measured one process. |

### Data

| Table | Rows | Notes |
|---|---:|---|
| Club | 1,000 | Ten countries |
| User / Membership | 20,001 / 20,000 | |
| Team | 3,000 | U13, U15 and senior per club |
| Fixture | 12,000 | Eight weeks of league fixtures between neighbouring clubs |
| TrainingSession | 72,000 | Three sessions a week per team, eight weeks |
| FamEvent | 3,060 | 60 platform events: public, targeted by country, and past. 3,000 club events: internal, drafts, public approved, and public pending. |
| FamEventRegistration | 4,200 at the start | Entries by targeted clubs and clubs' own teams |

The database came to 74 MB.

## Results

### Reads as simultaneous users rise

Latency in milliseconds, as p50 / p95 / p99, measured at the client. Every request is counted, including the
deliberately refused ones.

| Simultaneous users | Requests | Per second | Catalogue | Event detail | Calendar | Upcoming | Entry options | Owner overview | Unexpected answers |
|---|---:|---:|---|---|---|---|---|---|---:|
| 10 (warm-up) | 2,631 | 164 | 80 / 111 / 264 | 40 / 67 / 79 | 34 / 55 / 65 | 35 / 52 / 60 | 57 / 84 / 90 | 62 / 204 / 204 | 0 |
| 25 | 6,397 | 158 | 218 / 315 / 357 | 134 / 213 / 252 | 97 / 153 / 184 | 103 / 157 / 181 | 184 / 278 / 323 | 113 / 188 / 195 | 0 |
| 50 | 6,171 | 149 | 469 / 612 / 679 | 296 / 415 / 465 | 210 / 291 / 333 | 217 / 298 / 338 | 449 / 576 / 606 | 197 / 287 / 294 | 0 |
| 100 | 7,280 | 175 | 804 / 983 / 1,475 | 499 / 702 / 769 | 360 / 458 / 518 | 364 / 461 / 514 | 785 / 933 / 1,014 | 325 / 383 / 431 | 0 |
| 200 | 7,181 | 172 | 1,648 / 2,350 / 2,695 | 1,032 / 1,529 / 1,710 | 705 / 1,014 / 1,273 | 733 / 1,047 / 1,330 | 1,569 / 2,188 / 2,362 | 600 / 1,033 / 1,033 | 0 |

**What this shows.** Throughput stays at about 150–175 requests a second from 10 simultaneous users to 200, and
latency rises in proportion. That is the shape of a saturated server: extra users queue, nothing fails. In 33,148
requests there were no errors, no timeouts and no 5xx. Under about 25 simultaneous users, the catalogue's p95 stays
around 300 ms and the other routes' around 200 ms.

**Where the limit is.** The application process, not the database:
- The Node process used 2.4–2.5 of the 4 cores throughout, about 15 ms of CPU per request.
- The heaviest Events statements averaged 1.6–2.0 ms in PostgreSQL (below), so the database did a fraction of that
  work.
- The event loop's p99 delay stayed between 36 and 52 ms, so the JavaScript was not blocked; the time is spent
  across the query engine and the request pipeline.
- The first page of the catalogue costs the most. Besides its rows it runs a count for each of six tab chips, and
  each query runs inside a row-level-security transaction.

The usual levers are workers per core (already configured for production), more instances, and fewer count queries
per page. None was changed here: the target was met, and the PR was not to widen.

### Registration races, under a 100-user read load at the same time

| Race | Requests | Outcome | Latency p50 / p95 / max (ms) | Correct? |
|---|---:|---|---|---|
| 500 clubs enter one event at once: 64 places, waitlist on, one entry per club | 500 | 500 created: exactly 64 registered, 436 waitlisted. Counters 64 / 436 match the rows. No 5xx. | 8,178 / 9,463 / 9,653 | Yes |
| One team entered 20 times at once | 20 | 1 created, 19 refused (409); 1 row | 1,266 / 1,720 / 1,720 | Yes |
| 30 registered entries withdraw at once | 30 | 30 withdrawn; the 30 oldest on the waitlist moved up, in order; 64 registered again, 406 waiting | 1,853 / 3,919 / 4,030 | Yes |
| 200 clubs for 10 places, no waitlist | 200 | 10 created, 190 told the event is full (409); 10 rows | 2,203 / 2,655 / 2,899 | Yes |

Entries to **one** event are serialised on purpose. Each one takes that event's advisory lock, so capacity,
per-club limits and the waitlist order are exact, as the table shows. The price is a queue on that one event:
PostgreSQL recorded 750 lock waits, averaging 280 ms and at most 2.4 s, and the 500-club rush took about 9.6 s
from the first request to the last answer. Entries to different events do not wait for each other. A rush of
thousands into one event in seconds would need a different design (a queue in front of the lock); nothing in the
brief asks for that.

### Isolation between clubs, under load

| Check | Result |
|---|---|
| Event rows in catalogue, detail, calendar and upcoming answers, each checked against the seeded truth of who may see it | 437,372 rows checked (12,771 the reader's own club's, 424,601 other clubs' or the platform's): **0 violations** |
| Negative control: the same rows judged as a stranger club would see them | 12,243 flagged, so the checker does detect a row a club may not see |
| Another club's internal event, opened by id | 971 requests: all 404 |
| Another club's internal event, entry options | 971 requests: all 404 |
| Entering another club's team | 36 requests: all 404, no row written |
| After the run: entries for another club's team, counters that disagree with rows, duplicate active entries, calendar rows in another club | 0, 0, 0, 0 |

Isolation is enforced twice. The services filter by the reader's club, and PostgreSQL's row-level security filters
again: every Events plan auto_explain kept carries the policy's predicate
(`current_setting('familista.rls_mode') = 'club' AND …`).

### Memory, CPU and event loop of the application

| Phase | RSS max (MB) | Heap max (MB) | CPU (cores) | Event loop p99 / max (ms) |
|---|---:|---:|---:|---|
| 10 users | 335 | 200 | 2.07 | 18.7 / 34.3 |
| 25 users | 342 | 90 | 2.39 | 35.7 / 79.6 |
| 50 users | 340 | 103 | 2.49 | 49.6 / 125.1 |
| 100 users | 350 | 158 | 2.45 | 49.9 / 123.6 |
| 200 users | 488 | 283 | 2.54 | 52.4 / 202.0 |
| Races + 100 users | 508 | 204 | 2.18 | 68.0 / 272.4 |

After a forced garbage collection, the heap was 65 MB after the warm-up and 60 MB at the end, so there is no sign
of retained memory. RSS peaks with the number of requests in flight; the most measured was 508 MB.

### Database

From `pg_stat_statements` over the whole run. Times are PostgreSQL's own execution times.

| Statement | Calls | Mean (ms) | Max (ms) |
|---|---:|---:|---:|
| Catalogue counts (tab chips and the page total; four shapes) | 9,463–14,379 each | 1.60–1.78 | 11.9–16.0 |
| Catalogue rows | 6,358 | 2.03 | 18.0 |
| Event detail / calendar rows | 4,916 | 2.00 | 12.5 |
| Upcoming | 4,614 | 1.32 | 26.6 |
| Membership, team and club lookups for each request | 30,000–54,000 each | 0.02–0.03 | ≤ 6.5 |
| `pg_advisory_xact_lock`: the registration lock | 750 | 280 (waiting) | 2,449 |

In the auto_explain sample (20 % of executions over 20 seconds, 978 distinct statement texts), the slowest single
execution took 13.6 ms. The 25 statements with the most total time read every buffer from cache (no disk reads).

## Risks as the platform grows

What this test does not cover, and the remedies once the evidence calls for them:

1. **Past events slow the catalogue counts.** The club catalogue's counts use the `publishedAt` index and then
   discard events that have ended: in the slowest sampled plan, 1,934 rows were read to keep 129. The cost grows
   with every event the platform has ever published. It is about 1.7 ms at 3,060 events, so roughly 50 ms might be
   expected at 100,000. Remedy: an index on `endsAt` for published events, so the read starts from what has not
   ended; or compute the six tab counts in one query.
2. **The Owner's lists read the whole table.** The all-events list sorts every event by `updatedAt` (8 ms at
   3,060), and the overview's counts read every row. This is fine for a single reader, the Owner, and the remedies
   are an index on `updatedAt` and, later, counters kept by the lifecycle worker.
3. **Fixed in this PR.** The Owner's overview used to read every active entry to count the clubs taking part.
   It now groups by club in SQL.
4. **Hardware.** These figures come from one process on a shared 4-vCPU machine. Production's instance (`plan:
   standard` in `render.yaml`), its worker count and its network latency to the database differ. The per-instance
   figure there has to be measured there, by a controlled, approved test outside peak hours, never by pointing this
   harness at production (it refuses any non-local database).
