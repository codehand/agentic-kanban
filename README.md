# Agentic Kanban (aka-mcp)

A self-hosted **Task Hub** for AI agent workflows: a SQLite-backed server that
exposes an **MCP** endpoint (Streamable HTTP) plus a JSON API + live web UI, and
enforces a no-self-certification task state machine
(`TODO → IN_PROGRESS → IMPLEMENTED → SELF_CHECK_PASSED → JUDGE_PASSED → DONE`).

Single binary process, no external services — meant to run on a LAN for one
operator and a handful of agents.

---

## Quickstart (clean machine)

### Prerequisites
- **Node.js ≥ 20** and **pnpm ≥ 8** (`corepack enable` provides pnpm).
- A C toolchain for the native `better-sqlite3` binding (`python3`, `make`,
  `g++` / Xcode CLT). Not needed if you deploy via Docker (see below).

### Install, build, run
```bash
git clone <this-repo> && cd agentic-kanban
pnpm install
pnpm build                       # compiles TS -> dist/ and copies SQL migrations

# Start the server. ADMIN_TOKEN is bootstrapped into a single `human` token —
# use that exact value as your bearer everywhere.
ADMIN_TOKEN=change-me PORT=3000 DB_PATH=tasks.db pnpm start
```

`pnpm start` runs `node dist/index.js` — the production entry with graceful
shutdown (SIGTERM/SIGINT drain SSE clients, close the HTTP server, then the DB).

Verify it is up:
```bash
curl -s http://127.0.0.1:3000/healthz      # -> {"status":"ok"}
```

### Environment
| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `tasks.db` | SQLite database file (created on first run; use a path on a persistent volume in production). |
| `ADMIN_TOKEN` | _(unset)_ | Bootstrap secret → the one `human`/admin bearer token. Idempotent across restarts. If unset, bootstrap is skipped (only works once a human token already exists). |

### Sign in to the web UI
Open `http://127.0.0.1:3000/signin.html` and paste your `ADMIN_TOKEN` value as
the bearer. The board (`/index.html`) then shows projects/tasks live over SSE.

### Connect an MCP client
Register the running server with Claude Code (or any MCP client) over Streamable
HTTP at `/mcp`:
```bash
claude mcp add --transport http taskhub http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer change-me"
claude mcp list        # taskhub ✓ connected
```
See `docs/CONNECT_MCP.md` for the full tool surface.

### Mint a token per role
Permissions follow the **role** of the token (the server enforces them). The
`human` token (from `ADMIN_TOKEN`) can mint the others via the tokens page
(`/tokens.html`) or the JSON API — `POST /api/tokens` (there are no token
MCP tools). Minting and revoking need a `human` token without a project scope; a
scoped token gets `403`, also for its own project, and lists only the tokens of
that project.

| Role | Can do |
|------|--------|
| `human` | create/approve/reset/remove tasks, mint/revoke tokens, read all |
| `implementer` | claim, `TODO→IN_PROGRESS→IMPLEMENTED`, `gitref.set`, narrative comments |
| `self-check` | trigger `task.selfcheck`, `IMPLEMENTED→SELF_CHECK_*` |
| `judge` | `SELF_CHECK_PASSED→JUDGE_*`, verdict comments |
| `runner` | `evidence.submit` only |

`task.selfcheck` requires lint or coverage only when `config.yml`, in the
server's working directory, sets `checks.lint.mode` or `checks.coverage.mode` to
`required` (default `optional`; `checks.coverage.threshold` defaults to 80).
The server does not start when one of these settings cannot be read: `lint` or
`coverage` without a `mode`, another mode, or a threshold that is not a number
from 0 to 100.

```bash
# Mint a runner token via the JSON API (human bearer required):
curl -s -X POST http://127.0.0.1:3000/api/tokens \
  -H "Authorization: Bearer change-me" -H "Content-Type: application/json" \
  -d '{"role":"runner","label":"ci"}' | jq -r .secret
```
The `secret` is returned exactly once — store it.

Revoke a token from the tokens page (each active card has a confirm-guarded
**Revoke** button) or with `DELETE /api/tokens/:id` (human bearer required;
list ids via `GET /api/tokens`). Returns `200` with the token's metadata on
success, `404` if the id is unknown, and `409` if the token is already revoked
or if it is the last active unscoped `human` token (lockout guard):

```bash
curl -s -X DELETE http://127.0.0.1:3000/api/tokens/<token-id> \
  -H "Authorization: Bearer change-me"
```

### Request bodies

The JSON API and `/mcp` take request bodies of up to 5 MiB; a larger one is
answered `413`. A JSON API body that is JSON but not an object is answered `400`,
and the `verdict` of a verdict comment is `PASS` or `REJECT`.

### Removing a task
**Remove** in the task drawer (`POST /api/tasks/:key/remove`, human only) is a
soft delete:

- The task disappears from the board and from every list and lookup, in the
  JSON API and over MCP (including `task.next`), and can no longer be chosen
  as a dependency.
- Its history stays in the database: transitions, evidence, comments and
  gitrefs are not touched.
- Its share links stop working, and tasks that depended on it are no longer
  blocked by it.
- Its key stays reserved: creating a task with the same key in that project
  returns `409`.

---

## Threat model

Whom the Task Hub trusts, what stops which attack and which limits are accepted:
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md). It is written for a single
operator on a private network.

---

## Docker setup

A multi-stage `Dockerfile` builds the TypeScript and the native `better-sqlite3`
binding **inside the image** (host `node_modules` are never copied). No secret
and no database are baked into any layer — both are provided at runtime.

```bash
# Build the image from clean source:
docker build -t agentic-kanban:latest .
```

