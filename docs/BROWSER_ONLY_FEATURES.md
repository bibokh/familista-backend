# What the club pages keep only in the browser

Squad, Academy, Training and Transfers read and write their records on the server: players, teams, staff, training
sessions, registers, ratings, matches and listings. This page lists what does **not** reach the server yet, so the next
phase can start from facts. It was read from the code (`public/app.js` and the page modules under `public/`), not from
the screens. Names are given instead of line numbers, because the lines move.

Being in the browser has three consequences for a club:

- **Nobody else sees it.** A second coach, or the same coach on a phone, starts from nothing.
- **It can disappear.** Clearing the browser's data, or a private window, removes it. It is in no backup.
- **It outlives the session.** Signing out does not remove these entries, because they are the only copy. They are filed
  under the account that wrote them (`<key>@<account id>`, `_famOwn` in `public/app.js`), so the next person who signs in
  on the same computer is not shown them, and the writer finds them again. That is a rule of the page, not encryption:
  the text is still on that computer's disk.

**Entries from before they named an owner are in quarantine.** No record of that time says who wrote it (a medical note is
a player's id, a text and a time), and being signed in when this version first opens proves nothing on a shared computer.
So no account is given them. They stay under their old keys, exactly as they were: nothing in the application reads,
assigns, renames or deletes them. Anybody who needs one copies it out of the version before this one.

## Not kept at all

| Feature | What happens today | What the server already has |
|---|---|---|
| First team: chosen eleven, bench, positions on the board, formation | In memory only (`SQ_MY_IDS`, `SQ_BENCH_IDS`, `SQ_FORM`). A reload builds the eleven again from ratings and goes back to 4-3-3 | `PUT /matches/:id/lineups` and the `MatchLineup` table. `MatchAPI.setLineup` exists in the page and **no screen calls it**; the Squad and Training pages only read a lineup |

This is the largest gap, and the cheapest one to close for a lineup that belongs to a match: no migration is needed.

## Kept in this browser only

| Feature | Key | Who loses what | Told on the page |
|---|---|---|---|
| **Medical notes** on a player (Training, Medical) | `familista.training.mednotes.v1` | The medical staff do not see the coach's note, and the coach does not see theirs | "Notes stay in this browser." |
| Match preparation notes (Training) | `familista.training.matchnotes.v1` | The rest of the staff | "Notes stay in this browser." |
| Training session templates | `familista.training.templates.v1` | The rest of the staff | "Saved on this device" |
| First team tactics | `familista.squad.tactics.v1` | The rest of the staff. Shown only for the club it was saved in | No |
| Opponent tactics on the first team's board | `familista.squad.tactics.opp.v1` | The rest of the staff | No |
| Tactic presets the coach saved | `familista.squad.tacpresets.v1` | The coach, on another device | No |
| Academy: lineup, formation and tactics of each team | `familista.academy.teams.v1` | The rest of the staff. Filed by the team's id | "Saved on this device" |
| Design Studio document, and the unsaved draft in Product Design | the editors' own store | The owner, on another device. A design saved in Product Design is on the server | Yes |

## Known weaknesses of the browser copies

1. **Medical notes are health data outside the server's access rules, audit trail and backups.** They should move first,
   or the field should be removed. Since the change that added this page they are not shown to a reader who is not told
   who is fit, and no other account in the same browser is shown them. Those are rules of the page: the text is still in
   that browser's storage, and only moving it to the server protects it.
2. **The first team's notes and templates are not filed by club.** Their keys carry a team id for an academy team and
   nothing for the first team, so somebody who works for two clubs in one browser reads the match notes and templates of
   one in the other. Medical notes are matched to the player's id and do not have this problem.

## Kept in the browser on purpose

Preferences of one person on one device; they need no server: language, the 2D or 3D board (`fam.sim.board`), panel
positions (`fam.sim.panels`, `familista.training.workspace.v1`), and the view settings of Events and Video Intelligence.

## Left over

- `familista.squad.setups.v1`: still read at start, never written. It can be deleted.
- `familista.squad.lineup.v1`, `familista.training.data.v2`, `familista.transfers.listings.v1` and
  `familista.transfers.rivalclub.v1`: used only when nobody is signed in or the team is not on the server. A signed-in
  club's players, sessions and listings come from the server or are not shown.

## Proposed order

| Phase | Work | Needs a migration |
|---|---|---|
| Immediate | Medical notes: a server record with the medical roles' access, an audit entry and a retention rule; then delete the browser copies | Yes. Personal data, so the owner decides first: who may write, who may read, how long |
| MVP | First team lineup and formation: save them to the match through the existing route | No |
| MVP | One record of formation, tactics and lineup per team, for the first team and the academy alike; the opponent's tactics belong to the match | Yes |
| Phase 2 | Match notes, session templates and tactic presets, filed by club and team | Yes |
| Phase 2 | File the first team's notes and templates by club as well as by account | No |

The migrations are not part of this change. They stay in the separate migration proposal and need the owner's approval.

## How each one is proved done

Two people of one club on two browsers read the same record; a person of another club gets 403 or 404; a parent and a
player get what `src/security/player-record.ts` allows; the record survives a cleared browser; and the browser key is
gone after the first successful save.
