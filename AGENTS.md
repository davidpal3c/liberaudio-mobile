# The repo is the state. Chat is disposable.

Two independent products share this workspace. Rules, order, current goal and rulings live in files
here; anything that would be lost when a conversation is compacted belongs in one of them.

## 1. Read order (every session, in this order)

1. `STATE.md` — the only mutable file. 40-line budget.
2. `ROADMAP.md` — the item in the goal: its **Done when** and its **Source**.
3. The source that item names (a spec section, a review section).
4. `DECISIONS.md` — only if the item touches a ruling. Grep it, do not read it end to end.
5. This file, for boundaries, when you are about to do something structural.

Do not start from the spec. It is long and partly superseded; the roadmap already says which twenty
lines matter today.

## 2. What each file owns

| File | Owns | Who writes it |
|---|---|---|
| `README.md` | What the two projects are, and the one sanctioned link between them | Orchestrator only |
| `AGENTS.md` | How work happens: read order, protocol, boundaries, gates | Orchestrator only |
| `ROADMAP.md` | Order, IDs, acceptance criteria, status | Orchestrator only |
| `DECISIONS.md` | Append-only registry of rulings | Orchestrator only |
| `STATE.md` | Now: goal, in flight, next, blocked, last verified | Orchestrator; builders may edit only their own progress line |
| `*/SPEC.md` | What the product is and why (the long-form argument) | Only with an accepted decision |
| `*/AGENT_INIT.md` | The builder handoff for that project | Orchestrator only |

If two files could both hold a fact, the more specific one owns it and the other links to it. A fact
duplicated in two places will contradict itself within a month.

## 3. Work-item protocol

An item is one row in `ROADMAP.md`. IDs never change and are never reused (`SR-nn` for
screenshot-rescue, `LL-nn` for liber-lib).

**Start.** Confirm the item is `todo` (not `blocked`, not `doing` by someone else). Set it `doing`,
put it in `STATE.md` under *In flight*, and write the goal. Nothing else is in scope for the session.

**Do.** Smallest change that satisfies the item. No opportunistic refactors, no dependency additions
without a decision, no edits to another project's folder.

**Verify.** Run the item's **Done when** command verbatim. Capture the exit status and the output.
A failing check is reported as failing; a check that could not run is reported as not run. Neither
will be described as passing.

**Close.** Set the row `done` (or `blocked` with a one-line reason in the row). Clear *In flight*,
promote the next item, update *Verified* with the command and result. If the work produced a ruling,
append it to `DECISIONS.md` first.

**One item at a time.** A second concurrent item is a symptom: either it is blocked (say so in the
row) or it should be a new row, not a side quest.

## 4. `/goal`

`/goal SR-03` means: *this session exists to close SR-03 and nothing else.*

- The orchestrator resolves the ID, checks it is not blocked, writes it to `STATE.md` § Goal, and
  replies with the item, its Done-when, and the files to read.
- `/goal` with no argument takes the first `todo` item in roadmap order and writes the ID back, so
  the choice is recorded rather than remembered.
- A goal is finished when its Done-when passes, not when the code "looks right". Then the roadmap
  status changes in the same session — an unclosed item is how a repo starts lying about itself.
- If the session cannot finish, its last act is to write down the exact next action in `STATE.md`.
  That sentence is the whole point of the file.

## 5. Who does the work: orchestrator, builder, reviewer

**Delegate the building; keep the state, the specs and the review.** Recommended split:

| Role | Owns | Does not |
|---|---|---|
| **Orchestrator** (this agent) | Roadmap, decisions, state, spec/review edits, integration, final verification, the builder handoff | Bulk implementation; drive-by refactors |
| **Builder** (one per session) | Exactly one roadmap item, inside one project folder | Touch the other project, edit `ROADMAP.md`/`DECISIONS.md`/specs, re-plan, add dependencies |
| **Reviewer** (independent pass) | Adversarial read of a finished item, against the review's failure list | Change files |

Why delegate: a builder carrying one item and one folder has a small, checkable context, and cannot
silently widen scope. The orchestrator's context stays on the material that must not drift — order,
rulings, and the definition of done. The cost is a handoff file and a review step; the alternative
cost is an agent that rewrites three things while fixing one.

Handoff is two files, no prose in chat: this file, and the project's `AGENT_INIT.md` plus the item ID.
A builder that finds the item blocked or wrong **stops and reports** rather than choosing a new item.

Exception: the orchestrator writes code directly when the change is smaller than its own handoff
would be — a one-line fix, a config value, a doc correction.

## 6. Verification gate

An item is done when its **Done when** passes, in one command, on the machine where it will run.

- Tests come from the failure list, not from the implementation. `DESIGN_REVIEW_v2.md` §5 is the
  canonical screenshot-rescue suite; `liber-lib` has `npm test` (55 checks).
- No item is closed on "compiled successfully" when its acceptance is behavioural.
- No check is weakened to make an item close. If the acceptance criterion itself is wrong, that is a
  decision, and it gets an entry in `DECISIONS.md` before the criterion changes.
- Performance and reliability claims need a measurement attached, or they are opinions.

## 7. Escalation

Ask the owner one specific question — never a menu — when: a boundary in `AGENT_INIT.md` would be
broken; a new dependency is genuinely required; a ruling in `DECISIONS.md` looks wrong; an item
turns out to be two items; or credentials/accounts are needed.

Otherwise decide, act, and record. A reasonable assumption written into `STATE.md` is worth more than
a blocked session waiting for permission. Anything reversible does not need a question.

## 8. Writing rules

- **Append, never rewrite history.** A ruling is immutable once `accepted`; changing course means a
  new entry with `supersedes: Dn`. The reason a decision was made is worth more than its wording.
- **One place per fact.** `STATE.md` links to roadmap rows; rows link to spec sections; specs link to
  decisions. No copies.
- **Budgets are part of the format.** `STATE.md` ≤ 40 lines, a decision ≤ 6 lines, a roadmap row one
  line. If it does not fit, it belongs in a spec or a review, not in the operational files.
- **Dates on everything that changes.** `1 Dec 2026`, not "recently".
- **Names are load-bearing.** The projects are `screenshot-rescue` and `liber-lib` (see D12).

## 9. Commits

Messages are `<ID>: imperative summary` — `SR-01: add core identity and normalisation`. One item per
commit; a body only when the *why* is not obvious.

**Attribution: none.** A commit is authored by the configured git user and by nobody else. No
`Co-Authored-By`, no "Generated with …", no agent name in commit messages, PR descriptions or review
comments. This is a liability rule, not a style preference: a non-human tool is not a contributor.

Never commit `.env`, `.auth/`, `data/`, `exports/`. `liber-lib/` is deliberately untracked for now —
its files stay on disk and out of index until the owner says otherwise.

## 10. Anti-patterns, named so they can be refused

- Editing a spec mid-item because the code disagreed with it.
- "While I'm here" refactors inside an unrelated item.
- A decision that exists only in a chat message.
- Two agents in one folder.
- Closing an item because the tests were adjusted to match the code.
- A roadmap that still says `todo` for something already shipped.
