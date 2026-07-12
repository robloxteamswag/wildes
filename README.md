# Team Notes Pipeline

A local-first, browser-based production pipeline for your game team. Notes flow
**Note Taker → Admin Review → Developer Queue** — all inside one app. No copy-pasting
into Discord/Notion/anything else. No install, no build step.

## How to run

1. Open the `notes` folder.
2. Double-click **`index.html`** — it opens in your browser.

(Best in Chrome or Edge — needed for screenshot paste + the drawing tool.)

## The three logins

| Role | Login | What they do |
|---|---|---|
| **Note Taker** | name + color | Collect ideas, bugs, screenshots, feedback; log work time |
| **Admin** | name only (no password) | Review everything, approve/reject, see stats, run payments |
| **Developer** | name | Work the approved task board |

No passwords — just pick a role and type a name, so you can swap in and out quickly. Login is remembered per browser tab. Open separate tabs (or browser profiles) to act as different people — they sync live within the same browser.

## Games & tabs

Work is organized by **Game** (e.g. FPS, RPG, Fighting Game). Admins manage them on the
**🎮 Games** tab (bottom of the sidebar nav) — add, rename, delete. When a Note Taker makes a
tab (note page), they type the name and tap which game it's for. On the **Developer Board**, the
left sidebar is the list of games — click one to see just that game's tasks. So a note approved in
a "6/24 FPS Notes" tab shows up under **FPS** for the developers.

## The workflow

1. **Note Taker** creates a note (text + pasted/drawn screenshot). It starts as **Pending Review**.
2. **Admin** sees it and chooses:
   - **Approve → Dev Queue** — it becomes a developer task. There's a **5-second undo** window
     (with a countdown) in case it was a misclick. After that, the approved note **sinks to the
     bottom of the list — only on the admin's view** (pending / needs-changes stay on top). On the
     **note taker's view it stays exactly where it is**, so nobody re-writes a note they think vanished.
   - **Needs Changes** — pick a reason tag (Wrong picture / Fix wording / Confusing / Need more references). *Any* note taker can then jump in and fix it; editing sends it back to Pending.
   - **Reject** — type a reason. The note moves to the **🚫 Rejections** tab where the note taker sees it with your feedback as a learning point. (Reject replaces a separate delete.) Editing a rejected note sends it back to Pending.
3. **Developer** logs in and sees **only approved notes**, laid out as a task board.
4. Developer moves each task **Pending → In Progress → Finished**, and can leave **comments/questions for the Admin** on any task.

## What each role sees

**Note Taker**
- Project tabs, the shared notes in each tab (so they don't duplicate work).
- Compose notes, Ctrl+V screenshots, draw on images, edit/delete their own notes.
- Sees the status of their own notes (so they know what to revise).
- ❌ No dashboard, no stats, no approvals, no developer board.

**Admin**
- Every project, every note. Edit/approve/reject/needs-changes/delete any note.
- **📊 Dashboard:** one row per worker — total notes, approved, rejected, **Returns** (notes that bounced back as needs-changes/rejected), **First-try %** (share of approved notes that passed with no edits — the quality signal), and **last active** (date + time, "X days ago"). Click a worker's **notes count** to expand a breakdown by game → tab; click any **tab** to read their **actual notes** (text + screenshots) and judge quality. Filter by user/game, sort by any column.
- **💰 Payments:** click a worker to expand a **pie chart of their time by activity** — quickly spot someone whose hours are mostly "Watching training video" instead of real output (it even flags it).
- Sees developer comments on notes; can also open the **🗂 Developer Board** to track progress.

**Developer**
- **🗂 Developer Board** only — three columns: Pending / In Progress / Finished.
- Each task card shows project, screenshot (with annotations baked in), description, note taker's name, and approval time.
- Open a task → change status, read/add comments for the Admin.
- ❌ Cannot see raw/unapproved notes, cannot approve or reject.

## Work log & payments

**Note Takers** get a **🕒 My Work Log** tab. They log how long each piece of work took —
e.g. `Reviewing the game · 15m`, then `Writing notes · 15m`. Quick-fill chips speed up common
entries. Each entry has a date, optional project, activity, and minutes. The log groups by day
with a daily subtotal, plus **This week** and **All-time** totals at the top. Add to it every day.

**Admins** get a **💰 Payments** tab that totals everyone's logged time (default: this week,
toggle to all-time). Type each worker's hourly rate (saves automatically) and the app computes
**pay = logged hours × rate**, with a grand total to pay at the bottom. At the end of the week,
read off what each person is owed.

## Notes, images & editing

- Each note has a **Type** chosen with two toggle buttons: **Video Note** (default — from
  reviewing footage / a training video) or **Personal Find** (they spotted it themselves). It
  shows as a colored tag on the note, the dev task, and the board.
- A note can hold **multiple images** — keep pasting (Ctrl+V), dragging files in, or
  clicking **📎 Add image**. Each thumbnail has its own ✏️ draw and ✕ remove buttons.
- **Drawing:** click ✏️ on any image → pen tool with colors, brush size, and undo. The
  drawing is flattened into the image, so it travels all the way to the developer's task card.
- **Editing** opens the full composer (same as posting) in a popup — change the text and
  add/remove/draw on images. (When a note taker edits a rejected or needs-changes note, it
  returns to Pending Review.)

## Limits of the local version

- **Data is stored per browser** (localStorage). Two different computers won't see each other yet — that's the "server later" stage. Tabs in the *same* browser sync live.
- Storage is limited (~5–10 MB); images are auto-downscaled. Back up via **Settings → Export**.
- Passwords/identity are client-side only — fine for a trusted local team, not real auth.

## Going online later

All persistence goes through the `Store` object in `app.js`:
- Replace `Store.load()` / `Store.save()` with `fetch()` calls to a backend.
- Replace the `BroadcastChannel` sync with WebSockets for real-time multi-machine updates.
- Turn the three logins into real accounts + authentication.

Everything else — rendering, dashboard math, the developer board, drawing, the pipeline
logic — stays the same.