Run with `docker compose` (recommended — wires the **required** host bind mounts
so data survives `docker restart` / recreate):
```bash
# data persists in ./data (DB) and ./logs (usage logs).
ADMIN_TOKEN=change-me PORT=3000 docker compose up -d
curl -s http://127.0.0.1:3000/healthz      # -> {"status":"ok"}
docker compose logs -f task-hub
```

Required bind mounts (see `docker-compose.yml`):
- `./data:/data` → `DB_PATH=/data/tasks.db`
- `./logs:/logs` → `USAGE_LOG_DIR=/logs`

`docker stop` sends SIGTERM → the container shuts down gracefully (SSE → HTTP →
DB). The image ships a `HEALTHCHECK` that hits `/healthz`.

Full runbook (native + Docker, volumes, backup, upgrade, safe restart):
**[`docs/DEPLOY.md`](docs/DEPLOY.md)**.

---

## Backup

Hot backup of the live SQLite database (safe while the server runs, via SQLite's
online backup API):
```bash
DB_PATH=tasks.db BACKUP_DIR=./backups scripts/backup-db.sh
# -> prints the backup file path; openable, point-in-time snapshot.
```

---

## The `.ai/` thin-client workflow

`.ai/` contains a portable, no-self-certification agent workflow (deterministic
gate + checksummed evidence). It runs locally by default and can **mirror every
step to this server** when `TASK_HUB_URL` + role tokens are set. Setup, env vars,
and the end-to-end proof (`scripts/e2e-thin-client.sh`) are documented in
**[`.ai/README.md`](.ai/README.md)**.

---

## Giao ban board (macOS)

"Giao ban" (the daily stand-up) is a page that shows the work items
of every Orca bot of one Mac, in Vietnamese. What needs you (`Cần bạn`) is on
top of every tab. Below it are five columns by status
([below](#the-columns-by-status)), or a table with a row per bot or per project
([below](#the-lists-by-bot-and-by-project)).

It is a small server of its own (`server/src/giao-ban/`, page in `giao-ban/`),
apart from the Task Hub above: no database, no token, and none of the hub's
routes. It never loads `better-sqlite3`, so it also runs on a Node that cannot
build that module.

- **It changes nothing in Orca.** Two things can be pressed: `Đã xem` on a
  report ([below](#reports-and-đã-xem)), and an answer to a question that its
  bot has opened for that ([below](#answers-with-a-button)). The board writes
  both into files of its own, and the bots fetch them. It runs two Orca commands, `orca bot list` and
  `orca bot item list`, every 30 seconds, and three more only while a card is
  open ([below](#what-is-inside-a-card)). One of those three,
  `orca orchestration worker-show`, is also run a few times after a round, to
  learn in which repository a worker runs ([below](#the-view-by-project)), and
  `orca automations list` once per machine, to learn what a waiting card waits
  for ([below](#what-a-waiting-card-waits-for)). None of them creates, changes, answers or closes anything. If you say so, it also reads
  the runs of a tool from one
  address of another machine ([below](#the-runs-of-a-tool-on-another-machine)).
- **This Mac only**, unless you open it to your own tailnet for your phone
  ([below](#on-your-phone-tailscale)). It listens on `127.0.0.1` and has no
  login. A request whose `Host` header is not `127.0.0.1:<port>` or
  `localhost:<port>` is refused, and the page loads nothing from another host.
- **Honest about its age.** The time of the last good read is always on the
  page. A bot that could not be read keeps its last items, marked as old, and
  is named; when nothing can be read (Orca not running yet, for one) the page
  says so and tries again by itself.
- **Bots of a paired Orca machine** are read apart from this Mac's bots, so a
  machine that sleeps only makes its own bots old. Such bots stay on the board
  as old while their machine is away; a machine that was unpaired for good is
  forgotten when the board restarts.
- **Every card shows the number of its item**, as Orca counts it, so that an
  item can be named: `#54`. Each machine counts on its own, so an item of a
  paired machine has letters of that machine's name in place of the `#`:
  `M127` ([below](#the-number-on-a-card)). The number is text to copy: a
  click or a long press selects all of it and opens nothing, a click beside
  it opens the card. An item Orca gives no number for has a card without one.

Pictures of the page, with made-up data: [`docs/ui/giao-ban/`](docs/ui/giao-ban/).
Those named `status-…`, `bot-…` and `project-…` show the three tabs, with the
width of the window and its colours in the name: three cards that need you by
status, one by bot, none by project. `panel-…` is the board beside an open
card. They are all of the same made-up morning, with one bot that could not be
read. `reports-…` show the reports: with cards that need an answer, alone, just
after a press, in an open card, and a press that could not be saved.
`answer-…` show the questions with buttons: the cards, one question and several
in an open card, just after a press, and an answer no bot has fetched.
`table-…` show an open card with a table in it: a report and a question.
`read-…` show the end of a report with its files, a card opened from it, and an
attached `md` file.

### The number on a card
`#54` is item 54 of this Mac. An item of another machine has a mark in place
of the `#`, made of the letters of that machine's name in upper case:

- one letter when no other machine begins with it: `M127`;
- more letters, until they differ, for machines that begin alike, whatever
  the case: `Máy phụ` and `Máy xa` are `MÁYP` and `MÁYX`;
- a name that is the beginning of another is taken whole: `SEN` beside `SENĐ`;
- only letters count. Digits, spaces and signs are left out, so a mark of
  letters never ends in something that reads as part of the number. A name
  without any letter counts as `Máy`;
- machines whose letters are the same share the mark and get their place
  among themselves and a dash, `M1-127` and `M2-127`: in the order of their
  names, then of the addresses Orca has for them.

No two machines get the same mark. The marks are made from every machine the
board knows, not only from those that answer, so they stay as they are while
a machine sleeps: the board keeps the bots of such a machine, and a board
that was restarted meanwhile still knows it by the name under which Orca
lists it as not reachable. A mark does change when a machine that begins
with the same letters is paired, renamed or removed for good. It also changes
for a while after a restart of the board during which Orca does not list such
a machine at all, and when one of two machines with the very same name is
away during a restart: the board cannot know of them then.

### The columns by status
`Đang làm`, `Đợi người khác`, `Đợi đến ngày`, `Sắp làm` and `Xong 24 giờ`, in
this order at every size. The board follows the width it has, also when an open
card takes a part of it: columns without room go to the next row, and nothing
scrolls sideways.

- **`Cần bạn`** is no column. Those cards stand above the tabs' content, all of
  them, in every tab. Without any, one line says so. Reports you only have to
  see stand below them, in a group and with a number of their own
  ([below](#reports-and-đã-xem)).
- **The two columns of waiting cards** show five cards each, the others three.
  `+N việc nữa` shows the rest. What a card waits for decides its column
  ([below](#what-a-waiting-card-waits-for)).
- **The date** is above the title: `Hôm nay 17:00`, `Mai 9:00`, then
  `30/12 10:00`, and `hạn 10/1` for a due date. The words change at midnight by
  themselves.

### The lists by bot and by project
`Theo bot` and `Theo project` are tables as wide as the page. Each bot or
project is a row that a press opens and closes. The row says its name, which
work has the nearest date (`Việc gần hạn nhất`: the earliest of the next dates
and due dates of what is not done), and how many cards have which status, in
six columns. A faint `–` is none. `Cần bạn` counts what needs an answer;
reports are named beside the nearest date (`2 báo cáo`).

- **Open**, a row shows its cards, one line each: what needs you first, then
  what is at work, waiting and planned. What was done in the last 24 hours is
  behind `N việc xong trong 24 giờ`.
- **Every time the page is opened** all rows are closed. What you open stays
  open while the page is, also when it reads again. Nothing of it is kept in
  the browser.
- **The arrow** at the start of the table's head opens every row with work
  left; when all of them are open it closes every row. A phone has none.
- **Order**: the bots as Orca lists them, the projects as
  [below](#the-view-by-project).
- **Without work left** a bot or project has no row. The last row names them
  all, and opens to show what they finished.
- **A bot that could not be read** is never counted as one without work. It has
  its row, which says so in place of its nearest date and has no counts, and
  its cards are marked `dữ liệu cũ`.

**The address** of a tab is `#bot` or `#project` at its end, and nothing for the
first one. Another one put into the address of the open page switches the tab.
A click on a tab is a step for the browser's Back, which goes to the tab
before. With a card open Back closes the card first and the tab stays.

### Reports and `Đã xem`
A bot that only wants to tell you something makes a **report**: a card that
needs you, whose `Xong khi` is `Chủ bấm Đã xem`, and that asks nothing. Reports
stand under what needs an answer, as `Báo cáo chưa xem`, the newest first. Each
has the button `Đã xem`.

- **What counts as a report.** The words are compared without spaces around
  them, one full stop at the end, and upper or lower case; nothing looser. The
  card asks nothing when Orca gives no question for it, or a comment without a
  decision to take in it. Anything else, also something the board does not
  understand, is a card that asks. An opened report shows
  all of its text, from the bot's comment or the description, above `Xong khi`;
  the history does not repeat it. `Đã xem` stays in view while you read.
- **One press on `Đã xem`** and the card is done for the board: in every tab
  and number, for 24 hours in `Xong 24 giờ` with `Đã xem 10:05`, then gone.
  `Hoàn tác` is there for 10 seconds, `Đánh dấu chưa xem` inside the card for
  the 24 hours, as long as Orca has not closed it.
- **Orca is not told by the board.** Only the bot that owns a card can write to
  it, and the board borrows no bot's name. The bots read what you have seen at
  `GET /api/seen` and close their cards themselves:
  `{"version":1,"seen":[{"uid":"…","number":141,"machine":null,"at":<ms>}]}`.
  `machine` is `null` for this Mac, else the machine's name. The list holds the
  cards Orca still has open, also those older than 24 hours. After a restart a
  card is in it again once its machine was read.
- **What is written, and where.** `~/Library/Application Support/giao-ban/seen-<port>.json`,
  for you alone (`0600`): of each card its id, its machine, when you pressed,
  and whether Orca has closed it. No title and no text. The file is written
  whole and then put in place, and nothing is shown as seen before it is
  there. A file that cannot be read is never written over: the board goes on,
  says so, and saves nothing until the file is usable again or gone. No
  command of the script deletes it.
- **When it ends.** The card goes back to where Orca has it as soon as its bot
  asks something or it is no report any more, and stands in `Báo cáo chưa xem`
  again when it is opened again after Orca closed it. An entry is removed only
  when its card was really read; while a machine is away its entries stay.
- **Who can press.** Everybody who can open the board: this Mac, and with the
  [phone](#on-your-phone-tailscale) on, the machines of your own tailnet. There
  is no password.
- **Who cannot.** Another web page that is open in your browser. The address
  this button writes to, `POST /api/mark`, takes only a small JSON request whose
  `Origin` is the very address it was sent to, under a `Host` the board answers
  to, and only for a report that is on the board (or, for the way back, one
  that is seen and not closed). Everything else is refused, no answer allows
  another origin, and no `GET` or `HEAD` changes the file.
- **What it cannot tell.** A card that Orca closed and a bot opened again
  between two reads (30 seconds), or while the board was not running, looks as
  if nothing had happened: it stays seen.

### Answers with a button
A question whose bot allows it can be answered on the board: its choices are
buttons on the card and in the open card. Every other question is read here and
answered in Orca.

- **Which questions.** Those whose text has the line `Bấm được trên board.`
  before the first question. The line stands alone, without a sign or an indent
  before it; the full stop may be missing. The board never shows it. There are
  no buttons when the question has no choices, when more than one choice may be
  taken, or when Orca has a part of the answer already. The open card then says
  `Trả lời trong Orca.`
- **What stays in Orca.** Whatever is hard to take back: deleting data,
  releases, money, permissions. And every answer in words. A bot does not put
  the line into such a question. The board cannot tell what a question is
  about: it goes by the line alone.
- **One question** has its choices on the card, with the hint of the bot and
  `bot đề xuất` on the one it recommends. **Several questions** open the card:
  there you choose for each, and `Gửi` works once all are chosen.
- **After a press** the card stands in `Đang làm`, in every tab and number, with
  `Bạn chọn: <choice>, lúc 13:40. Bot nhận trong khoảng 5 phút.` `Hoàn tác` is
  there for 10 seconds. Nothing is shown as answered before it is on the disk.
- **When no bot fetches it.** If the question is still open 20 minutes later,
  the card is back in `Cần bạn`, says `Bot chưa nhận câu trả lời lúc 13:40.`,
  and can be pressed again. The board says so only after it has read the bot's
  cards again: while a machine is away, its card stays in `Đang làm`.
- **Which press counts.** Of two devices that answer the same question, the
  first; the other one is told that it was not taken. After the 20 minutes a
  new press takes the place of the old one. A press that was taken back leaves
  no answer at all, also not an earlier one. An answer belongs to one question:
  when the bot asks anew, the card has none.
- **How the bots get it.** `GET /api/answers` gives
  `{"version":1,"answers":[{"uid":"…","number":141,"machine":null,"ask":"e2289","choices":[[0]],"at":<ms>}]}`.
  `ask` is Orca's id of the question, and `choices` has for each question of it
  the place of the choice in Orca's list, counted from 0. An answer is in it
  from 15 seconds after the press, when it can no longer be taken back, for as
  long as Orca has the question open. That includes one no bot has fetched in
  time, until you press again. The bot writes it into Orca and goes on; the
  board does not.
- **What is written, and where.** `~/Library/Application Support/giao-ban/answers-<port>.json`,
  treated like [the file of the reports](#reports-and-đã-xem): for you alone
  (`0600`), written whole, never written over while it cannot be read. It keeps
  every press for 90 days, also one that was taken back: the card, its machine,
  the question, the choices, when, and the address in the tailnet the press came
  from. No title and no text. That address is for you to look up in the file:
  the board never shows it, gives it to nobody, and decides nothing by it.
  A program on this Mac could write another one there.
- **Who can press.** Everybody who can open the board, as with `Đã xem`: this
  Mac, and with the [phone](#on-your-phone-tailscale) on, every machine of your
  own tailnet. There is no password and no sign-in, so the board does not know
  who pressed. That is why hard matters stay in Orca.
- **Who cannot.** Another web page that is open in your browser.
  `POST /api/answer` has every check of `POST /api/mark`. It takes the ids of a
  card and of its question, and numbers, never words; and only for the question
  the card has now, with one choice that exists for each part of it.

### What a waiting card waits for
The board's server tells of every card which date is next and until when it has
to be done, and puts the waiting cards into two groups, the columns
`Đợi người khác` and `Đợi đến ngày`. `/api/board` gives this:

| Field | On | What it says |
|-------|----|--------------|
| `waitsFor` | an item | `"somebody"` or `"day"` for a waiting card, else `null`. |
| `next` | an item | The next date of a card that waits or needs you: `{ "at", "hasHour" }`, or `null`. |
| `due` | an item | The due date of a card that is not done: `{ "at", "hasHour" }`, or `null`. |
| `waiting` | the answer | `{ "somebody": […], "day": […] }`: the waiting cards of all bots in their order, each as `{ "bot": <key of the bot>, "id": <id of the item> }`. |

`at` is in milliseconds; when `hasHour` is `false` it is the beginning of that
day. All of it goes by the clock and the time zone of the Mac.

- **The two groups.** An automation that is on wakes the card's bot. One that
  runs once, or once a day or less often, is a date. One that runs more often,
  or whose schedule the board does not understand, only watches something. A
  card with one that watches, or with one that an event starts, waits for
  somebody. Any other card waits for a day when it has a next date, and for
  somebody when it has none.
- **The next date** is the earliest moment still ahead among those wake-ups and
  the dates with an hour in the note. When there is none, it is the earliest
  day in the note after today. The note of a card that needs you is its whole
  question, and what it waits for when it has none.
- **The due date** is a date right after `hạn`, `trước` or `xong` in the title
  or the note, with at most three words between (an hour and a day of the week
  are not counted) and no full stop, comma or semicolon. Of several it is the
  earliest still ahead; today still is.
- **The order** in both groups: the nearer next date first, cards without one
  last, then the newest change first.
- **Dates in a text** are a day and a month, with or without a year of four
  digits: `3/1`, `18/1/2027`, `9:00–10:00 sáng thứ Ba 29/12`, `30/12 sau 07:15`,
  `9h30 ngày 3/1`. `chiều` and `tối` add 12 to an hour below 12. Without a year
  it is the nearest one ahead, at most 200 days away: at the end of December
  `3/1` is next year's, and `đã gửi 20/12` is over and no date. A date with a
  year is what it says. Pieces of paths, addresses, versions and longer
  numbers, counts (`1/2 trang`, `bước 1/2`) and `24/7` are no dates. The first
  4000 characters of a text are looked at.
- **What it cannot tell.** A count without a word that says so (`đã sửa 3/5`)
  reads as a date, and so does an address without one (`12/3 Hoa Sen`).
  `18/1/27` is not read at all, and a day without a year that is meant for more
  than 200 days ahead is taken for one that is over.
- **The automations are read** with `orca automations list` after a round, in
  the queue and with the time limit of the commands of an open card: no round
  waits for it. When it cannot be read, the last answer stays in use. Before
  the first one, a wake-up that no event starts counts as a date.
- **What an automation is told to do is private.** Of the answer only `id`,
  `rrule` and whether there is a `once` are taken. Nothing of it is in
  `/api/board` or in the log, and a failed read is logged without Orca's words.

### The view by project
Every card stands in exactly one project, with its bot and its number on it. The projects of your own table come first, in its order; then the
projects that are not in it, by name; last `Chưa có project`, with every card
that has none. A project without cards has no row. `Theo bot` shows the same
project on the line of a card; by status a card shows the repositories of the
item's links instead.

**Which project a card belongs to** is decided by the board's server, in this
order. The first step that gives an answer wins:

1. the repositories the item's links name (a pull request, an address at
   GitHub or GitLab);
2. the repository its workers run in: the folder in which Orca keeps the
   checkouts of that repository;
3. a repository name of your table that stands in the title;
4. a key word of your table that stands in the title.

- **A repository becomes a project with your table.** One that is not in the
  table is a project of its own, under the repository's name (or the project
  of the table that has that very name). Repository names are compared
  without upper and lower case.
- **Several projects in step 1 or 2 are no answer.** The title is asked next
  (steps 3 and 4), and only when it has no answer either the first project
  that was found is taken.
- **Steps 3 and 4 read the title and nothing else**, so a card does not move
  when its note changes. Upper and lower case are alike, and so are the two
  ways Unicode has of writing a letter with its marks; accents count (`vuon`
  is not `vườn`). Only whole words match: `tank` is not in `tanker`, a letter
  or a digit of any language beside it is enough. When several match, the one
  that starts first in the title wins, then the longest; the order of the
  table plays no part in it. The name of a project is not looked for by
  itself: put it among the key words when it should be.
- **Step 2 asks Orca where a worker runs**, with
  `orca orchestration worker-show`: once per worker, only for an item whose
  links name no repository, at most 8 workers per machine after a round, in the
  queue and with the time limit of the commands of an open card. The board's
  own reads never wait for it: until the answer is there, the card stands
  where the other steps put it. What was found is kept until the board
  restarts, for the 2000 workers that were needed last. A worker that has no
  workspace yet and a read that failed are asked again after 5 minutes; a
  worker that has ended, 3 times at most. Of the answer only the name of the
  repository's folder is taken: the path and Orca's handle of the worker
  never leave the Mac.

**The table** is a JSON file of your own, outside this checkout. The names in
this one are made up:
```json
{ "projects": [
  { "name": "Blue Garden", "repos": ["blue-garden", "garden-tools"], "words": ["blue garden", "greenhouse"] },
  { "name": "Cookbook", "repos": ["cookbook"] }
] }
```
`name` must be there; `repos` and `words` are lists that may be left out.
Nothing else may stand in the file, and no name, no repository and no key
word twice (upper and lower case alike).
```bash
scripts/giao-ban/launchagent.sh projects-on ~/giao-ban-projects.json   # take the projects from this file
scripts/giao-ban/launchagent.sh projects-off                            # use no table; the file is left as it is
```
or `GIAO_BAN_PROJECTS_FILE` for a board started by hand. `install` keeps the
setting. The file is yours: no command changes or deletes it, `projects-off`
and `remove` neither.

- **Change the file whenever you like.** The board looks at it again when the
  page asks for its data, every 10 seconds: no restart is needed.
- **Without a table** the view works with steps 1 and 2, and every repository
  is a project under its own name.
- **A file the board cannot use** (not there, larger than 128 KB, not JSON, not
  in this shape, something twice) changes nothing: the last good table stays
  in use, or none when there never was one. The log says once what is wrong,
  naming a project by its place in the file and never by a word of it, and the
  view by project says `Không đọc được bảng project, đang dùng bản trước.` The
  rest of the board goes on as before.
- **Names are text.** A name of the table is never put in the page as HTML.

### What is inside a card
A click on a card (or Enter while it has the focus) opens the item: beside the
board on a computer, over the whole screen on a phone. For a card that needs you it
takes half of a wide window, and the text of a question or a report is whole.
`Đóng`, which stays in view, Esc and the browser's Back close it.

- **On top**: the number, status, bot, project and title; the text of a report,
  `Xong khi`, the description (above it for a report), a
  question to the owner with its options, as buttons when its bot allows it
  ([above](#answers-with-a-button)),
  what the item waits for, its workers, its pull requests with their checks,
  its links and its files ([below](#the-files-of-a-card)).
- **`Lịch sử`**: the item's history, newest first: who did what and when, with
  notes and answers. Long text is folded; pictures are counted here and named
  under `Tệp đính kèm`.
- **`Công cụ`**: one part per worker the item was handed to. A step is the
  time, the name of the tool and its short description, and between the steps
  what the worker said. Orca gives only the newest 50 entries of a worker's
  log and no way back from there, so `Xem các bước trước` goes back through
  what the board has seen since the card was opened, and the page says where
  that ends.

While a card is open the page reads it again every 10 seconds, and keeps the
tab, the place and what was opened.

- **Orca is asked for it only while a card is open**, with `orca bot item show`,
  `orca orchestration worker-show` and `orca orchestration worker-read`: all
  reads. Pages that show the same card share one read, an answer is reused for
  8 seconds (a minute for a worker that has ended), at most two of these
  commands run at a time per machine, and each has 4 seconds. The board's own
  reads do not wait for them. A read that fails is told inside the detail,
  with the last good data marked as old.
- **Only what is on the board.** A detail is given for an item the board shows
  now, or for one that an open card of the board names
  ([below](#cards-named-in-a-text)), and steps only for a worker in that item's
  own links; anything else is `404`, and no command runs for it. The page names a worker and a step by
  keys the board makes up; Orca's own handles never leave the Mac and are
  never taken from a request. A card and its question go by Orca's own ids.
- **What never leaves the Mac.** The board has no password, so what it sends
  is built from an allow-list, field by field. Of a worker's log that is the
  name of each tool with its own short description (for `Read`, `Edit` and
  `Write` the base name of the file; for any other tool the name alone) and
  what the worker said. Never sent: the command text and every other tool
  input, tool results, the worker's thinking, its assignment and mail, task
  specs, paths, and the ids of chats and worktrees. In the free text that is
  sent, strings in the common token shapes (GitHub, GitLab, Slack, AWS,
  Anthropic, OpenAI, Tailscale, Google and npm keys, the `hga_`, `hgp_` and
  `hgs_` keys of a tool in use here, JSON Web Tokens, `Bearer …`, private key
  blocks) and the name of a home folder are masked as a second line of
  defence. That net catches accidents, not everything: what a worker *says*
  is shown, so open the board only to machines you would let read your bots'
  work.
- **Text is text.** Nothing from an item or a log is ever put in the page as
  HTML. Only `http` and `https` addresses become links, opened in a new tab
  with `rel="noopener noreferrer"`.
- **Markdown is shown** in every text of an open card, as elements the page
  makes itself: headings, lists, tables, `**bold**`, code between backticks (as
  it is written: no mark is read inside it), and `[words](https://…)` as a link
  with its words. When the words of a link name another address than the one it goes to,
  that address is shown beside them. Everything else stays as it is written: a
  mark that is not closed, a table without its line of dashes, `2026. ` at the
  start of a line, and `[words](…)` to anything that is not a web address or a card.
- **A table that is too wide** scrolls sideways in a frame of its own, by touch
  or with the arrow keys, and says so above it. The page never does. `Xem thêm`
  never cuts a row in two. A row with more or fewer cells than the head keeps
  all it has.
- **On the board itself** a card shows the first line of words of such a text,
  never a line of a table.

#### Cards named in a text
`#45`, `M170` and `[words](item:45)` in a text open that card; `Quay lại`, Esc
and the browser's Back return to the one before. `#45` and `item:45` are counted
on the machine of the card that names them; `M170` is on the machine with that
mark. Not inside code, a link or a longer word, and not after `PR`, `issue` or
the name of a repository. A bare name has two digits or more: `Script #2` counts
scripts, `[words](item:2)` is a card. A number without a card stays text. A card
that the item itself links to stands under `Liên kết`, with its title.

- **A card that is no longer on the board** is read with
  `orca bot item show <number>`, and only when a card of the board that is not
  closed names it. The server looks that up in the text itself, so the address
  cannot be used to read any item by its number.
- **Limits.** At most 12 such cards per open card, read one after the other and
  kept for 10 minutes. The first answer waits for them at most a second; the
  others can be pressed after the next one.
- **Such a card is to read.** It leads only to cards that are on the board, its
  files are only named, and the steps of its workers are not shown.

#### The files of a card
`Tệp đính kèm` names the pictures and files its bot attached. Where a file is
on the Mac is never sent: a text that holds the path shows the name instead.

- **What opens**, in a new tab: `png`, `jpg`, `gif`, `webp`, `svg`, `html`,
  `txt`, `csv` and `log`, and in the panel: `md`; up to 20 MB, of a card on the
  board and of this Mac. Everything else is named, with `mở trong Orca`.
- **An `md` file is read in the panel**, drawn like the texts of a card: with
  its headings, lists, tables and links, and HTML in it as text. `Quay lại`,
  Esc and the browser's Back return to the same place in the card. `Mở tệp gốc`
  opens the file as it is, in a new tab. Of files with one name each keeps its
  own date, on top of the view as in the list; when the one that was chosen is no
  longer in the list, the board says so and opens none. A number in it opens a card that is on
  the board now or that the card itself names; any other stays text. Of a long file the
  beginning is drawn, at most 100,000 characters and fewer when it is all lists
  and tables, and the page says so.
- **Which file** is asked for by the card and a key the board makes from its
  path, never by the path itself. A key that is not in the list of that card is
  a 404, so a file attached meanwhile cannot open in the place of another. The real file, after symbolic links, must be an ordinary file inside
  `~/Library/Application Support/orca/agent-session-attachments`. This is the
  only folder of Orca the board reads itself.
- **A page that is attached can do nothing.** It is sent with a content security
  policy of `sandbox` and `default-src 'none'`: no script, nothing loaded, no
  form, no way to `/api/mark` or `/api/answer`. Only its own styles and pictures inside it show.
  A link in it opens when you press it, and never by itself.
- **Files of text are masked** like every other text. A picture is sent as it is.

### The runs of a tool on another machine
A bot may hand work to a tool on another machine of yours that does it in
runs: plan, code, build, test, judge, review, approval, merge. When that
machine gives the numbers of its runs at an address
([the contract](#what-the-other-machine-gives-version-1) is below), a card that
links to such runs shows them. Nothing of this is on unless you give the board
the address:
```bash
scripts/giao-ban/launchagent.sh runs-on http://<machine>/runs.json   # an http or https address
scripts/giao-ban/launchagent.sh runs-off                             # stop, and forget the last numbers
```
or `GIAO_BAN_RUNS_URL` for a board started by hand. Without an address the
board asks no other machine anything and looks as it did before.

- **Which run belongs to which card.** A run belongs to a card when a link of
  the card's item in Orca holds the run's `id` or the `id` of its task, as a
  whole UUID (a piece of one, or one inside a longer word, does not count).
  Such a link is then shown with the run, not again under `Liên kết` or in
  `Lịch sử`. Two runs of one task are one `Việc`; they are numbered by when
  they started, the newest first.
- **What a card shows.** A first tab with the tool's name, open when the card
  is opened. Each run with its state, the first line of what was asked, and
  its own numbers: rounds, minutes (to its end, else to the time the numbers
  were read), money, criteria that passed. A run at work shows its steps; a
  log follows, newest first, with all but the two newest rounds folded. The
  link to the run says on which machine it opens. Every word about the tool
  comes from its own data; a value the board does not know is shown as
  `không rõ`.
- **Only to look at.** Nothing approves, sends back, starts or stops a run.
- **How it is read.** By the board's server, never by the page: one `GET` to
  the address, 30 seconds after the answer before (the other machine renews
  its numbers that often). It gets 10 seconds, 1 MB counted while it is read,
  and no redirect is followed. What comes back is treated as a stranger's
  data: an answer that is not JSON, not version 1 or not in the shape is a
  failed read; every field is picked by name and checked; free text is cut,
  masked like every other text, and never becomes a link, a mark or HTML; an
  address must be `http` or `https`.
- **Numbers that are not of now.** When the read fails, when the other machine
  names a problem, or when its own read is more than 2 minutes ago, the card
  keeps the last numbers and says `Số liệu lần cuối, lúc …`, with the reason.
  An answer in which that machine has never read its tool replaces nothing.
  While no numbers were ever read, links to runs stay ordinary links and the
  card says so.
- **After a restart.** The last answer with numbers is kept in
  `~/Library/Application Support/giao-ban/runs-<port>.json`, for you alone
  (`0600`), written whole and then put in place. It holds only what the check
  let through and goes through the check again when it is read. `runs-off` and
  `remove` delete it.
- **What does not change.** Nothing new that writes, `127.0.0.1` only, the same
  content security policy (the page can still call only its own server), the
  phone, the allow-list, and the Orca commands. The address stands in the
  LaunchAgent only: it is in no answer and in no log.

#### What the other machine gives (version 1)
`GET <address>`, JSON in UTF-8, under 1 MB. The numbers below are made up.
```json
{
  "version": 1,
  "name": "name of the tool",
  "where": "name of the machine",
  "readAt": "2026-01-02T03:04:05Z",
  "problem": null,
  "runs": [{
    "id": "11111111-1111-4111-8111-111111111111",
    "task": "22222222-2222-4222-8222-222222222222",
    "title": "Today the demo prints the total twice",
    "state": "done",
    "merge": "merged",
    "step": null,
    "round": 2,
    "startedAt": "2026-01-02T02:40:00Z",
    "finishedAt": "2026-01-02T02:58:00Z",
    "costUsd": 1.25,
    "criteria": {"pass": 3, "total": 3},
    "reason": null,
    "url": "http://localhost:1234/executions/11111111-1111-4111-8111-111111111111",
    "log": [
      {"at": "2026-01-02T02:59:00Z", "kind": "merged"},
      {"at": "2026-01-02T02:58:00Z", "kind": "approved", "by": "ana"},
      {"at": "2026-01-02T02:55:00Z", "kind": "round", "round": 2, "stopped": null, "criteria": {"pass": 3, "total": 3}, "findings": 0, "next": "approval"},
      {"at": "2026-01-02T02:47:00Z", "kind": "round", "round": 1, "stopped": "review", "criteria": {"pass": 3, "total": 3}, "findings": 2, "next": "code"},
      {"at": "2026-01-02T02:40:00Z", "kind": "started"}
    ]
  }]
}
```
- `readAt`: when that machine last read its tool; `null` when it never has
  (then `runs` is empty). `problem`: `null`, `unreachable` or `refused`; with
  one, `runs` and `readAt` are of the last good read.
- `runs`: the newest first. `title`: the first line of what was asked.
- `state`: `queued`, `running`, `waiting`, `done`, `failed`, `cancelled`.
  `merge`: `null`, `pending`, `merged`, `failed`. `step`, the one at work:
  `plan`, `code`, `build`, `test`, `judge`, `review`, `approval`, `merge`, or
  `null`. A run in the queue may have `startedAt` `null` and `round` 0.
- `round`: how often code was written. `criteria`: the last judging, or `null`.
  `costUsd`: `null` when there is none to show.
- `reason`: `null` or one of `cancelled`, `expired`, `coding_failed`,
  `unverified`, `baseline_moved`, `merge_conflict`, `gate_red`, `error`.
- `log`, newest first. `kind`: `started`, `round`, `approved`, `rejected`,
  `merged`, `merge_failed`, `failed`, `cancelled`. For a `round`: `at` is when
  it ended, `stopped` the step that stopped it (`code`, `build`, `test`,
  `judge`, `review`) or `null`, `findings` what a reviewer raised or `null`,
  `next` one of `code`, `approval`, `end`.
- Times are UTC with a `Z`. A field the board does not know is left out; a
  field that is taken away or changes its meaning needs a new `version`.

### Run it
```bash
pnpm install        # with a Node that cannot build better-sqlite3: add --ignore-scripts
pnpm build
node dist/giao-ban/main.js          # -> http://127.0.0.1:4780
```

### Keep it running (LaunchAgent)
```bash
scripts/giao-ban/launchagent.sh install   # start now, and again at every login
scripts/giao-ban/launchagent.sh off       # switch it off; it stays off after a restart
scripts/giao-ban/launchagent.sh remove    # remove it: LaunchAgent, log and kept numbers of runs deleted
```
The [list of the reports you have seen](#reports-and-đã-xem) stays: without it
all of them would come back. So does the
[list of your answers](#answers-with-a-button).
`install` writes `~/Library/LaunchAgents/<label>.plist`, which runs the board
from this checkout and starts it again when it stops; the log is
`~/Library/Logs/<label>.log`. The script puts a new plist in the place of
the old one whole or not at all: when it cannot be written, the old one stays
as it is and the board runs on. Run `install` again to switch the board back on
after `off`, or after `pnpm build` of a new version. Nothing outside your own
`~/Library` is touched and no `sudo` is needed. Keep the checkout out of
`Documents`, `Desktop` and `Downloads`, or macOS asks for access to that folder.

### On your phone (Tailscale)
With [Tailscale](https://tailscale.com) on the Mac and on the phone, both in
your own tailnet and with MagicDNS on, the phone can open the board:
```bash
scripts/giao-ban/launchagent.sh phone-on    # prints the address: http://<name of the Mac>/
scripts/giao-ban/launchagent.sh phone-off   # this Mac only again
```
`phone-on` is for a board that is installed. It reads the two names of the Mac
in the tailnet from `tailscale status --json` (a short and a full one, say
`may-ban` and `may-ban.example.ts.net`), writes them into the LaunchAgent as
`GIAO_BAN_EXTRA_HOSTS`, and runs
`tailscale serve --bg --http=80 http://127.0.0.1:<port>`.

- **Who can see the board then.** The machines of your own tailnet, while
  Tailscale is on, and nobody else. There is still no password: every machine
  in the tailnet can read it, can press `Đã xem` on a report, and can answer
  a [question with buttons](#answers-with-a-button).
- **What stays closed.** The board itself keeps listening on `127.0.0.1` only,
  so nothing is open to the local network. Nothing is open to the internet:
  the script never runs `tailscale funnel`, and the board refuses every
  request that came in through Funnel (header `Tailscale-Funnel-Request`),
  should somebody switch Funnel on later. From the phone too, only
  [`Đã xem`](#reports-and-đã-xem) and the
  [answers](#answers-with-a-button) can be pressed. Besides `127.0.0.1` and `localhost` it answers to exactly the two
  names: another name, an IP address, or one of the names with a port gets
  `403`.
- **What is open.** Plain `http` inside the tailnet. Tailscale encrypts what
  goes between your machines, but there is no HTTPS certificate: that would
  change a setting of your Tailscale account and put the name of the Mac into
  the public certificate logs. Without one the phone cannot check who answers
  under the name, so open the address only while Tailscale is on. With it off,
  on a network you do not trust, another machine could answer for that name,
  and a page it left in the browser could read the board later.
- **Switching off.** `phone-off`, and also `off` and `remove`, take the entry
  of `tailscale serve` away: left behind, it would open whatever program uses
  the port next. `install` after `off`, or for a new version, brings the phone
  back if it was on.
- **Nothing of others is touched.** The script writes and takes away only the
  board's own entry. When port 80 of `tailscale serve` is used for something
  else, it stops and says so. It never runs `tailscale serve reset`, and it
  never answers a question of Tailscale (to switch a feature on in your
  account, for one): it stops and shows the question.
- **After the Mac is renamed in the tailnet** the new address answers `404`:
  Tailscale keeps the entry under the full name the Mac had when the entry was
  made, and changes entries under the present name only. Run `install` or
  `phone-on` again: it adds the entry for the new name, gives the board the
  new names, and prints the new address.
  `phone-off`, `off` and `remove` close port 80 of `tailscale serve`. The
  entry under the old name stays in Tailscale's config, not in use, and the
  script says so: it would be in use again as soon as port 80 of
  `tailscale serve` is used again (the board, with the phone on, refuses the
  old name with `403`). Only `tailscale serve reset` removes it, with
  everything else in `tailscale serve`. When something else on port 80 keeps
  such an entry open, the script touches nothing, says what is left, and ends
  with an error.
- **Without Tailscale**, or while it does not run, `install` works as usual
  and only says that the phone part is not on. When `off`, `remove` or
  `phone-off` cannot reach Tailscale to take the entry away, they say so, name
  the command that finishes the job, and end with an error.

| Var | Default | Purpose |
|-----|---------|---------|
| `GIAO_BAN_PORT` | `4780` | Port on `127.0.0.1`. |
| `GIAO_BAN_ORCA_BIN` | the `orca` inside `/Applications/Orca.app` | The Orca command to read with. |
| `GIAO_BAN_EXTRA_HOSTS` | none | Host names the board answers to besides `127.0.0.1` and `localhost`: plain names with commas, no port. `phone-on` sets it. A value that is not such a list stops the board at start. |
| `GIAO_BAN_RUNS_URL` | none | The address at which another machine gives [the runs of a tool](#the-runs-of-a-tool-on-another-machine): `http` or `https`, without a name, a password, a `?` or a `#`. `runs-on` sets it. Anything else stops the board at start. |
| `GIAO_BAN_PROJECTS_FILE` | none | The file with [the table of projects](#the-view-by-project): an absolute path. `projects-on` sets it. A file that cannot be used does not stop the board: the view by project says so. |
| `GIAO_BAN_LABEL` | `com.agentic-kanban.giao-ban` | Label of the LaunchAgent (script only). |
| `NODE` | first `node` on `PATH` | The Node the LaunchAgent runs (script only). |

---

## Project layout
- `server/src/` — TypeScript source (`index.ts` entry, `http/`, `mcp/`, `api/`, `db/`, `auth/`, `domain/`; `giao-ban/` is the Giao ban board).
- `design-system/` — static web UI assets served by the server.
- `giao-ban/` — the Giao ban board's page, served by its own server only.
- `scripts/` — `backup-db.sh`, `e2e-thin-client.sh`, dev/test helpers.
- `docs/` — `DEPLOY.md`, `CONNECT_MCP.md`, design + phase docs.
- `.ai/` — the agent workflow engine.

---

## License
[MIT](LICENSE)
