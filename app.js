/* =========================================================================
   Team Notes Pipeline — local-first, 3-role internal workflow
   -------------------------------------------------------------------------
   ROLES:  note_taker  ->  admin  ->  developer
   FLOW:   note created (pending) -> admin approves -> appears on Dev Board
           admin rejects / needs_changes -> stays with note taker to revise

   ARCHITECTURE NOTE (local first, server later):
   All persistence goes through `Store`. It currently uses localStorage.
   To go online, replace Store.load()/save() with fetch() to a backend and
   swap the BroadcastChannel sync for websockets. Nothing else touches storage.
   ========================================================================= */

(function () {
  "use strict";

  /* ----------------------------- Constants ----------------------------- */
  const STORAGE_KEY = "teamNotes.v2";
  const SESSION_KEY = "teamNotes.session";
  const GRACE_MS = 5000; // undo window after approving before a note sinks to the bottom (admin view)

  // lots of distinct shades so no two note takers share one (light/dark blues, reds, etc.)
  const USER_COLORS = [
    "#7aa2ff", "#3d6bff", "#1e3a8a",   // blue: light / medium / navy
    "#5ee08a", "#22a83f", "#0b5523",   // green: light / medium / forest
    "#ff8a80", "#f5333f", "#9b1c1c",   // red: light / medium / dark
    "#caa6ff", "#8b5cf6", "#5b21b6",   // purple
    "#ffb067", "#f0883e", "#b4530f",   // orange
    "#ffd86b", "#d29922", "#8a6500",   // yellow / gold
    "#5fd7d0", "#14b8a6", "#0e6b6b",   // teal
    "#ff9fb6", "#e85d75", "#a01243",   // pink / rose
    "#9ad0ff", "#56d4dd", "#a5d6a7"    // sky / cyan / mint
  ];

  const STATUS = {
    pending: { label: "Pending Review", cls: "status-pending" },
    approved: { label: "Approved", cls: "status-approved" },
    needs_changes: { label: "Needs Changes", cls: "status-needs_changes" },
    rejected: { label: "Rejected", cls: "status-rejected" }
  };

  const CHANGE_REASONS = ["Wrong picture", "Fix wording", "Confusing", "Need more references"];

  // a note's origin/type (Video Note is the default — most common)
  const NOTE_CATEGORIES = [
    { value: "video", label: "Video Note" },       // from reviewing footage / training video
    { value: "personal", label: "Personal Find" }  // found it themselves
  ];
  const DEFAULT_CATEGORY = "video";
  function catLabel(v) { const c = NOTE_CATEGORIES.find(function (x) { return x.value === v; }); return c ? c.label : null; }

  const DEV_STATUS = {
    pending: { label: "Pending", cls: "dev-pending" },
    in_progress: { label: "In Progress", cls: "dev-in_progress" },
    finished: { label: "Finished", cls: "dev-finished" }
  };
  const DEV_COLUMNS = ["pending", "in_progress", "finished"];

  // What's-new log (newest first). Keep adding a new entry at the TOP each patch.
  // go: where clicking takes you (a view name, or a demo key). aud: role to hop into so it's visible.
  const CHANGELOG = [
    { title: "Dragged cards LOCK IN 🔒", date: "Jul 11", items: [
      { t: "Dragging a dev-board task to In Progress / Finished could silently not register — if a background refresh redrew the board mid-drag, the browser cancelled your drag and the card snapped back like it went back in time. The screen now waits until you’ve dropped the card before refreshing (same protection typing has had). Applies to all dragging — urgent task reordering too", where: "Developer Board", go: "devboard", aud: "dev" }
    ] },
    { title: "❗ WRONG JUDGMENT — the admin has the final say", date: "Jul 11", items: [
      { t: "Good/Bad on a talent card is the poster’s opinion — the admin is the referee. Admin right-clicks a rated card → ❗ WRONG JUDGMENT: the rating flips to the opposite and the card gets an “❗ overruled” badge (right-click again to clear the mark if you change your mind)", where: "Asset Manager", go: "assets", aud: "admin" },
      { t: "The flip asks WHY (optional): type a quick reason and it shows on the poster’s notification as a learning point — or just press Enter to skip it", where: "Asset Manager", go: "assets", aud: "admin" },
      { t: "Ratings are now Good / DECENT / Bad — a middle option for the “fine but not fire” people (old “average” ratings from the first 3-tier era show as Decent again). Wrong judgment offers BOTH other options: rated Good? You can overrule to Decent or to Bad", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "When your call gets overruled, you’re told: a card appears in your 🔔 Notifications — “you marked X as Bad — they’re actually Good” — with a button to their card, and it counts on your 🔔 badge until you dismiss it", where: "Notifications", go: "rejections", aud: "any" },
      { t: "The Notifications stats swap: 🚨 Urgent posted + 🗂 Tabs made are gone, replaced by ❗ Wrong judgments (hover it for the team mini-leaderboard — fewest wins 🧐)", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Submitted people stay ON TOP 📌", date: "Jul 11", items: [
      { t: "Submitting talent could look like it failed: the card popped up, then “poof” — a background refresh was shoving the just-added person to the BOTTOM of the review pile (they were never deleted, just buried under everyone else, so people kept re-submitting). The review grid now always shows newest people first, and a refresh can’t shuffle a fresh add out of sight", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "If anyone still sees a person truly disappear: click 🔍 Check what’s saved (Talent tab) — it reads the database directly and settles “saved or not” instantly", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Spreadsheet rows click through to the card 🔎", date: "Jul 10", items: [
      { t: "Clicking anywhere on a spreadsheet row now jumps straight to that person’s talent card — pictures, portfolio link, hire buttons, everything. Editing moved to right-click: right-click any cell → ✏️ Edit that column (plus move/remove options)", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "The card you jump to is impossible to miss now — it grows slightly and PULSES with a golden glow for a few seconds (search jumps too)", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Spreadsheet columns SORT on click: Price range → cheapest first (“40k” and “$300-350” both understood), Payment method → 💳 PayPal first, click again → 💎 Robux first, again → off, Availability → ⚡ soonest start first (today, then dates, “later” sinks). They STACK — check Payment + Price and you get PayPal people first, cheapest at the top", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Post just the link — Acquire does the rest 🖼", date: "Jul 11", items: [
      { t: "Contact roles trimmed: Twitter / X is gone from the dropdown (old contacts saved with it still show)", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Pick “Other” as a contact’s role and a box appears — type any role you want (Investor, Builder, their friend…)", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Every game card takes a 🗒 note now — “couldn’t find the person, no discord, no socials” — via the 🗒 Note button or right-click (click the note to edit it)", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "New 📝 Notes sub-tab inside Acquire: one shared scratchpad for the hunt in general — leads, who said what, what to try next. Saves by itself when you click away", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Contact handles that are links (discord.gg/…, twitter.com/…, any URL) are clickable now and open in a new tab", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Right-click a PERSON’s row on a card → see who added that contact (hover shows it too). The card’s own right-click also names who added the game link and who wrote the note", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Paste ONLY a Roblox game link when posting to Acquire and the game’s official thumbnail AND name appear on the card by themselves — no screenshotting, no typing the title. Works when adding a link to an old card too. (A pasted picture always wins — auto-fill never covers it)", where: "Acquire Game", go: "acquire", aud: "any" }
    ] },
    { title: "Cleaner Acquire cards 🧹", date: "Jul 11", items: [
      { t: "The big dashed “Click or paste a screenshot” box is gone from posted Acquire cards. Click the card and paste (Ctrl+V) — or drag a picture on — and it just registers. Right-click → 📎 Add a screenshot if you’d rather pick a file", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Same for the post form: click anywhere in the box and paste — the screenshot registers without touching the ＋", where: "Acquire Game", go: "acquire", aud: "any" }
    ] },
    { title: "Acquire: game links + 🙋 I’m doing this", date: "Jul 10", items: [
      { t: "Posting a game to acquire now takes a 🔗 game link — the card gets a big “🎮 Open the game ↗” button that jumps straight to it. Older cards have a “🔗 Add game link” button", where: "Acquire Game", go: "acquire", aud: "any" },
      { t: "Game producers (and admins) can claim a game with 🙋 I’m doing this — your name pops on top of the card, urgent-task style, so no two people chase the same game. Tap again to step off", where: "Acquire Game", go: "acquire", aud: "producer" },
      { t: "When someone claims a game, everyone else watching gets a slide-in “🙋 NAME is doing it” card (top-right, like the approval pings) — click it to jump to the Acquire tab", where: "Acquire Game", go: "acquire", aud: "producer" }
    ] },
    { title: "Full sweep: every edit survives a refresh 🛡️", date: "Jul 10", items: [
      { t: "Developers: moving a task to In Progress / Done and having it bounce back is the same refresh race as the double-approve bug — the fix that shipped this morning covers it too. If it still happens to you, fully close and reopen the app once: you’re on old code", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "Audited EVERY feature for this bug family. Two last holes found and closed: an admin’s tab-config change (sidebar order, tab names, hide/show, effects) and pay-rate edits could still be dropped by a badly-timed refresh. Now every kind of edit, everywhere, survives a refresh and re-saves itself", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Pasted pictures stick 📸", date: "Jul 10", items: [
      { t: "Pasting a picture onto a talent/ad card only saved AFTER the upload to storage finished — a slow or failed upload (or a refresh landing in that window) meant the picture was never saved at all and simply vanished, so asset managers were pasting the same screenshot again and again. Pictures now save instantly with the card, and the upload catches up in the background", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Same family as the double-approve bug: a background refresh could prefer an older copy of a card and silently drop a just-added picture, a removed picture, or an ad-text edit. Your change now always wins and re-saves — including ad replies and the talent cards they create", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Approvals stick the first time ✅", date: "Jul 10", items: [
      { t: "Approving a note right after posting it (or while teammates were online) could silently un-approve — the note jumped to Approved, then teleported back, and you had to approve it TWICE. A background refresh was landing in the split second before the approval saved and overwriting it with the older copy. Notes (and tabs, games, time entries) now keep your unsaved change through any refresh and re-save it automatically", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "📊 Spreadsheet — compare quotes per project", date: "Jul 10", items: [
      { t: "Asset Manager has a new 📊 Spreadsheet page: make a tab per project (UI Ball game, Baseball map, FPS guns…) and see everyone’s Discord name, price range, payment method, availability and notes side by side — like the sheet we kept by hand, but it lives in the app", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Every row IS the person’s real profile — edit a cell and their card in 🎨 Talent / ⭐ Saved updates too (same record, not a copy). Right-click any card → 📊 Spreadsheet tab… to pull them onto a project, or type a new person into the sheet’s bottom row and they save as a ⭐ Saved contact automatically", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Right-click a spreadsheet tab to rename it, set a timeframe (shows next to the name), or delete it — deleting a tab never deletes the people on it", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "The sheet reads the 📝 Hire form too: if a column is empty it shows the hire amount, Robux/PayPal + username, start date and hire notes — so people you filled the hire pop-up for never look blank", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Typing a Discord name that’s already on file into the sheet’s bottom row now LINKS to that person (fills in what you typed, keeps everything they had) instead of creating a blank duplicate", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Close-but-not-exact names get a “🤔 Same person?” pop-up — type “aejer” when “aejer_” exists (or one letter off) and it asks: Yes uses their existing card, No makes a new person", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Right-click a ⭐ Saved card → 🗑 Delete this person forever — handy for cleaning up accidental duplicates", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "📌 Post an Ad is tucked away for now to keep the focus on Talent + the Spreadsheet (nothing deleted — it can come back anytime)", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Saves survive long outages 🛟", date: "Jul 4", items: [
      { t: "During a database-provider outage, saves used to quietly stop retrying after 6 tries and nag every 20 seconds. Now the app retries every 30 seconds FOREVER until it gets through (your changes wait safely on your device), and it explains what’s happening at most once per 5 minutes", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Portfolio links always open right 🔗", date: "Jul 4", items: [
      { t: "Clicking Portfolio ↗ used to dump you on a 404 if the link was saved without https:// in front — the browser treated it as a page on OUR site. Links like “site.com/xyz” now open correctly, and portfolio fields that are just words show as “💬 Check discord chat” — a note, not a link, so nothing teleports you anywhere. No re-typing needed — every existing card is fixed", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Login never hangs + Guest button 🧪 + 🔥/👎", date: "Jul 4", items: [
      { t: "Log in can’t get stuck on “Logging in…” anymore — if the server doesn’t answer in 15s (or anything else goes wrong) it tells you exactly what happened instead of spinning forever", where: "Login", go: "live", aud: "any" },
      { t: "TEST SITES ONLY: a 🧪 Sign in as Guest button on the login screen — testers get in with one click, no account needed. It never shows on the real site", where: "Login", go: "live", aud: "any" },
      { t: "Good / Bad ratings are back (no Average) — clean text buttons on every talent card, review AND Saved. Rating someone never moves their card; only ⭐ Save / 🔄 Straight to In Progress send them to the Saved tab. Click the active rating again to clear it", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Fixed a wrong scary popup: while the database was recovering from the outage, saves showed “missing a column — run SQL”. That was a recovery hiccup wearing the wrong costume — it now retries quietly, and the SQL popup only appears for a genuinely missing column", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "The app says so when the server is down 🚧", date: "Jul 4", items: [
      { t: "If the database provider has an outage (like today’s), the app used to sit on the 📝 splash forever. Now after 12 seconds it tells you what’s happening, retries by itself every 45s, and has a 🔄 Retry button. Your data is never lost during an outage — it all comes back when the server does", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Edit talent cards any time ✏️", date: "Jul 4", items: [
      { t: "Right-click any talent card (Talent review or ⭐ Saved) → ✏️ Edit details — change the discord name, portfolio link, pricing or skill after it’s posted. Great for adding pricing later once you’ve talked to them", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Right-click → 🗒 Add a note pins a free-text note to the card (quotes, vibes, what they’re good at…). Click the note to edit it; save it empty to remove it", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "The add-talent form is just Discord + portfolio + skill now — pricing moved to step 2 (✏️ Edit details after you’ve talked numbers)", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "The 🔎 search got a ✏️ pencil on every match — type a name, click the pencil, and their edit pop-up opens right there. Change a price without ever hunting for the card", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Personal reminders land instantly ✅", date: "Jul 4", items: [
      { t: "Fixed: adding a reminder (Enter or ＋ Add) sometimes looked like it didn’t go through, then it showed up minutes later. If the app quietly refreshed while you were typing, your add landed on an outdated copy of the list. Adds, check-offs and removes now always hit the live list", where: "Personal", go: "personal", aud: "admin" }
    ] },
    { title: "No more scroll-fight when selecting text ✍️", date: "Jul 4", items: [
      { t: "Writing or editing a long note used to be a tiny box with its own scrollbar — drag-selecting text made it jump up and down so you could never grab exactly what you wanted. The box now grows to fit all your text, so selecting and deleting is calm and precise", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Worker breakdown shows their tabs 📂", date: "Jul 3", items: [
      { t: "Open a worker on the $ubmit Time table (the pie-chart view) and you now see 📂 the note tabs they actually contributed to — “7/3 bomb · 4”, “7/1 pick a side · 2”… newest first. Click a chip to jump straight into that tab", where: "$ubmit Time", go: "worklog", aud: "admin" }
    ] },
    { title: "Talent pipeline 🔄✅ + hire form 📝", date: "Jul 3", items: [
      { t: "👎😐🔥 ratings are gone — reviewing talent is now just ⭐ Save (or 🔄 Straight to In Progress if you’re contacting them right away). Both move the person to the ⭐ Saved tab", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Right-click a ⭐ Saved talent card → 🔄 Move to In Progress — they jump to the top of the page. When you’re done with them, hit ✔ Done and they file under ✅ People we actually used at the bottom, so tried people never mix with the untried pile", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Right-click (or the 📝 Hire button) opens a quick hire form: 💳 PayPal (how much + their email) or 💎 Robux (how much + Roblox username), notes, and a start date you tap from chips — Today, then a week of dates, or ⏳ Later. No calendar scrolling", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Done with someone completely? ↩ Unsave (button or right-click) sends them back to the 🎨 Talent pool — and re-saving them later starts them fresh in ⭐ Saved", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Done urgent tasks lock 🔒 + talent search 🔎", date: "Jul 3", items: [
      { t: "Once an urgent task is DONE (enough people took it, or an admin finished it), the ‘Take This Task’ button locks — it greys out as ‘✔ Done — closed’. People who already took it can still un-click their own ✓ if it was a mistake", where: "Urgent Task", go: "urgent", aud: "any" },
      { t: "Asset Manager has a 🔎 search on the right of the tab bar: type a discord name (or skill/price), click the match, and it jumps to that person’s card — on Talent or ⭐ Saved, wherever they live — and glows it so you can’t miss it", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Fixed ‘Approve didn’t stick’: clicking Approve/Reject right after a background refresh could land on a stale copy of the note and silently save nothing. All status buttons now act on the live note", where: "Notes", go: "notes", aud: "admin" }
    ] },
    { title: "Dev Board shows whole pictures 🖼 + ‘Not sure yet’ sticks", date: "Jul 3", items: [
      { t: "Task cards now show EVERY picture in full — no more cut-off strips, no more hidden 2nd/3rd screenshots. Click any picture to open it big (admins can draw on it there too)", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "Fixed: right-click → 🤔 Not sure yet wasn’t surviving a refresh (a teammate’s save could overwrite it). It now merges like everything else — newest decision wins on every device", where: "Notes", go: "notes", aud: "admin" },
      { t: "Fair stats, part 3: if an admin COMMENTS on a still-pending note (clarifying it for the coder), approving it later is a normal approve — not 🔥 First-try. Comments made after a decision don’t change anything", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Admins can draw on note pictures ✏️", date: "Jul 3", items: [
      { t: "Click any picture on a note (admin) → a ‘✏️ Draw on this’ button appears. Circle the bug, add text, hit Save markup — the marked-up picture replaces the original for EVERYONE. Great for pointing at exactly what’s wrong", where: "Notes", go: "notes", aud: "admin" },
      { t: "Fair stats: if an admin personally edits someone’s note OR draws on their picture before approving, that’s a normal approve now — not a 🔥 First-try (the card shows ‘✏️ Approved after edits’ instead)", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Live pop-ups + tougher urgent tasks 🔔🚨", date: "Jul 3", items: [
      { t: "While you’re using the app, a card now slides in the moment YOUR note gets approved (🎉), bounced for changes (🔄), rejected (🚫) — or when someone comments on it (💬). Click the card to jump straight to the note", where: "everywhere", go: "live", aud: "any" },
      { t: "Urgent tasks now also save as their own database rows — the rare ‘I posted it, it popped up, then vanished’ glitch (two saves crossing in the same second) can’t eat a task anymore; it restores itself on the next load", where: "Urgent Task", go: "urgent", aud: "any" },
      { t: "The ‘Mark finished’ button on urgent tasks is now called ‘Take This Task’ (works exactly the same)", where: "Urgent Task", go: "urgent", aud: "any" }
    ] },
    { title: "Open shifts + un-killable Personal tab 🗓✅", date: "Jul 3", items: [
      { t: "Availability now supports MULTIPLE shifts per day — e.g. Monday 2–5 AM and 6–8 PM. Hit ‘＋ Add another shift’ under any day. Everyone’s existing hours are untouched; totals, rankings and the coverage bars count all shifts", where: "$ubmit Time", go: "worklog", aud: "producer" },
      { t: "Personal reminders now ALSO save as their own database rows (like talent does) — even if an old device wipes the shared data, your list restores itself on the next load. Re-add your reminders once more; this time they physically can’t be lost", where: "Personal", go: "personal", aud: "admin" }
    ] },
    { title: "Tidier talent & ad cards 🧹", date: "Jul 3", items: [
      { t: "The big ‘Click or paste a screenshot’ box is gone from POSTED talent and ad cards — it was eating half the screen. It’s now a small ＋ (and you can still paste an image straight onto a card). The full paste tray is still there when you’re composing a new post", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Videos open in a new tab now 🎥↗", date: "Jul 1", items: [
      { t: "Clicking ▶ Watch video example now opens the video in its own browser tab (Google Drive, YouTube…) instead of playing inside the app — watch and pause over there while you keep working here", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "New for admins: ✅ Personal — your private daily checklist", date: "Jul 1", items: [
      { t: "A new admin-only tab where you keep your own reminders (work on this game, check the asset team…). Check things off as you do them — checkmarks reset every morning so it doubles as your daily routine. Only you see your list, and it has the full save protection (add on one device, it's everywhere; deletes stay deleted)", where: "Personal", go: "personal", aud: "admin" },
      { t: "Future-proofing: a device on an older version of the app can no longer erase a NEWER feature's data when it saves — unknown sections are carried through untouched", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Copy text off notes easily + edit-after-picture fix ✏️📋", date: "Jul 1", items: [
      { t: "You can now highlight and copy text on notes and urgent tasks like normal — dragging to reorder only happens when you grab the ⠿ grip (top of the card). No more accidental dragging while selecting words", where: "Notes", go: "notes", aud: "any" },
      { t: "Fixed: after changing a note’s picture, editing the TEXT wouldn’t stick (you could type and submit but it reverted). The edit was landing on a stale copy of the note — it saves to the live one now", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Two-people-at-once protection across the WHOLE app 🤝🌍", date: "Jul 1", items: [
      { t: "The merging that fixed notes + comments now covers everything: whiteboard, urgent tasks, prompt feed, acquire, asset requests, team testing, dev messages, attached videos, recaps and the live feed. Two people working in the same place at the same time both keep their stuff — nobody's save can wipe the other's", where: "everywhere", go: "live", aud: "any" },
      { t: "Deletes stay deleted everywhere too — removing a whiteboard picture, urgent task or prompt chain can't come back from a teammate's device", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Talent gets a Skill field 🛠 + new tabs pop to the top", date: "Jul 1", items: [
      { t: "New 4th field when adding talent: Skill (UI, map making, modeling, coding…). Shows on the card as a purple 🛠 tag, works in search too. Every field is optional now — fill in whatever you have, no worries", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Making a new tab now puts it at the TOP of the sidebar list (it used to sink to the bottom) and opens it right away", where: "Notes", go: "notes", aud: "producer" }
    ] },
    { title: "No more false 'data too large' popups 🔕", date: "Jul 1", items: [
      { t: "When two devices save at the exact same instant, the database briefly says 'wait your turn' (a lock timeout). The app wrongly blamed data size and popped a scary alert. Now it just quietly retries a second later — no popup. You only get an alert if saving genuinely fails over and over", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Two people editing the same note no longer erase each other 🤝", date: "Jul 1", items: [
      { t: "When an admin marks Needs Changes while the author is retyping the note at the same time, each save used to wipe the other person’s change (he retypes, you re-save, repeat…). Saves now merge FIELD BY FIELD — your status change and his new text both survive, no matter who hits save last", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Comments on notes stick now + show in the Live Feed 💬", date: "Jul 1", items: [
      { t: "Fixed comments/replies under notes vanishing after a refresh: when a teammate’s device saved at the same time, its copy (without your brand-new comment) overwrote yours. Comments from all devices are now MERGED together — nobody’s save can erase anyone else’s comment. Deleted comments still stay deleted", where: "Notes", go: "notes", aud: "any" },
      { t: "Replies now show up in the Command Center Live Feed (“💬 kailey replied on …”) — click the row to jump to that note", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { title: "ROOT CAUSE: image storage was rejecting ALL uploads 📸🚫→✅", date: "Jul 1", items: [
      { t: "The console showed it plainly: the image storage bucket had a security rule blocking every upload. Pasted pictures got trapped as raw text inside notes/data, writes grew too big, saves died, posts vanished. Fix = run supabase-FIX-EVERYTHING.sql once (unblocks the bucket + removes the approval write-block + gives big saves more time)", where: "everywhere", go: "live", aud: "any" },
      { t: "Fixed a bug where a note whose save FAILED was marked as saved anyway and never retried (it looked fine until refresh wiped it). Failed rows now retry on every save, and one bad note can't block the others from saving", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "FOUND IT: the app's data hit 10 MB and saves were dying 🧹💥", date: "Jul 1", items: [
      { t: "The real reason saves kept failing: pasted screenshots were getting stuck inside the shared data as raw text (each one 0.5–3 MB). It ballooned to ~10 MB — too big for the database to write — so EVERY save (notes, dismissals, ratings) was randomly dying. A new cleaner now runs at login: it moves stuck images to proper image storage and shrinks the data back down automatically", where: "everywhere", go: "live", aud: "any" },
      { t: "If a save ever fails from oversized data again, the cleaner kicks in on the spot and retries — it should never silently rot again", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Brand-new dismiss engine (its own table) 🆕", date: "Jul 1", items: [
      { t: "Rebuilt Dismiss from scratch. A dismiss is now saved as its own tiny database row (like the Asset Manager fix) instead of inside the big shared blob — so it can’t be lost to a save race or a blocked note. Dismiss once and it’s gone for good", where: "Notifications", go: "rejections", aud: "any" },
      { t: "You can now RIGHT-CLICK any notification card → ✕ Dismiss this notification (works for everyone, not just admins)", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "THE fix: one bad note no longer blocks every save 🎯", date: "Jul 1", items: [
      { t: "Root cause found. Saves write the notes table first; if that write was blocked (e.g. an account not yet approved by the database’s security rule), it errored out and your settings/dismissals never saved either — so dismisses ‘came back’. Now every table saves independently: a blocked note can’t stop your dismiss/edit from saving", where: "everywhere", go: "live", aud: "any" },
      { t: "Save errors now name the real reason — most often ‘this account isn’t approved yet’ — instead of a vague internet message. Admins approve people in Settings → Team & Roles", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Found the silent save bug + Clear-all notifications 🧹", date: "Jul 1", items: [
      { t: "A failed save of the shared data used to be SILENT — no error at all — so a dismiss/edit looked done, then ‘came back’ after refresh because it never actually saved. Now if a save fails you get a clear message (including if the data got too big to save). This is likely the real culprit behind ‘it keeps coming back’", where: "everywhere", go: "live", aud: "any" },
      { t: "Added a ‘🧹 Clear all notifications’ button at the top of the Notifications tab — wipe them all in one click. (Admins can also right-click any note → 🗑 Delete note.)", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Big anti-disappearing-data fix — one guard for everything 🛡️", date: "Jul 1", items: [
      { t: "Fixed the root cause behind ‘I changed it, refreshed, and it reverted / came back’ for EVERY feature at once (dismissing, urgent tasks, videos, prompt feed, etc.) — not one key at a time. If the app refreshes in the background a split-second after you make a change, your change is now held onto and re-saved instead of getting wiped", where: "everywhere", go: "live", aud: "any" },
      { t: "Verified with an automated test: dismiss a post → refresh → it stays gone; a new urgent task survives the same refresh; a teammate’s change still comes through; a real delete stays deleted", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Dismissed notifications actually stay dismissed ✅", date: "Jul 1", items: [
      { t: "Fixed the real bug: you’d dismiss a rejected/notification, refresh, and it came back. A background refresh was replacing your data a split-second after you clicked, dropping the dismiss before it saved. Now a dismiss is held through any refresh and re-saved, so once it’s gone it’s gone", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Admin can clear a teammate's notifications for good 🧹", date: "Jul 1", items: [
      { t: "When you switch into a teammate’s account (Settings → view their account) and hit ✕ Dismiss on a notification, it now actually SAVES — it won’t come back after a refresh. Everything else in that view stays read-only, so you can’t accidentally change their account", where: "Notifications", go: "rejections", aud: "admin" },
      { t: "Dismissed notifications are also protected from stale devices now — once cleared, they stay cleared", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Cleaner Notifications — dismiss and it's gone 🔕", date: "Jul 1", items: [
      { t: "Removed the ‘🎉 Your notes are LIVE — go test them!’ section from Notifications — it was cluttering the tab", where: "Notifications", go: "rejections", aud: "any" },
      { t: "Rejected posts and ‘tagged you’ notifications now have a ✕ Dismiss button. Click it once you’ve seen it and it’s gone from your notifications for good — no more stuck messages", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Asset Manager talent + ads now saved for good 🗃️🔒", date: "Jul 1", items: [
      { t: "Every talent and ad now gets its OWN spot in the database (a new am_items table) — not just the shared settings blob. That means a stale phone or old-code device can no longer wipe the people your team added or bounce a Bad/Average/Good rating back to ‘needs review’. Adds and ratings stick", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "If a glitch ever blanks the list, the app now pulls everyone back from that durable table on the next load automatically", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Click a live-feed item to jump to it 👆", date: "Jul 1", items: [
      { t: "Rows in the Command Center Live Feed are now clickable — click one and it takes you straight to that note (opens it), ad, talent, urgent task or time log. A little ↗ shows on the ones you can open", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { title: "Data self-heal + version check 🛡️", date: "Jul 1", items: [
      { t: "The app now RESTORES a whole section (videos, urgent tasks, prompt feed, etc.) if a load comes back with it wiped but any updated device still has it — and re-saves to heal the cloud. It won’t undo a real delete, only a glitch-wipe", where: "everywhere", go: "live", aud: "any" },
      { t: "Added a tiny version number at the bottom of the sidebar. Every device should show the SAME one — if a phone/tab shows an older number, it’s running old code (the usual cause of things vanishing); fully close and reopen it", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Admins get pinged on dev questions 🔔", date: "Jun 30", items: [
      { t: "The two separate comment systems are now ONE thread on each note/task (dev ↔ admin ↔ note-taker). Admins are automatically in every thread, so when a developer asks a question on a note you approved, it pops in your 🔔 Notifications — and re-pings each time someone replies. The note-taker can now see and answer those questions too", where: "Notifications", go: "rejections", aud: "admin" }
    ] },
    { title: "Asset Manager: rapid uploads can’t vanish anymore 🛟", date: "Jun 30", items: [
      { t: "Found the deeper cause of “I posted 20, only 7 stuck”: when you upload fast while the team is active, a background refresh could replace the data mid-batch and drop the ones not yet saved. Now loads and saves can’t overlap, and anything you just added is preserved through a refresh and pushed up. (Uploading as admin vs asset manager never mattered — it was this timing bug.)", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Fixed: developer game count stuck (e.g. 2/3)", date: "Jun 30", items: [
      { t: "A developer’s 🎮 games count was counting games you’d deleted, so it showed things like 2/3 even with nothing checked. Now it only counts games that still exist, and deleting a game cleans its ID out of everyone it was assigned to", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "THE fix: your data can’t vanish anymore 🔒", date: "Jun 30", items: [
      { t: "Found the real root cause of things disappearing (Asset Manager, availability, urgent tasks, etc.): on a network blip the app was resetting ALL of that to empty, and that empty could then save over your real data overnight. Now the app NEVER wipes it on a blip — it keeps what you have and reconciles on refresh. Plus a self-heal that restores Asset Manager from memory if a load ever comes back empty. This is the one that stops the “I posted it and it’s gone” nightmare", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Request videos on the Developer Board 🎬", date: "Jun 30", items: [
      { t: "Right-click a task on the Developer Board → 🎬 Request a video (same as Notes). The task shows a “video requested” flag, and the developer just right-clicks → 🎥 Add a video and pastes the link — done. Attached clips play right on the card", where: "Developer Board", go: "devboard", aud: "any" }
    ] },
    { title: "Notes stop disappearing + safer deleting 🔒", date: "Jun 30", items: [
      { t: "Fixed the scary one — a brief network blip could make your notes flash empty until you refreshed. Now the app keeps your loaded notes if a refresh comes back empty or errors, so they don’t vanish (and it makes the data safer too)", where: "Notes", go: "notes", aud: "any" },
      { t: "Locked down deleting: only an admin can delete a whole tab (that would remove everyone’s notes in it). Game producers can still delete their OWN notes, but not anyone else’s and not whole tabs", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Removed Super Admin — admin has full control again", date: "Jun 30", items: [
      { t: "Took out the Super Admin tier and its tabs (Game Ideas / Thinking Points) — it was causing glitches. Admin is back to full free-range control and always sees every tab, including the Developer Board. Nothing you set can hide tabs from you anymore", where: "everywhere", go: "live", aud: "admin" }
    ] },
    { title: "Safety valve: no more accidental data wipes 🛡️", date: "Jun 30", items: [
      { t: "Added a hard guard so a glitchy/empty load can never delete a whole table of your games, tabs, or notes at once. If the app briefly loads nothing, it now leaves your real data untouched instead of syncing the emptiness. A plain refresh brings everything back", where: "everywhere", go: "live", aud: "any" }
    ] },
    { title: "Fixed: notes vanishing while you write 🛟", date: "Jun 30", items: [
      { t: "Big one — while writing or editing a note, a background refresh (from anyone else’s activity) could rebuild the note box and wipe everything you’d typed or drawn. Now the box is left alone while you’re in it, AND your in-progress note is kept as a draft that comes right back if a refresh sneaks in. No more losing a note you were about to post", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Fixed: admin previewing Developer saw no games", date: "Jun 30", items: [
      { t: "When an admin used the top role-switcher to preview the Developer role, the board showed “no games assigned” (it was limiting you to your own assigned games — which admins don’t have). Admins now see every game while previewing Developer, as expected", where: "Developer Board", go: "devboard", aud: "admin" }
    ] },
    { title: "Super Admin hub + ✨ special tab effects", date: "Jun 30", items: [
      { t: "The 💡 Game Ideas tab is now 👑 Super Admin with two sub-tabs: 💡 Game Ideas and 🧠 Thinking Points — a quick bullet list for stuff you don’t want to forget (type, Enter, it stacks; ✕ to dismiss)", where: "Super Admin", go: "gameideas", aud: "admin" },
      { t: "Right-click any sidebar tab → ✨ Special effect to give it a glow — Gold, Leaderboard shimmer, Rainbow, Pulse, Neon, Fire, Aurora or Highlight. Pick from a live preview; it’s assignable per tab just like New/Beta badges", where: "anywhere", go: "live", aud: "admin" }
    ] },
    { title: "Game Ideas: tighter cards 💡", date: "Jun 30", items: [
      { t: "Trimmed the Game Idea cards — no more big Edit/Delete buttons eating space. There’s now a small ✕ in the top corner to dismiss (delete) an idea, and the whole card is more compact so more fit on screen", where: "Game Ideas", go: "gameideas", aud: "admin" }
    ] },
    { title: "Full control of your own admin tabs ⚙️", date: "Jun 30", items: [
      { t: "Settings, Command Center and Dashboard now show up in your own Tab access list — you can hide them and drag to reorder, just like every other role (admin reordering in that dialog works now too)", where: "Settings", go: "settings", aud: "admin" },
      { t: "Safety net: if you hide Settings from the sidebar, a ⚙️ appears in the top bar so you can always get back in — you can’t lock yourself out", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "“What a role sees” dialog now fits + saves clearly", date: "Jun 30", items: [
      { t: "The Settings → Tab access editor no longer runs off the bottom of the screen — the Shown/Hidden lists scroll inside the box and there’s a always-visible ✓ Save & close button. (It also auto-saves as you toggle.)", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Urgent tasks: aim them at specific roles 🎯", date: "Jun 30", items: [
      { t: "When posting an Urgent Task you can now pick who sees it — 🎬 Game Producers, 🎨 Asset Managers, 🛠 Developers (or all). Only those roles (plus you and admins) see it, so a producer won’t see an asset-manager task. The poster/admin sees an “👁 Only …” tag on targeted tasks", where: "Urgent Task", go: "urgent", aud: "any" }
    ] },
    { title: "Fixed: hidden tabs staying hidden 🙈", date: "Jun 30", items: [
      { t: "When you hide tabs for a role in Settings → Tab access, it now sticks — a stale/old tab on another device can no longer un-hide them on refresh (newest change always wins). Also moved ⏱ Time on the app to sit right under Team availability, with the payout table below", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Fixed: talent rating not sticking 🛟", date: "Jun 30", items: [
      { t: "Rating someone 😐 Average / 🔥 Good now actually moves them to ⭐ Saved and keeps them out of the review list — another open tab can no longer revert it back to “unrated” (newest change always wins now)", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Submit Time: pick a date range + see app usage", date: "Jun 30", items: [
      { t: "$ubmit Time now has From / To date pickers — show work for any stretch of days, not just this week or all-time", where: "$ubmit Time", go: "worklog", aud: "admin" },
      { t: "New ⏱ Time on the app card at the top of $ubmit Time ranks everyone by total active time — easy to see who really uses it vs. who hops on and off (also shows in Command Center’s Online list and Settings → Team)", where: "$ubmit Time", go: "worklog", aud: "admin" },
      { t: "Removed the “Log in as Test account” button from the login screen — use the role-switcher at the top of your own account instead", where: "Login", go: "live", aud: "admin" }
    ] },
    { title: "Game Ideas: pile on bullet points 💡", date: "Jun 30", items: [
      { t: "Each game idea is now a growing chain — type in its “➕ Add a point” box (Enter to add) to stack more thoughts onto that topic over time. Remove any point with the ✕, and the card shows the running count", where: "Game Ideas", go: "gameideas", aud: "admin" }
    ] },
    { title: "Total time on the app ⏱", date: "Jun 30", items: [
      { t: "Idle now kicks in after 7 minutes of no activity (was 10). And we now bank each person’s TOTAL active time on the app — shown in Command Center’s Online list and next to everyone in Settings → Team. Low number = they hop on, poke around, and leave; high number = they actually use it", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { title: "Talent: rate Bad / Average / Good ⭐", date: "Jun 30", items: [
      { t: "Reviewing talent is now one tap — pick 👎 Bad, 😐 Average or 🔥 Good and it instantly saves to ⭐ Saved and clears out of the review list so you keep moving. Saved is sorted best-first and shows each person’s tier; you can re-rate or unsave any time", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Super admin + 💡 Game Ideas board", date: "Jun 30", items: [
      { t: "New super-admin tier (above admin) with its own tabs that regular admins don’t get. First one: 💡 Game Ideas — a private board to post game concepts with details + images so you remember them", where: "Game Ideas", go: "gameideas", aud: "admin" }
    ] },
    { title: "Videos play right in the app ▶", date: "Jun 30", items: [
      { t: "Click a ▶ video example and it now plays inside the app in a popup (with a ⛶ Fullscreen button) instead of bouncing you to a new tab. Works with Google Drive, YouTube, Loom, Vimeo, Streamable and direct .mp4/.mov files. “Open in new tab” is still there as a backup", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Fixed: Asset Manager talent/ads not saving 🛟", date: "Jun 30", items: [
      { t: "Big fix — when a teammate did anything, the app refreshed in the background and wiped whatever you were typing in the Talent/Post-an-Ad boxes, so clicking Add did nothing (“only some save”). Now your half-typed entry is kept as a draft and a background refresh can’t blow it away while you’re typing. You also get a ✅ confirmation when it’s saved", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "New “🔍 Check what’s saved” button in the Talent tab reads straight from the database and lists exactly who’s saved — so you can prove your entries stuck", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Cleaner top bar", date: "Jun 30", items: [
      { t: "Removed the “ℹ️ Add info” button that showed at the top of every view. Training videos are still added from Settings → Training videos, and the ℹ️ Info button still appears wherever a video is set", where: "Anywhere", go: "live", aud: "admin" }
    ] },
    { title: "Ban & wipe a bad actor 🚫", date: "Jun 29", items: [
      { t: "Settings → right-click anyone → 🚫 Ban & erase their content. It removes everything they posted — notes, chats/replies, ads, talent, prompts, urgent posts, whiteboard items, dev-board marks, their pay rate + availability — and locks them out. If they’re online, they’re kicked on the spot. Right-click again → ♻️ Unban to let them back (their old content stays erased)", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Admins set their availability too 🗓", date: "Jun 29", items: [
      { t: "Admins now have the “When are you usually on?” questionnaire on their $ubmit Time page and show up in the team availability ranking — so you can include yourself in coverage", where: "$ubmit Time", go: "worklog", aud: "admin" }
    ] },
    { title: "Share links — drop an assignment in Discord 🔗", date: "Jun 29", items: [
      { t: "New 🔗 Link button up top copies a direct link to whatever page you’re on (Image Generation, Urgent Task, a specific note tab…). Paste it in Discord and your team clicks straight into the assignment", where: "Anywhere", go: "live", aud: "any" },
      { t: "Right-click any note → 🔗 Copy link to this note, or right-click a tab → 🔗 Copy link to this tab. Opening a link drops you right on it (and the note pops open). Links respect access — nobody lands on a tab they can’t use", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Admin can hide their own tabs 🙈", date: "Jun 29", items: [
      { t: "Settings → Tab access now includes <b>Admin (you)</b> — hide any tab you don’t need off your own sidebar, just like you can for the other roles. Command Center, Dashboard and Settings always stay so you can never lock yourself out.", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Deleted ads/talent: gone for good 🪦", date: "Jun 29", items: [
      { t: "Deletions now live in their OWN database table (am_deletions), completely separate from the shared settings — so a stale or old cached device can no longer resurrect a deleted ad/talent. One-time setup: run supabase-schema-am-deletions.sql in Supabase, then it’s permanent across every device and restart.", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Availability moved + ranked 🏅", date: "Jun 29", items: [
      { t: "Team availability now lives at the top of 🕒 $ubmit Time (right above the individual payouts) instead of buried in Settings", where: "$ubmit Time", go: "worklog", aud: "admin" },
      { t: "The people table is now ranked — whoever says they’re available the most hours per week sits at the top (🥇🥈🥉), with a new “Total / wk” column showing each person’s total hours", where: "$ubmit Time", go: "worklog", aud: "admin" },
      { t: "Availability now saves more reliably: a stale or backgrounded tab can no longer wipe someone’s saved hours — everyone’s times are merged and kept over time", where: "$ubmit Time", go: "worklog", aud: "any" }
    ] },
    { title: "Coverage timelines for admins ⏱️", date: "Jun 29", items: [
      { t: "Settings → Team availability: flip the whole view between 🇺🇸 USA and 🇵🇭 Philippines time — everyone’s hours convert automatically so you can compare apples to apples", where: "Settings", go: "settings", aud: "admin" },
      { t: "Each day now has a green/red 24-hour timeline — green where someone’s on, with a 👥 headcount for the busiest hour. Hover any hour to see exactly who’s on (red stripes = a coverage gap)", where: "Settings", go: "settings", aud: "admin" },
      { t: "A live “right now” clock + an orange now-line on today’s row show the current time on the graph at a glance", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Timezones on availability 🇺🇸🇵🇭", date: "Jun 29", items: [
      { t: "On $ubmit Time you can now pick your timezone — 🇺🇸 USA (PT) or 🇵🇭 Philippines — with a live “right now it’s…” clock so US/PH times don’t get mixed up. Your hours are in your own time", where: "$ubmit Time", go: "worklog", aud: "producer" },
      { t: "Admins see each person’s timezone flag next to their hours in Settings → Team availability", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Install it like an app 📱", date: "Jun 29", items: [
      { t: "On iPhone: open in Safari → tap Share → “Add to Home Screen”. It opens full-screen with no Safari bars and its own icon — no App Store needed", where: "Anywhere", go: "live", aud: "any" }
    ] },
    { title: "Glowing Leaderboard up top 🏆", date: "Jun 29", items: [
      { t: "Moved 🏆 Leaderboard out of the bottom-left and into the top bar as a glowing, animated button — click it from anywhere", where: "Leaderboard", go: "leaderboard", aud: "any" }
    ] },
    { title: "Requested-video notification clears on approve 🎥", date: "Jun 29", items: [
      { t: "A “video you asked for” notification now disappears the moment you approve (or otherwise decide) the note — even older ones that were lingering", where: "Notifications", go: "rejections", aud: "admin" }
    ] },
    { title: "Deletes stay deleted — for real this time 🗑", date: "Jun 29", items: [
      { t: "Deleted Asset Manager ads/talent are now remembered as deleted (a permanent tombstone), so even a stale tab or another device can never resurrect them. They stay gone.", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "“Not sure yet” + a tidier note right-click", date: "Jun 28", items: [
      { t: "Right-click a note → 🤔 Not sure yet to park one you’re undecided on (its badge changes from Pending Review to “Not sure yet”). Right-click again to send it back to Pending", where: "Notes", go: "notes", aud: "admin" },
      { t: "Slimmed the note right-click menu — Chain (it’s on the Dev Board), Reply (use the 💬 button), Mark as Small Bug, and Favorite (it’s in Settings) were removed", where: "Notes", go: "notes", aud: "admin" }
    ] },
    { title: "Prettier $ubmit Time 🗓", date: "Jun 28", items: [
      { t: "The availability questionnaire got a sticky-note makeover (doodle font, cleaner layout) and the “Won’t be on” toggle no longer overlaps the times", where: "$ubmit Time", go: "worklog", aud: "producer" }
    ] },
    { title: "Tidier Team & Roles + smarter admin pings", date: "Jun 28", items: [
      { t: "Team & Roles is now grouped by role (Admins / Game Producers / Developers / Asset Managers) with compact rows — new people sit in a “waiting to be let in” group up top", where: "Settings", go: "settings", aud: "admin" },
      { t: "Give or take roles by right-clicking a person (or the ⋯ button) instead of the big chip grid that ate space", where: "Settings", go: "settings", aud: "admin" },
      { t: "Ask for changes on a note → when someone fixes it, it now pings your Notifications (“Fixed & resubmitted — re-review”)", where: "Notifications", go: "rejections", aud: "admin" },
      { t: "A “video you asked for” notification clears itself once you approve the note (you’ve seen it)", where: "Notifications", go: "rejections", aud: "admin" }
    ] },
    { title: "Weekly availability 🗓", date: "Jun 28", items: [
      { t: "On $ubmit Time there’s now a “When are you usually on?” panel — set your log-on / log-off time for each day (or mark “Won’t be on”). Saves instantly", where: "$ubmit Time", go: "worklog", aud: "producer" },
      { t: "Admins see everyone’s hours in Settings → Team availability, with a per-day coverage strip that flags days nobody’s on (gaps in red)", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Trimmed the producer sidebar", date: "Jun 28", items: [
      { t: "Removed 📜 History from the Game Producer sidebar", where: "Anywhere", go: "live", aud: "producer" }
    ] },
    { title: "Live Feed shows more member activity 🛰️", date: "Jun 28", items: [
      { t: "Sending a video example now shows up in the Live Feed (it wasn’t logged before)", where: "Command Center", go: "command", aud: "admin" },
      { t: "Approvals no longer log a duplicate “sent to Developer Board” line, so admin clicks stop drowning out what members are doing", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { title: "Remove an attached video ✕", date: "Jun 28", items: [
      { t: "Admins now get a ✕ next to any attached ▶ video to remove it — works on the Notes view AND the Developer Board (before you couldn’t take one off the board)", where: "Developer Board", go: "devboard", aud: "admin" }
    ] },
    { title: "Ads: HiddenDevs + RoDevs tracking 📌", date: "Jun 28", items: [
      { t: "Each ad now tracks BOTH HiddenDevs and RoDevs separately — tick 📸 Submitted on each, then ✅ Approved / 🚫 Denied per platform", where: "Asset Manager", go: "assets", aud: "any" },
      { t: "Anyone can mark an ad Approved or Denied now (not just admins) — so whoever submitted it can report back what the platform said", where: "Asset Manager", go: "assets", aud: "any" }
    ] },
    { title: "Developer Board game picker 🎮", date: "Jun 28", items: [
      { t: "Admins: dropped “All games” — the board now always shows one game. The picker opens a list you can drag up/down to reorder", where: "Developer Board", go: "devboard", aud: "admin" },
      { t: "Whatever game you put at the TOP becomes the one that opens by default", where: "Developer Board", go: "devboard", aud: "admin" }
    ] },
    { title: "Cleaner scrollbars 🧹", date: "Jun 28", items: [
      { t: "Replaced the chunky default scrollbars across the whole site with slim, rounded ones that match the dark theme", where: "Anywhere", go: "live", aud: "any" }
    ] },
    { title: "Steadier sidebar 🩹", date: "Jun 28", items: [
      { t: "Fixed the bottom-left tabs twitching up/down on hover and a stray horizontal scrollbar — the hover effect there no longer pokes outside the scroll area", where: "Anywhere", go: "live", aud: "any" }
    ] },
    { title: "Notifications that actually matter 🎯", date: "Jun 27", items: [
      { t: "Admins: a note that has a video example and is still waiting on your call (no approve / reject / needs-changes yet) now shows up in your Notifications so it doesn’t slip by", where: "Notifications", go: "rejections", aud: "admin" },
      { t: "When a video YOU requested gets uploaded, it now shows up in your Notifications (“Video you asked for is ready”) — the requester gets told, not just the author", where: "Notifications", go: "rejections", aud: "any" },
      { t: "Reply notifications got smarter: you’re pinged for a question OR for an answer to a question YOU asked — so when you comment with a “?” and they reply back, you’ll know. Idle chatter stays quiet", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Easier drag-and-drop on the board 🗂", date: "Jun 27", items: [
      { t: "Developer Board columns now all stretch to the same height AND the empty drop zone fills the whole column — so you can drop a task low into a short column instead of scrolling up to make it snap", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "Updates now load reliably (no more stale page after a change) — you shouldn’t need to hard-refresh anymore", where: "Anywhere", go: "live", aud: "any" }
    ] },
    { title: "Hover mini-leaderboards 🏆", date: "Jun 27", items: [
      { t: "Hover the 🚨 Urgent posted, 🗂 Tabs made, or Rejected stat at the top of Notifications and a little leaderboard pops up with everyone’s ranking — move away and it vanishes", where: "Notifications", go: "rejections", aud: "any" },
      { t: "Each popup tells you where YOU land, e.g. “You’re 5th in urgent posted” (and yes, “You’re 1st in most rejected notes 😅”)", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Dismiss notifications you don’t need ✕", date: "Jun 27", items: [
      { t: "Each reply notification has a top-right ✕ Dismiss — if a question doesn’t matter to you, dismiss it and it disappears (until a brand-new reply comes in)", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Live Feed shows a full 24h ⏱️", date: "Jun 27", items: [
      { t: "The Command Center Live Feed no longer cuts off at 40 — it now shows everything from the last 24 hours, then older events auto-clear to save storage", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { title: "Rename your left-side tabs ✏️", date: "Jun 27", items: [
      { t: "Admins can right-click any tab in the left sidebar → ✏️ Rename — e.g. change “Urgent Task” to “Urgent Team Task”. Keep or swap the emoji too", where: "Anywhere", go: "live", aud: "admin" },
      { t: "The new name shows everywhere — the sidebar, the page header, and pinned quick-tabs. Right-click → ↩ Reset to default name to undo", where: "Anywhere", go: "live", aud: "admin" }
    ] },
    { title: "Team-leader stats 🚨🗂", date: "Jun 27", items: [
      { t: "Notifications now lead with 🚨 Urgent posts and 🗂 Tabs made — the people who do lots of both are the ones carrying the team", where: "Notifications", go: "rejections", aud: "any" },
      { t: "Admins right-click an urgent task → ✅ Finished (we used it, counts for the poster) or 🗑 Delete (junk, no credit). Deleting a bad post removes it from their counter", where: "Urgent Task", go: "urgent", aud: "admin" },
      { t: "A tab you make only counts once it sticks around — if it gets deleted it drops off your count", where: "Notifications", go: "rejections", aud: "any" },
      { t: "Cleaned up the top of Notifications — removed Approved (it’s on the Leaderboard) and Images generated", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Smarter reply notifications ❓", date: "Jun 27", items: [
      { t: "Replies only ping someone’s Notifications if they ask a QUESTION (a “?” in the reply) — plain notes for the coder won’t clutter it anymore", where: "Notifications", go: "rejections", aud: "any" },
      { t: "New questions show newest-first, and the notification columns are bigger so video requests & “waiting for a video” don’t get buried", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "See any teammate’s view 👁", date: "Jun 27", items: [
      { t: "Settings → Team & Roles: right-click a person → 👁 View account — step into their exact POV (their notifications, history, time tracking, recap pop-up, everything they’d see)", where: "Settings", go: "settings", aud: "admin" },
      { t: "It’s read-only — you can look around but nothing you click saves, and an amber frame + bottom bar (with Exit) make it obvious you’re in their view", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Patch Notes — everything in one place 📋", date: "Jun 27", items: [
      { t: "Renamed “Recent” → Patch Notes, and it now shows EVERY update stacked in one scroll — nothing hidden behind version tabs anymore", where: "Patch Notes", go: "recent", aud: "any" }
    ] },
    { title: "One grand leaderboard 🏆", date: "Jun 27", items: [
      { t: "Removed the 2nd (Edited & Approved) board — the Leaderboard is now a single, big First-Try board, front and center", where: "Leaderboard", go: "leaderboard", aud: "any" },
      { t: "Leaderboard cards pop on hover AND rain confetti from the top — big and rewarding 🎉", where: "Leaderboard", go: "leaderboard", aud: "any" }
    ] },
    { title: "Minor approve + text on images 📝", date: "Jun 27", items: [
      { t: "Right-click a note → ✅ Minor approve — it’s approved but does NOT count as a first-try (for tiny fixes that shouldn’t pad someone’s stat)", where: "Notes", go: "notes", aud: "admin" },
      { t: "Image markup: right-click (or “Aa Add text”) to drop a movable text bubble — type it, drag it where you want, and it bakes onto the image on Save", where: "Notes", go: "notes", aud: "any" },
      { t: "Admins can right-click any note → 🗑 Delete note (forever)", where: "Notes", go: "notes", aud: "admin" },
      { t: "Reply notifications now ping EVERYONE in a thread (incl. admins) when someone new replies — not just the note’s author", where: "Notifications", go: "rejections", aud: "any" }
    ] },
    { title: "Chain related notes 🔗", date: "Jun 27", items: [
      { t: "Right-click a note → 🔗 Chain with another note, then right-click a second note and it links instantly", where: "Notes", go: "notes", aud: "any" },
      { t: "Chained notes stack together as one connected block with a 🔗 link between them — in Notes AND on the Developer Board (no more oval badge)", where: "Notes", go: "notes", aud: "any" },
      { t: "Remove a note from its chain anytime via right-click", where: "Notes", go: "notes", aud: "any" },
      { t: "Chaining works on the Developer Board too — admins AND developers can chain tasks there", where: "Developer Board", go: "devboard", aud: "dev" }
    ] },
    { title: "Notifications tab + video examples 🎥", date: "Jun 27", items: [
      { t: "Renamed the “Rejected” tab to 🔔 Notifications — it’s really your feed of replies, tags, needs-changes and live notes", where: "Notifications", go: "rejections", aud: "any" },
      { t: "New 🎥 “Send video example” on any note — upload to Google Drive, paste the link, and it shows as a clean ▶ button anyone can click to watch", where: "Notes", go: "notes", aud: "any" },
      { t: "Video examples ride along to the developer’s task too", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "New 🎬 “Request video” button — ask the author to add a clip; they get pinged in Notifications until they do, and the note shows 🎬 Waiting for video instead of Pending", where: "Notes", go: "notes", aud: "any" },
      { t: "Removed the “Tag” button (wasn’t pulling its weight) to keep the note buttons tidy", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Faster login + smarter recap ⚡", date: "Jun 27", items: [
      { t: "Login is quicker — your profile and the workspace data load at the same time, not one after the other", where: "anywhere", go: "notes", aud: "any" },
      { t: "Login no longer re-processes (or re-uploads) every note’s images each time it loads — big speed-up, especially with lots of notes", where: "anywhere", go: "notes", aud: "any" },
      { t: "The 👋 recap auto-pops when you log in, but at most once an hour (no spam if you pop in twice)", where: "demo", go: "recap", aud: "producer" },
      { t: "Recap has a new 💬 Replies-on-posts tile → jumps to your Rejected feed where the replies live", where: "demo", go: "recap", aud: "producer" },
      { t: "Test account starts as Game Producer automatically — no clicking the role each login", where: "anywhere", go: "notes", aud: "any" }
    ] },
    { title: "Smoother approvals + truer stats ✅", date: "Jun 27", items: [
      { t: "Approving a note moves it to the bottom right away — no more 5-second blink/teleport that lost your place", where: "Notes", go: "notes", aud: "admin" },
      { t: "Rejected notes now sink to the bottom too — pending / needs-changes stay up top where you act on them", where: "Notes", go: "notes", aud: "admin" },
      { t: "The just-approved note flashes green so you can see where it landed (undo any time with ↩ Un-approve)", where: "Notes", go: "notes", aud: "admin" },
      { t: "Dashboard First-Try % now counts over all decided attempts (approved + rejected) — past rejections finally show", where: "Dashboard", go: "dashboard", aud: "admin" },
      { t: "Reply boxes no longer steal focus — your comment lands on the note you actually clicked", where: "Notes", go: "notes", aud: "any" },
      { t: "Reply threads now work on the Developer Board too — right-click a task → 💬 Reply; replies carry over from the note, and you can delete any reply (yours or others’)", where: "Developer Board", go: "devboard", aud: "any" }
    ] },
    { title: "Replies, presence & stay-signed-in 💬", date: "Jun 27", items: [
      { t: "Right-click a note → 💬 Reply — comment on a note without rejecting the whole thing (you can paste a picture into a reply too)", where: "Notes", go: "notes", aud: "any" },
      { t: "The author gets replies in their Rejected feed (their notification zone)", where: "Rejected", go: "rejections", aud: "producer" },
      { t: "Your reply rides along to the developer as a 📎 note attached to their task", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "🟢 “Online now” panel on the Command Center — green = active, dimmed after 10 min idle", where: "Command Center", go: "command", aud: "admin" },
      { t: "Stays signed in on refresh — no more clicking Log in again", where: "anywhere", go: "notes", aud: "any" },
      { t: "Hover a tab’s name up top to see who created it", where: "Notes", go: "notes", aud: "any" },
      { t: "A Needs-Changes note now goes back to Pending when ANYONE fixes it, and shows ×2 / ×3 for each re-review round", where: "Notes", go: "notes", aud: "admin" }
    ] },
    { title: "Passwords, work log & cleanup 🔑", date: "Jun 27", items: [
      { t: "Change your own password — click your name (top-right) → 🔑 Change my password", where: "anywhere", go: "notes", aud: "any" },
      { t: "Admins can reset a teammate’s forgotten password — right-click them in Settings or Dashboard", where: "Settings", go: "settings", aud: "admin" },
      { t: "Work log: just pick how long — it logs to today automatically, with quick 15m/30m/1h buttons", where: "$ubmit Time", go: "worklog", aud: "producer" },
      { t: "Asset Manager: talent replies on an ad now auto-show in the Talent tab", where: "Asset Manager", go: "assets", aud: "am" },
      { t: "Sidebar: the bottom buttons scroll on their own so Note Tabs get more room", where: "anywhere", go: "notes", aud: "any" },
      { t: "Removed the confusing “Notes needed” option on urgent tasks", where: "Urgent Task", go: "urgent", aud: "producer" }
    ] },
    { title: "Admin approves new logins 🔒", date: "Jun 26", items: [
      { t: "New accounts must be approved by an admin before they see anything — you log in, then wait to be let in (no tabs, no notes until then)", where: "Settings", go: "settings", aud: "admin" },
      { t: "Let people in (or deny them) right from the top of Team & Roles", where: "Settings", go: "settings", aud: "admin" },
      { t: "“New accounts to let in” alert shows on your Command Center", where: "Command Center", go: "command", aud: "admin" },
      { t: "This is now enforced by the database, so it holds even against the link being shared", where: "Settings", go: "settings", aud: "admin" },
      { t: "Settings team list is now alphabetical", where: "Settings", go: "settings", aud: "admin" },
      { t: "Fixed the stray horizontal scrollbar on the Note Tabs list", where: "Notes", go: "notes", aud: "any" }
    ] },
    { title: "Search everything + dev unblock", date: "Jun 26", items: [
      { t: "🔍 Search from the top bar (or Ctrl+K) — notes, tabs, games, ads, talent, prompts", where: "Search", go: "search", aud: "any" },
      { t: "Recap is now a click-to-open button up top (no more auto-popup)", where: "demo", go: "recap", aud: "producer" },
      { t: "Devs: right-click a task → “Need more asset” pings the admin and pauses that task’s timer", where: "Developer Board", go: "devboard", aud: "dev" },
      { t: "Cleaned up for phones — easier to use on mobile Safari", where: "anywhere", go: "notes", aud: "any" }
    ] },
    { title: "Pinned tabs, Backspace-to-go-back, dual leaderboard", date: "Jun 26", items: [
      { t: "Pin tabs up top (＋ next to the title) to switch fast — up to 5, each with an ✕", where: "top bar", go: "history", aud: "any" },
      { t: "Backspace = go back to where you just were (twice = back twice)", where: "anywhere", go: "history", aud: "any" },
      { t: "Leaderboard shows both boards side-by-side with titles", where: "Leaderboard", go: "leaderboard", aud: "any" },
      { t: "Settings: team list is 2-per-row & compact; Erase-all removed", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "UX fixes: recap deltas, cleaner pickers, Recent back-button", date: "Jun 26", items: [
      { t: "Recent: click a feature, then right-click anywhere (or the floating button) to come back", where: "Recent", go: "recent", aud: "any" },
      { t: "Welcome-back: first-try is now “new since you were gone”, rank shows ▲/▼", where: "demo", go: "recap", aud: "producer" },
      { t: "Team Testing time pickers cleaned up", where: "Team Testing", go: "testing", aud: "producer" },
      { t: "Asset Manager notifications top only shows their relevant stats", where: "Rejected", go: "rejections", aud: "am" },
      { t: "Admin can show/hide the new dev tabs (My Stats, Asset Requests)", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { title: "Polish: ticking dev clock, whiteboard for devs", date: "Jun 26", items: [
      { t: "Recap tiles all clickable (First-try → your approved notes)", where: "demo", go: "recap", aud: "producer" },
      { t: "Dev clock now ticks in seconds; “No asset” truly pauses it", where: "My Stats", go: "devstats", aud: "dev" },
      { t: "“Bounced back” stat — hover for what it means, click to see them", where: "My Stats", go: "devstats", aud: "dev" },
      { t: "Developers can use the Whiteboard for their assigned game", where: "Whiteboard", go: "whiteboard", aud: "dev" }
    ] },
    { label: "1 back", title: "Developer rewards + Review Queue", date: "Jun 26", items: [
      { t: "“Your note is LIVE” notification when a dev finishes your note", where: "demo", go: "live", aud: "producer" },
      { t: "Still broken? Re-report sends it back as a new note (chain)", where: "demo", go: "live", aud: "producer" },
      { t: "Developer My Stats — finished count, time-open, re-noted, “no asset” bypass", where: "My Stats", go: "devstats", aud: "dev" },
      { t: "Devs can Message the admin (gripes/blockers)", where: "My Stats", go: "devstats", aud: "dev" },
      { t: "Dev → “Ask author to re-test” a finished note", where: "demo", go: "retest", aud: "producer" },
      { t: "Admin Review Queue — flip through pending by game (A/N/R keys)", where: "Command Center", go: "reviewqueue", aud: "admin" },
      { t: "This Recent / changelog screen", where: "Recent", go: "recent", aud: "any" }
    ] },
    { label: "2 back", title: "Scoring system", date: "Jun 26", items: [
      { t: "🔥 First-try gold badge + “approved after edits” on notes", where: "Notes", go: "notes", aud: "producer" },
      { t: "History tab with first-try / needs-changes / streak stats", where: "History", go: "history", aud: "producer" },
      { t: "Game-producer login recap popup (rank change, streak, to-dos)", where: "demo", go: "recap", aud: "producer" },
      { t: "Second leaderboard — Edited & Approved (toggle at top)", where: "Leaderboard", go: "leaderboard", aud: "any" },
      { t: "First-try streak + “Notes needed” flag on urgent tasks", where: "Urgent Task", go: "urgent", aud: "producer" },
      { t: "Tab recap — pull a “what to test” list from a previous tab", where: "Notes", go: "notes", aud: "producer" }
    ] },
    { label: "3 back", title: "Asset Manager rework + notifications", date: "Jun 26", items: [
      { t: "Ad flow fixed: references up top, text replies, approval box on Approve", where: "Asset Manager", go: "assets", aud: "am" },
      { t: "Talent rejections now show in the asset manager’s notifications", where: "Rejected", go: "rejections", aud: "am" },
      { t: "iMessage-style red notification badges on the left nav", where: "Rejected", go: "rejections", aud: "producer" },
      { t: "Admin “send a test rejection to everyone” button", where: "Settings", go: "settings", aud: "admin" }
    ] },
    { label: "4 back", title: "Team Testing + Urgent polish", date: "Jun 25", items: [
      { t: "Team Testing — post “who wants to test now” + time window", where: "Team Testing", go: "testing", aud: "producer" },
      { t: "Tab badges (New / Beta) + live count notifications", where: "Settings", go: "settings", aud: "admin" },
      { t: "Urgent: completer name-tags, Finished button, training-video thumbnail", where: "Urgent Task", go: "urgent", aud: "producer" },
      { t: "Game-by-game stats expanded", where: "Command Center", go: "command", aud: "admin" }
    ] },
    { label: "5 back", title: "Command Center + Activity", date: "Jun 25", items: [
      { t: "Command Center admin home (Action Required, Blockers, Pulse, Games)", where: "Command Center", go: "command", aud: "admin" },
      { t: "Activity Live Feed (PST) + per-item History", where: "Command Center", go: "command", aud: "admin" },
      { t: "Multiple training videos per tab (Part 1/2…)", where: "Settings", go: "settings", aud: "admin" },
      { t: "Developer Asset Requests tab + drag between Main/Bug lanes", where: "Asset Requests", go: "assetreq", aud: "dev" }
    ] }
  ];

  /* ===================== CLOUD DATA LAYER (Supabase) ===================== */
  // In-memory cache the whole UI reads from. Loaded from Supabase after login.
  // Writes diff against a snapshot and sync only what changed back to the cloud.
  let DB = { games: [], tabs: [], notes: [], timeEntries: [], profiles: [], settings: { rates: {} } };
  let me = null;
  function profileFromRow(r) {
    const roles = (r.roles && r.roles.length) ? r.roles : [r.role || "note_taker"];
    return { id: r.id, name: r.name, color: r.color || "#5b8cff", role: r.role || roles[0], roles: roles,
             gameIds: r.game_ids || [], hourlyRate: r.hourly_rate || 0, favorite: !!r.favorite,
             approved: r.approved };  // left raw on purpose: undefined = column not added yet (gate off)
  }

  function tsToMs(s) { return s ? Date.parse(s) : null; }
  function msToIso(ms) { return ms ? new Date(ms).toISOString() : null; }

  function gameFromRow(r) { return { id: r.id, name: r.name }; }
  function gameToRow(g) { return { id: g.id, name: g.name }; }
  function tabFromRow(r) { return { id: r.id, name: r.name, gameId: r.game_id || null, order: r.position || 0, devVisible: !!r.dev_visible, devUserIds: r.dev_user_ids || [], highlighted: !!r.highlighted }; }
  function tabToRow(t) { return { id: t.id, name: t.name, game_id: t.gameId || null, position: t.order || 0, dev_visible: (t.devUserIds && t.devUserIds.length) ? true : !!t.devVisible, dev_user_ids: t.devUserIds || [], highlighted: !!t.highlighted }; }
  function timeFromRow(r) {
    return { id: r.id, userId: r.user_id || null, userName: r.user_name, userColor: r.user_color,
             projectId: r.project_id || null, gameId: r.game_id || null, activity: r.activity, minutes: r.minutes, date: r.entry_date };
  }
  function timeToRow(e) {
    return { id: e.id, user_id: e.userId || null, user_name: e.userName, user_color: e.userColor,
             project_id: e.projectId || null, game_id: e.gameId || null, activity: e.activity, minutes: e.minutes, entry_date: e.date };
  }
  function noteFromRow(r) {
    return {
      id: r.id, tabId: r.tab_id, authorId: r.author_id || null,
      authorName: r.author_name, authorColor: r.author_color,
      text: r.body || "", images: r.images || [], category: r.category || "video",
      status: r.status || "pending", devStatus: r.dev_status || "pending",
      changeReason: r.change_reason || null, rejectReason: r.reject_reason || null,
      everReturned: !!r.ever_returned, savedBy: r.saved_by || null, savedByColor: r.saved_by_color || null,
      approvedAt: tsToMs(r.approved_at), order: r.position || 0, bug: !!r.bug, kind: r.kind || "note", pinned: !!r.pinned,
      createdAt: tsToMs(r.created_at) || Date.now(), updatedAt: tsToMs(r.updated_at),
      comments: r.comments || [], mentions: r.mentions || []
    };
  }
  function noteRowFor(n, images) {
    return {
      id: n.id, tab_id: n.tabId, author_id: n.authorId || (me && me.id) || null,
      author_name: n.authorName, author_color: n.authorColor,
      body: n.text || "", images: images, category: n.category || "video",
      status: n.status || "pending", dev_status: n.devStatus || "pending",
      change_reason: n.changeReason || null, reject_reason: n.rejectReason || null,
      ever_returned: !!n.everReturned, saved_by: n.savedBy || null, saved_by_color: n.savedByColor || null,
      approved_at: msToIso(n.approvedAt), position: n.order || 0, bug: !!n.bug, kind: n.kind || "note", pinned: !!n.pinned,
      created_at: msToIso(n.createdAt) || new Date().toISOString(), updated_at: msToIso(n.updatedAt),
      comments: n.comments || [], mentions: n.mentions || []
    };
  }
  async function noteToRow(n) { return noteRowFor(n, await uploadNoteImages(n)); } // uploads NEW images on save
  function noteToRowSnap(n) { return noteRowFor(n, n.images || []); }              // snapshot only — never uploads

  function dataURLtoBlob(dataURL) {
    const parts = dataURL.split(","), mime = (parts[0].match(/:(.*?);/) || [])[1] || "image/jpeg";
    const bin = atob(parts[1]), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }
  async function uploadNoteImages(n) {
    const out = [];
    for (let i = 0; i < (n.images || []).length; i++) {
      const src = n.images[i];
      if (typeof src === "string" && src.indexOf("data:") === 0) {
        try {
          const path = n.id + "/" + uid() + ".jpg";
          const up = await sb.storage.from("note-images").upload(path, dataURLtoBlob(src), { contentType: "image/jpeg", upsert: true });
          if (up.error) throw up.error;
          out.push(sb.storage.from("note-images").getPublicUrl(path).data.publicUrl);
        } catch (e) { console.error("image upload failed", e); out.push(src); }
      } else { out.push(src); }
    }
    n.images = out; // cache now points at uploaded URLs (so we don't re-upload)
    return out;
  }

  let _amDeletionRows = null; // last-known rows from the am_deletions table (durable ad/talent tombstones)
  let _amItemRows = null;     // last-known rows from the am_items table (durable ad/talent storage — own table, stale code can't wipe)
  const _notifDismissLive = {}; // my dismissed-notification keys (from the notif_dismissed table) — add-only, never cleared
  // Never let a blip (network error, or a transient EMPTY response) replace good data with nothing.
  // If the query errored, keep what we have. If it came back empty but we already had several rows,
  // that's almost certainly a hiccup — keep what we have. This stops "my notes disappeared" flickers
  // AND makes the data safer (an empty read can't cascade into an empty save).
  function keepIfSuspect(prev, result, mapFn, label) {
    if (!result || result.error) { if (result && result.error) console.warn("[Team Notes] " + label + " load errored — keeping existing data:", result.error.message); return prev || []; }
    const arr = (result.data || []).map(mapFn);
    if (arr.length === 0 && prev && prev.length >= 3) { console.warn("[Team Notes] " + label + " came back empty but we had " + prev.length + " — keeping existing (likely a blip)"); return prev; }
    return arr;
  }
  // ⭐ THE PER-ROW UNSAVED-EDIT GUARD (the "I had to approve it twice" fix, Jul 10) — same idea as the
  // settings-blob guard, but for notes/tabs/games/time rows. The race: you change a note (approve it),
  // the save queues behind another save already in flight, and a realtime refresh lands in that gap —
  // the cloud copy (still "pending") used to REPLACE your local edit, so the approval silently vanished
  // and the note teleported back. Now: any local row that differs from the save-baseline (_snap) is an
  // unsaved edit → KEEP the local copy over the cloud copy and re-save it. For every kept row we pin the
  // baseline to its OLD snapshot value (_snapKeep, applied inside rebuildSnapshot) so the next save still
  // sees the row as changed AND syncTable's field-level 3-way merge still keeps teammates' concurrent edits.
  const _snapKeep = { games: {}, tabs: {}, notes: {}, time_entries: {} };
  let _rowsDirty = false;
  function keepUnsavedRows(table, cloudArr, localArr, toSnapRow) {
    const snap = _snap[table];
    if (!localArr || !localArr.length || cloudArr === localArr) return cloudArr;
    const cloudById = {};
    cloudArr.forEach(function (r) { if (r && r.id) cloudById[r.id] = r; });
    const out = cloudArr.slice();
    let kept = 0;
    localArr.forEach(function (loc) {
      if (!loc || !loc.id) return;
      let locJson; try { locJson = JSON.stringify(toSnapRow(loc)); } catch (e) { return; }
      const base = snap[loc.id];
      if (base === undefined) {
        // brand-new local row the cloud doesn't know yet (its save may still be in flight) → keep it
        if (!cloudById[loc.id]) { out.push(loc); _snapKeep[table][loc.id] = null; kept++; }
        return;
      }
      if (locJson !== base) {
        // unsaved local edit → the local copy wins over the cloud copy. The baseline stays pinned to
        // the OLD snapshot (the true common ancestor): at save time, syncTable's field-level merge then
        // correctly treats "fields I changed" as mine and "fields a teammate changed meanwhile" as theirs.
        const idx = out.findIndex(function (r) { return r && r.id === loc.id; });
        if (idx >= 0) out[idx] = loc; else out.push(loc);
        _snapKeep[table][loc.id] = base;
        kept++;
      }
    });
    if (kept) { console.warn("[Team Notes] Kept " + kept + " unsaved local " + table + " edit(s) through a live refresh — re-saving."); _rowsDirty = true; }
    return out;
  }
  async function loadAll() {
    _loading = true;
    try { return await _loadAllInner(); } finally { _loading = false; }
  }
  async function _loadAllInner() {
    const _t0 = (window.performance && performance.now) ? performance.now() : 0;
    const [g, t, n, e, s, p, d, amI, nd] = await Promise.all([
      sb.from("games").select("*").order("created_at"),
      sb.from("tabs").select("*").order("position"),
      sb.from("notes").select("*").order("created_at"),
      sb.from("time_entries").select("*"),
      sb.from("app_settings").select("*").eq("id", 1).maybeSingle(),
      sb.from("profiles").select("*").order("created_at"),
      sb.from("am_deletions").select("id,kind"),  // permanent ad/talent deletions (own table — old code can't wipe it)
      sb.from("am_items").select("id,kind,data"), // durable ad/talent storage (own table — stale code can't wipe it)
      me ? sb.from("notif_dismissed").select("notif_key").eq("user_id", me.id) : Promise.resolve({ data: [] }) // my dismissed notifications (own table)
    ]);
    // fold my dismissals from their OWN table into the fast lookup (add-only — never clears a local dismiss)
    if (nd && nd.data) nd.data.forEach(function (r) { if (r && r.notif_key) _notifDismissLive[r.notif_key] = true; });
    DB.games = keepUnsavedRows("games", keepIfSuspect(DB.games, g, gameFromRow, "games"), DB.games, gameToRow);
    DB.tabs = keepUnsavedRows("tabs", keepIfSuspect(DB.tabs, t, tabFromRow, "tabs"), DB.tabs, tabToRow);
    DB.notes = keepUnsavedRows("notes", keepIfSuspect(DB.notes, n, noteFromRow, "notes"), DB.notes, noteToRowSnap);
    DB.timeEntries = keepUnsavedRows("time_entries", keepIfSuspect(DB.timeEntries, e, timeFromRow, "time entries"), DB.timeEntries, timeToRow);
    DB.profiles = keepIfSuspect(DB.profiles, p, profileFromRow, "profiles");
    _amDeletionRows = (d && d.data) ? d.data : _amDeletionRows; // null if the table isn't created yet — keep last known
    _amItemRows = (amI && amI.data) ? amI.data : _amItemRows;   // null if the am_items table isn't created yet — keep last known
    const _prevDel = (DB.settings && DB.settings.amDeleted) ? DB.settings.amDeleted : null; // keep local tombstones
    const _prevAvail = (DB.settings && DB.settings.availability) ? DB.settings.availability : null; // keep everyone's saved hours
    const _prevAM = (DB.settings && DB.settings.assetManager) ? DB.settings.assetManager : null; // keep asset manager ads/talent
    const _prevNotif = (DB.settings && DB.settings.notifDismiss) ? DB.settings.notifDismiss : null; // keep notifications you just dismissed
    const _prevSettings = (DB.settings && typeof DB.settings === "object") ? DB.settings : null;  // keep EVERYTHING for whole-section self-heal
    // ⚠️ CRITICAL: the settings blob holds Asset Manager, availability, urgent tasks, prompt feed, etc.
    // NEVER reset it to empty on a network blip — that empty could then get saved and wipe everything
    // overnight. Only replace it when the cloud actually returned a real settings object; otherwise KEEP
    // what we already have (a refresh will reconcile). This is the master guard against "my stuff vanished".
    const _gotSettings = s && !s.error && s.data && s.data.data && typeof s.data.data === "object";
    if (_gotSettings) {
      DB.settings = s.data.data;
      // SELF-HEAL whole sections: if a stale/old device wiped an ENTIRE settings section (e.g. noteVideos,
      // urgentTasks, promptFeed), the cloud blob will be MISSING that key. "Absent" ≠ "empty []", so this
      // won't undo a real "delete all". Restore any section the cloud dropped that we still had, then re-save
      // to heal the cloud — as long as ONE updated device still has it in memory, the data comes back.
      if (_prevSettings) {
        let _healed = [];
        Object.keys(_prevSettings).forEach(function (k) {
          if (k === "rates" || DB.settings[k] !== undefined) return;
          const v = _prevSettings[k];
          const has = v && (Array.isArray(v) ? v.length : (typeof v === "object" ? Object.keys(v).length : true));
          if (has) { DB.settings[k] = v; _healed.push(k); }
        });
        if (_healed.length) { console.warn("[Team Notes] Cloud was missing settings sections we still had — restored + re-saving: " + _healed.join(", ")); _settingsDirty = true; }
      }
    } else if (DB.settings && typeof DB.settings === "object") {
      if (s && s.error) console.warn("[Team Notes] settings load blip — KEEPING existing settings (not wiping):", s.error.message);
      // keep DB.settings as-is
    } else {
      DB.settings = { rates: {} };
    }
    if (!DB.settings.rates) DB.settings.rates = {};
    // PRESERVE ASSET MANAGER through a reload. Any ad/talent we had in memory (just added, or added while
    // this reload was in flight) is UNION-merged back by id (newest _t wins), so a background refresh can
    // never drop people ADE just uploaded. Tombstones + pruneAM (below) keep genuinely-deleted ones gone.
    if (_prevAM && (_prevAM.ads || _prevAM.talent || _prevAM.sheets)) {
      DB.settings.assetManager = DB.settings.assetManager || {};
      let _restoredAM = false;
      ["ads", "talent", "sheets"].forEach(function (k) {
        const cloudArr = DB.settings.assetManager[k] || [], localArr = _prevAM[k] || [];
        const best = {};
        cloudArr.forEach(function (x) { if (x && x.id) best[x.id] = x; });
        localArr.forEach(function (x) {
          if (!x || !x.id) return;
          const cur = best[x.id];
          if (!cur) { best[x.id] = x; _restoredAM = true; }            // local-only (not in cloud yet) → keep it
          // local is newer OR THE SAME AGE → keep the LOCAL copy. Ties matter: a just-pasted picture
          // (or any edit whose save is still in flight) hasn't bumped past the cloud stamp yet, and
          // preferring the cloud copy on a tie was silently dropping it ("my picture vanished").
          else if ((x._t || 0) >= (cur._t || 0)) best[x.id] = x;
        });
        // LOCAL order first (cloud-only items appended) — same as the save-side merge. This was cloud-first,
        // which shoved a just-added person from the TOP of the review grid to the BOTTOM whenever a refresh
        // landed before their save — they looked deleted ("I submitted them and poof, gone") when they were
        // really just buried under everyone else.
        const seen = {}, out = [];
        localArr.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        cloudArr.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        DB.settings.assetManager[k] = out;
        // tripwire: a person we had before this refresh should NEVER be missing afterwards (tombstoned
        // deletes are pruned separately). If this ever fires, we have a REAL data-loss bug — report it.
        localArr.forEach(function (x) { if (x && x.id && !seen[x.id]) console.warn("[Team Notes] ⚠️ AM item LOST in reload merge (" + k + "):", x.id, x.name || x.text || ""); });
      });
      // if we had items the cloud hadn't stored yet, mark settings dirty so the next save definitely writes them
      if (_restoredAM) { console.warn("[Team Notes] Restored asset-manager items the cloud didn't have yet — will re-save."); _settingsDirty = true; }
    }
    // ⭐ DURABLE MIRROR: every ad/talent ALSO lives in its own `am_items` table that old/stale code never
    // touches. Union those rows into the blob (newest _t wins) so even if a stale device blanked the settings
    // blob, the people your team added — and their Bad/Average/Good ratings — are still here and come right
    // back. This is the same "own table" trick that finally stopped deleted ads coming back from the dead.
    if (_amItemRows) {
      DB.settings.assetManager = DB.settings.assetManager || {};
      const _byKind = { ads: [], talent: [], sheets: [] };
      _amItemRows.forEach(function (row) {
        const k = (row && (row.kind === "ads" || row.kind === "talent")) ? row.kind : (row && row.kind === "sheet") ? "sheets" : null;
        if (k && row.data && row.data.id) _byKind[k].push(row.data);
      });
      let _restoredTbl = false;
      ["ads", "talent", "sheets"].forEach(function (k) {
        const blobArr = DB.settings.assetManager[k] || [], tableArr = _byKind[k];
        const best = {};
        blobArr.forEach(function (x) { if (x && x.id) best[x.id] = x; });
        tableArr.forEach(function (x) {
          if (!x || !x.id) return;
          const cur = best[x.id];
          if (!cur) { best[x.id] = x; _restoredTbl = true; }        // in the durable table but missing from the blob → bring it back
          else if ((x._t || 0) > (cur._t || 0)) best[x.id] = x;     // table copy is newer → take it
        });
        const seen = {}, out = [];
        blobArr.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        tableArr.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        DB.settings.assetManager[k] = out;
      });
      pruneAM(); // never let a tombstoned (deleted) item sneak back in through the mirror
      if (_restoredTbl) { console.warn("[Team Notes] Recovered asset-manager items from the durable am_items table (blob had lost them)."); _settingsDirty = true; }
    }
    // ⭐ PERSONAL reminders durable restore: personal items also live as their own rows (kind "personal")
    // in am_items. If the blob lost them (a stale device overwrote it), bring them back — newest _t wins,
    // tombstoned deletes stay dead. This is what makes the Personal tab finally un-killable.
    if (_amItemRows && me) {
      const _pmine = _amItemRows.filter(function (r) { return r && r.kind === "personal" && r.data && r.data.id && r.data.user === me.id; });
      if (_pmine.length) {
        DB.settings.personal = DB.settings.personal || {};
        const _prec = DB.settings.personal[me.id] = DB.settings.personal[me.id] || { items: [] };
        _prec.items = _prec.items || [];
        const _pdead = {}; (((DB.settings._del || {}).personal) || []).forEach(function (id) { _pdead[id] = 1; });
        const _pbest = {}; _prec.items.forEach(function (x) { if (x && x.id) _pbest[x.id] = x; });
        let _prestored = false;
        _pmine.forEach(function (r) {
          const x = r.data;
          if (_pdead[x.id]) return;
          const cur = _pbest[x.id];
          if (!cur) { _prec.items.push(x); _pbest[x.id] = x; _prestored = true; }
          else if ((x._t || 0) > (cur._t || 0)) { cur.text = x.text; cur.doneDate = x.doneDate; cur._t = x._t; }
        });
        _prec.items = _prec.items.filter(function (x) { return x && x.id && !_pdead[x.id]; });
        if (_prestored) { console.warn("[Team Notes] Recovered Personal reminders from their durable rows (blob had lost them)."); _settingsDirty = true; }
      }
    }
    // ⭐ URGENT tasks durable restore: same trick — a task that vanished from the blob (crossing saves,
    // stale device) comes right back from its own row. Tombstoned (deleted) tasks stay dead.
    if (_amItemRows) {
      const _urows = _amItemRows.filter(function (r) { return r && r.kind === "urgent" && r.data && r.data.id; });
      if (_urows.length) {
        DB.settings.urgentTasks = DB.settings.urgentTasks || [];
        const _udead = {}; (((DB.settings._del || {}).urgentTasks) || []).forEach(function (id) { _udead[id] = 1; });
        const _ubest = {}; DB.settings.urgentTasks.forEach(function (t) { if (t && t.id) _ubest[t.id] = t; });
        let _urestored = false;
        _urows.forEach(function (r) {
          const x = r.data;
          if (_udead[x.id]) return;
          const cur = _ubest[x.id];
          if (!cur) { DB.settings.urgentTasks.push(x); _ubest[x.id] = x; _urestored = true; }
          else if ((x._t || 0) > (cur._t || 0)) Object.assign(cur, x);
        });
        DB.settings.urgentTasks = DB.settings.urgentTasks.filter(function (t) { return t && t.id && !_udead[t.id]; });
        if (_urestored) { console.warn("[Team Notes] Recovered urgent task(s) from their durable rows."); _settingsDirty = true; }
      }
    }
    // MERGE availability per-person so a stale tab's save can never wipe someone else's hours.
    // For each person we keep whichever copy is newer (by _t stamp); if the cloud somehow LOST a record
    // we still had, we restore it and push it back. This is why availability "saves over time".
    if (_prevAvail) {
      DB.settings.availability = DB.settings.availability || {};
      let _restoredAvail = false;
      Object.keys(_prevAvail).forEach(function (pid) {
        const local = _prevAvail[pid], cloud = DB.settings.availability[pid];
        const lt = (local && local._t) || 0, ct = (cloud && cloud._t) || 0;
        const localHasData = local && AVAIL_DAYS.some(function (d) { return local[d[0]] !== undefined; });
        if (lt > ct || (!cloud && localHasData)) { DB.settings.availability[pid] = local; _restoredAvail = true; }
      });
      if (_restoredAvail) setTimeout(function () { Store.save(DB); }, 0);
    }
    // KEEP notifications you just dismissed through a reload. A background refresh replaces DB.settings
    // wholesale, which would drop a dismiss you made a split-second earlier (before it saved) — then the
    // deferred save would write the dismiss-less copy back, and it'd "come back after refresh". Union your
    // local dismissals back in (add-only, per person) and re-save. This is the real fix for that bug.
    if (_prevNotif) {
      DB.settings.notifDismiss = DB.settings.notifDismiss || {};
      let _restoredNotif = false;
      Object.keys(_prevNotif).forEach(function (uid) {
        const localMap = _prevNotif[uid] || {};
        const cloudMap = DB.settings.notifDismiss[uid] = DB.settings.notifDismiss[uid] || {};
        Object.keys(localMap).forEach(function (k) { if (localMap[k] && !cloudMap[k]) { cloudMap[k] = true; _restoredNotif = true; } });
      });
      if (_restoredNotif) { _settingsDirty = true; }
    }
    // UNION our known deletions with the cloud's, so a stale device's save can never un-delete an ad/talent
    let _restoredTombstone = false;
    if (_prevDel) {
      DB.settings.amDeleted = DB.settings.amDeleted || { ads: [], talent: [] };
      ["ads", "talent"].forEach(function (k) {
        const cur = DB.settings.amDeleted[k] = DB.settings.amDeleted[k] || [];
        (_prevDel[k] || []).forEach(function (id) { if (cur.indexOf(id) < 0) { cur.push(id); _restoredTombstone = true; } });
      });
    }
    // PERMANENT source of truth: fold the am_deletions TABLE into the tombstone set. This table lives
    // outside the shared settings blob, so an old/stale device can never erase it. Anything in here is
    // dead forever and gets pruned on every load — this is what stops "deleted ads coming back".
    if (_amDeletionRows && _amDeletionRows.length) {
      DB.settings.amDeleted = DB.settings.amDeleted || { ads: [], talent: [] };
      _amDeletionRows.forEach(function (row) {
        const k = row.kind === "talent" ? "talent" : "ads";
        DB.settings.amDeleted[k] = DB.settings.amDeleted[k] || [];
        if (DB.settings.amDeleted[k].indexOf(row.id) < 0) DB.settings.amDeleted[k].push(row.id);
      });
    }
    pruneAM(); // hide anything tombstoned right away
    // if the cloud had LOST a deletion we knew about (a stale device resurrected it), push our tombstones back
    if (_restoredTombstone) setTimeout(function () { Store.save(DB); }, 0);
    // TAB CONFIG (who-sees-what, sidebar order, tab names, effects): keep whichever side has the NEWER
    // touchCfg stamp. The save-side merge already does newest-wins — but the load used to blindly take
    // the cloud copy, so an admin's just-made change (whose save hadn't landed yet) was dropped before
    // the save could defend it. That's the real "hidden tabs un-hide / sidebar order resets" race.
    if (_gotSettings && _prevSettings) {
      const _pcT = _prevSettings._cfgT || {}, _ccT = DB.settings._cfgT || {};
      const _keptCfg = [];
      CFG_KEYS.forEach(function (key) {
        if ((_pcT[key] || 0) > (_ccT[key] || 0)) {
          if (_prevSettings[key] !== undefined) DB.settings[key] = _prevSettings[key];
          DB.settings._cfgT = DB.settings._cfgT || {};
          DB.settings._cfgT[key] = _pcT[key];
          _keptCfg.push(key);
        }
      });
      if (_keptCfg.length) { console.warn("[Team Notes] Kept newer local tab-config through a reload: " + _keptCfg.join(", ")); _settingsDirty = true; }
    }
    // ── GENERAL UNSAVED-EDIT GUARD (protects EVERY feature at once) ──────────────────────────────────
    // THE root cause of "I changed it, refreshed, it reverted / it came back": a background reload replaces
    // the whole settings blob a split-second after an edit but before that edit finished saving — then the
    // deferred save writes the reverted copy back. Instead of hand-wiring each feature, catch them all:
    // any top-level settings key that DIFFERS from the last loaded/saved snapshot is an unsaved local edit,
    // so keep it (don't let the reload drop it) and re-save. Keys with their own smarter concurrent-merge
    // rules above (asset manager, availability, dismissals, tombstones, tab config…) are skipped here.
    if (_gotSettings && _prevSettings && _settingsSnap) {
      let _snapObj = null; try { _snapObj = JSON.parse(_settingsSnap); } catch (e) { _snapObj = null; }
      if (_snapObj && typeof _snapObj === "object") {
        const _mergedKeys = {};
        // (rates used to be skipped here too — it has NO merge rule of its own, so skipping it left pay-rate
        // edits unprotected against the reload race. It's now covered like every other plain section.)
        ["assetManager", "availability", "notifDismiss", "amDeleted", "appTime", "_cfgT"].concat(CFG_KEYS).forEach(function (k) { _mergedKeys[k] = 1; });
        const _keptEdits = [];
        Object.keys(_prevSettings).forEach(function (k) {
          if (_mergedKeys[k]) return; // handled by a dedicated merge above — don't clobber it
          let localJ, snapJ;
          try { localJ = JSON.stringify(_prevSettings[k]); } catch (e) { return; }
          try { snapJ = JSON.stringify(_snapObj[k]); } catch (e) { snapJ = undefined; }
          if (localJ !== snapJ) { DB.settings[k] = _prevSettings[k]; _keptEdits.push(k); } // unsaved local edit → keep it
        });
        if (_keptEdits.length) { console.warn("[Team Notes] Kept unsaved local edits through a reload: " + _keptEdits.join(", ")); _settingsDirty = true; }
      }
    }
    // keep my own role/games fresh in case the admin changed them (but not while test-switching roles)
    if (me) { const mine = DB.profiles.find(function (x) { return x.id === me.id; }); if (mine) { me.role = mine.role; if (!_roleOverride) me.roles = mine.roles; me.gameIds = mine.gameIds; me.color = mine.color; me.approved = mine.approved; } }
    // diagnostic — open the browser console (F12) to see how long the download took + how heavy it is
    if (_t0) { try {
      const kb = function (x) { return Math.round((JSON.stringify(x) || "").length / 1024); };
      console.log("[Team Notes] data loaded in " + Math.round(performance.now() - _t0) + "ms · notes:" + DB.notes.length + " (" + kb(n.data) + "kb) · settings:" + kb(s.data && s.data.data) + "kb");
    } catch (e2) {} }
    // NOTE: snapshot is built separately (after the UI shows) so it never blocks login
  }
  // build the save-diff baseline. Synchronous + never uploads, so it's instant even with many notes.
  function rebuildSnapshot() {
    _snap.games = {}; _snap.tabs = {}; _snap.notes = {}; _snap.time_entries = {};
    DB.games.forEach(function (g) { _snap.games[g.id] = JSON.stringify(gameToRow(g)); });
    DB.tabs.forEach(function (t) { _snap.tabs[t.id] = JSON.stringify(tabToRow(t)); });
    DB.timeEntries.forEach(function (x) { _snap.time_entries[x.id] = JSON.stringify(timeToRow(x)); });
    DB.notes.forEach(function (x) { _snap.notes[x.id] = JSON.stringify(noteToRowSnap(x)); });
    // rows we kept through a live refresh are NOT saved yet — restore their OLD baseline (or clear it
    // for rows the cloud never got) so the next save still sees them as changed. Without this, rebuilding
    // the baseline right after a reload "baked in" the unsaved edit and the deferred save found nothing
    // to write — that's exactly how approvals were getting silently lost.
    Object.keys(_snapKeep).forEach(function (table) {
      Object.keys(_snapKeep[table]).forEach(function (id) {
        const v = _snapKeep[table][id];
        if (v === null) delete _snap[table][id]; else _snap[table][id] = v;
        delete _snapKeep[table][id];
      });
    });
    _settingsSnap = JSON.stringify(DB.settings);
  }

  let _roleOverride = false; // true while an admin/test account is previewing another role (session only)
  // VIEW ACCOUNT (admin POV preview): when set, `me` is swapped to a clone of another teammate so the
  // admin sees the app exactly as that person does (their notifications, history, time, recap, etc.).
  // It is strictly read-only — cloudSave() bails while it's on, so nothing the admin clicks can save.
  let _viewAs = null;   // { id, name } of the account being previewed, or null
  let _realMe = null;   // the admin's real `me`, restored on exit
  function isViewingAs() { return !!_viewAs; }
  const _snap = { games: {}, tabs: {}, notes: {}, time_entries: {} };
  let _settingsSnap = "";
  async function syncTable(table, items, toRow) {
    const snap = _snap[table], seen = {}, changed = [];
    for (const it of items) {
      const row = await toRow(it), json = JSON.stringify(row);
      seen[it.id] = true;
      if (snap[it.id] !== json) changed.push({ id: it.id, row: row, json: json });
    }
    const deleted = Object.keys(snap).filter(function (id) { return !seen[id]; });
    if (changed.length) {
      // THREE-WAY MERGE per row — the "we kept erasing each other" fix. When two people touch the SAME
      // note at the same time (admin sets Needs Changes while the author retypes the text), each device
      // used to write its WHOLE copy, so whoever saved second wiped the other's change. Now, before
      // writing, we fetch the live row and only overwrite the fields WE actually changed (vs our last
      // snapshot); every field we DIDN'T touch keeps the teammate's live value. Both edits survive.
      for (const c of changed) {
        if (!snap[c.id]) continue; // brand-new row — nothing to merge
        let base = null; try { base = JSON.parse(snap[c.id]); } catch (e) {}
        if (!base) continue;
        try {
          const live = await sb.from(table).select("*").eq("id", c.id).maybeSingle();
          if (live && !live.error && live.data) {
            Object.keys(c.row).forEach(function (k) {
              if (!(k in live.data)) return;
              const lv = JSON.stringify(c.row[k] === undefined ? null : c.row[k]);
              const bv = JSON.stringify(base[k] === undefined ? null : base[k]);
              const cv = JSON.stringify(live.data[k] === undefined ? null : live.data[k]);
              if (lv === bv && cv !== bv) c.row[k] = live.data[k]; // I didn't change this field, they did → keep theirs
            });
            c.json = JSON.stringify(c.row);
          }
        } catch (e) { /* offline / read failed — fall through to a plain write */ }
      }
      // ⚠️ Only mark a row as saved AFTER the database accepts it. The old code marked rows saved BEFORE
      // writing — so if the write failed, the app believed the note was saved, never retried, and the note
      // silently vanished on the next refresh. Now failed rows stay "unsaved" and retry on every save.
      const r = await sb.from(table).upsert(changed.map(function (c) { return c.row; }));
      if (!r.error) changed.forEach(function (c) { snap[c.id] = c.json; });
      else {
        // one bad/oversized row must not sink the rest — write each row alone so the good ones still land
        let firstErr = null;
        for (const c of changed) {
          const r1 = await sb.from(table).upsert(c.row);
          if (r1.error) { firstErr = firstErr || r1.error; console.warn("[Team Notes] " + table + " row failed to save (will retry next save):", c.id, r1.error.message); }
          else snap[c.id] = c.json;
        }
        if (firstErr) throw firstErr;
      }
    }
    if (deleted.length) {
      // SAFETY VALVE: a whole table shouldn't get wiped at once. If the local list is empty (or nearly so)
      // but we were tracking several rows, that's almost certainly a bad/transient load — NOT a real delete.
      // Skip the mass-delete so a glitch can never nuke all your games/tabs/notes. (Single deletes still work.)
      if (items.length === 0 && deleted.length >= 2) {
        console.warn("[Team Notes] Blocked a suspicious wipe of " + deleted.length + " '" + table + "' rows (local list was empty — likely a bad load). Your data is left intact. Refresh to reload it.");
        return;
      }
      const r = await sb.from(table).delete().in("id", deleted); if (r.error) throw r.error;
      deleted.forEach(function (id) { delete snap[id]; });
    }
  }

  let _saving = false, _savePending = false, _loading = false, _settingsDirty = false;
  async function cloudSave() {
    if (!me) return;
    if (_viewAs) return; // read-only POV preview — never write while an admin is "viewing" someone's account
    // never write while a reload is replacing the in-memory data — that overlap is how rapid uploads got dropped
    if (_saving || _loading) { _savePending = true; return; }
    _saving = true;
    // Save each table INDEPENDENTLY. Before, notes were written first and a single failing note (e.g. an
    // unapproved account, or one bad row) THREW and aborted the whole save — so your settings/dismissals never
    // got written either. Now one table's failure can't block the others; we collect errors and report once.
    const _errs = [];
    async function trySync(table, arr, toRow) { try { await syncTable(table, arr, toRow); } catch (e) { _errs.push({ table: table, err: e }); } }
    await trySync("games", DB.games, gameToRow);
    await trySync("tabs", DB.tabs, tabToRow);
    await trySync("notes", DB.notes, noteToRow);
    await trySync("time_entries", DB.timeEntries, timeToRow);
    // settings (dismissals, urgent tasks, asset manager, etc.) — ALWAYS attempted, even if a table above failed
    try {
      pruneAM(); // never write a tombstoned ad/talent back to the cloud
      const sj = JSON.stringify(DB.settings);
      if (sj !== _settingsSnap || _settingsDirty) {
        _settingsDirty = false;
        // READ-MERGE-WRITE: the settings row is ONE shared blob, so a plain overwrite lets a stale tab
        // wipe another device's deletions (and re-add the dead item). Before writing, pull the live row
        // and union the "must never be lost / resurrected" parts (tombstones, ads/talent, availability).
        try {
          const live = await sb.from("app_settings").select("data").eq("id", 1).maybeSingle();
          if (live && live.data && live.data.data) mergeSharedSettings(live.data.data);
        } catch (e2) { /* offline / read failed — fall through to a plain write */ }
        pruneAM();
        const sj2 = JSON.stringify(DB.settings);
        const r = await sb.from("app_settings").upsert({ id: 1, data: DB.settings });
        // A failed settings save used to be SILENT — a dismiss/edit looked fine then "came back" after refresh
        // because it never saved. Surface it. (snap is NOT updated on failure, so the next save auto-retries.)
        if (r.error) { r.error._settingsKb = Math.round(sj2.length / 1024); throw r.error; }
        _settingsSnap = sj2;
      }
    } catch (err) { _errs.push({ table: "settings", err: err }); }
    _saving = false;
    if (_errs.length) reportSaveErrors(_errs);
    else _transientFails = 0; // clean save → reset the hiccup counter
    if (_savePending) { _savePending = false; cloudSave(); }
  }
  // Report a save failure ONCE (not per keystroke) with a message that names the real cause — most often the
  // account-approval security rule (unapproved accounts literally cannot write).
  let _saveErrAt = 0, _saveErrKey = "", _transientFails = 0, _retryTimer = null, _outageNoteAt = 0;
  function reportSaveErrors(errs) {
    const tables = errs.map(function (e) { return e.table; }).join(", ");
    const first = errs[0].err;
    const msg = (first && first.message) || String(first);
    const kb = first && first._settingsKb;
    // TRANSIENT hiccups — two devices saving the same row at the same instant ("lock timeout"), or a brief
    // network blip. These fix themselves: retry quietly in ~1-2s, NO popup. (The old code matched the word
    // "timeout" and wrongly blamed data size, popping a scary "grew too large" alert for a routine collision.)
    // "Could not query the database for the schema cache. Retrying." = the API layer itself is
    // restarting (e.g. right after a Supabase outage) — NOT a missing column. It heals on its own.
    if (/lock timeout|deadlock|55P03|could not obtain lock|failed to fetch|networkerror|fetch failed|load failed|could not query the database|connection refused|ECONNREFUSED|starting up|503|upstream/i.test(msg)) {
      _transientFails++;
      console.warn("[Team Notes] transient save hiccup (" + tables + "): " + msg + " — retrying (" + _transientFails + ")");
      // NEVER stop retrying: quick retries first, then a calm 30s loop for long provider outages
      clearTimeout(_retryTimer);
      _retryTimer = setTimeout(function () { cloudSave(); }, _transientFails <= 5 ? 1200 + Math.floor(Math.random() * 900) : 30000);
      if (_transientFails <= 5) return; // silent — the quick retry handles it
      // 6+ in a row = a real outage on the provider's side. Say so ONCE per 5 minutes, keep looping.
      if (Date.now() - _outageNoteAt < 300000) return;
      _outageNoteAt = Date.now();
      console.error("[Team Notes] saves failing repeatedly (" + _transientFails + "×): " + msg);
      uiAlert("Saves aren’t reaching the database right now — the database provider looks like it’s having trouble (" + _transientFails + " tries so far).\n\nNothing is lost: your changes stay on this device and the app retries every 30 seconds by itself. Just keep this tab open.\n\nDetails: " + msg);
      return;
    }
    const key = tables + "|" + msg;
    if (key === _saveErrKey && (Date.now() - _saveErrAt) < 20000) return; // don't spam the same error
    _saveErrKey = key; _saveErrAt = Date.now();
    console.error("[Team Notes] Cloud save failed for: " + tables, errs);
    if (/row-level security|violates row|not authorized|permission denied|policy/i.test(msg)) {
      uiAlert("A save was blocked by your database’s account-approval rule (couldn’t write: " + tables + ").\n\nUnapproved accounts can’t save anything. An admin approves people in Settings → Team & Roles.\n\nIf this is your OWN admin account, re-run supabase-schema-approval.sql in Supabase → SQL Editor (it re-approves every admin), then reload.\n\nDetails: " + msg);
    } else if (/could not find .*column|column .* does not exist|PGRST204|42703/i.test(msg)) { // ONLY a genuinely missing column — not every message containing "schema cache"
      uiAlert("Your database is missing a column (couldn’t write: " + tables + "), so the save didn’t stick.\n\nFix (one time): Supabase → SQL Editor → run supabase-schema-ALL.sql, then reload.\n\nDetails: " + msg);
    } else if (/payload|too large|413|exceeds|statement timeout|57014/i.test(msg)) {
      // genuinely too big to write — clean stuck images, then the next save retries small
      _janitorRan = false;
      settingsJanitor();
      uiAlert("A save failed because the shared data grew too large" + (kb ? " (~" + kb + " KB)" : "") + ".\n\nThe app is cleaning it up now — give it ~30 seconds, then try again. If this keeps appearing, tell Claude.\n\nDetails: " + msg);
    } else {
      uiAlert("Couldn’t fully save (" + tables + "), so your last change may not stick.\n\nCheck your internet — if it keeps happening, screenshot this for Claude.\n\nDetails: " + msg);
    }
  }
  // Store.save(DB) is called all over the app — it now syncs to Supabase.
  const Store = { save: function () { cloudSave(); } };

  /* ----------------------------- Realtime ------------------------------ */
  // 🔔 LIVE PINGS: while you're using the app, a little card slides in when YOUR note gets approved /
  // bounced, or someone comments on it. Works by diffing your notes before vs after each live refresh —
  // your OWN actions never ping you (they're applied locally before the diff, so there's no change to see).
  let _pingWrap = null;
  function livePing(html, note, onGo) {
    if (!_pingWrap || !document.body.contains(_pingWrap)) { _pingWrap = el('<div class="ping-wrap"></div>'); document.body.appendChild(_pingWrap); }
    while (_pingWrap.children.length >= 3) _pingWrap.removeChild(_pingWrap.firstChild); // never stack more than 3
    const card = el('<div class="ping-card">' + html + '<span class="ping-open">Click to view ↗</span></div>');
    card.onclick = function () {
      card.remove();
      if (onGo) { onGo(); return; } // custom destination (e.g. the Acquire tab)
      if (note) { ui.view = "notes"; ui.tabId = note.tabId; render(); openDetail(note.id); }
    };
    _pingWrap.appendChild(card);
    setTimeout(function () { if (card.parentNode) { card.classList.add("ping-out"); setTimeout(function () { if (card.parentNode) card.remove(); }, 400); } }, 8000);
  }
  function detectLivePings(prevStatus, prevReps, prevTakers) {
    if (!me || _viewAs) return;
    // 🙋 someone stepped up on an Acquire game — their name pops for everyone watching (producers/admins)
    if (prevTakers && (isNoteTaker() || isAdmin())) {
      (DB.settings.acquire || []).forEach(function (g) {
        const before = prevTakers[g.id];
        if (before === undefined) return; // brand-new post, not a claim
        (g.takers || []).forEach(function (nm) {
          if (nm !== me.name && before.indexOf(nm) < 0) {
            livePing('🙋 <b>' + esc(nm) + " is doing it</b><div class=\"ping-sub\">" + esc((g.note || "an Acquire game").slice(0, 60)) + "</div>", null, function () { ui.view = "acquire"; render(); });
          }
        });
      });
    }
    DB.notes.forEach(function (n) {
      if (n.authorName !== me.name || n.kind === "image_gen") return;
      const ps = prevStatus[n.id];
      if (ps !== undefined && ps !== n.status) {
        if (n.status === "approved") livePing("🎉 <b>Your note just got approved!</b><div class=\"ping-sub\">" + esc(noteSnippet(n)) + "</div>", n);
        else if (n.status === "needs_changes") livePing("🔄 <b>An admin wants changes on your note</b><div class=\"ping-sub\">" + esc(noteSnippet(n)) + "</div>", n);
        else if (n.status === "rejected") livePing("🚫 <b>Your note was rejected</b><div class=\"ping-sub\">" + esc(noteSnippet(n)) + "</div>", n);
      }
      const pr = prevReps[n.id];
      const reps = noteReplies(n.id);
      if (pr !== undefined && reps.length > pr) {
        const last = reps[reps.length - 1];
        if (last && last.by !== me.name) livePing("💬 <b>" + esc(last.by) + " commented on your note</b><div class=\"ping-sub\">" + esc((last.text || "(picture)").slice(0, 60)) + "</div>", n);
      }
    });
  }
  let _rtTimer = null, _rtSubbed = false;
  async function reloadFromCloud() {
    if (_saving || _loading) { _rtTimer = setTimeout(reloadFromCloud, 400); return; }
    // snapshot MY notes' status + comment counts so we can spot what changed while we reload
    const _pingS = {}, _pingR = {}, _pingA = {};
    if (me && !_viewAs) DB.notes.forEach(function (n) { if (n.authorName === me.name) { _pingS[n.id] = n.status; _pingR[n.id] = noteReplies(n.id).length; } });
    if (me && !_viewAs) (DB.settings.acquire || []).forEach(function (g) { _pingA[g.id] = (g.takers || []).slice(); }); // who was on each acquire game before this refresh
    await loadAll();
    // if an admin just banned/removed me, kick me out right now (don't wait for a re-login)
    if (me && !_viewAs && !meApproved()) { showPendingScreen(); return; }
    rebuildSnapshot(); // keep the save-baseline in sync after a live reload (kept rows stay pinned as unsaved)
    // if a save was deferred while this reload was running — or the reload kept unsaved local edits —
    // run a save now so nothing gets stuck unsaved (this is what re-writes a kept approval to the cloud)
    if (_rowsDirty) { _rowsDirty = false; _savePending = true; }
    if (_savePending && me) { _savePending = false; cloudSave(); }
    // Don't yank a half-typed form out from under someone. A background refresh used to rebuild the
    // Asset Manager compose boxes empty mid-typing, wiping what they'd entered (the "talent won't save"
    // bug). If they're actively typing in a compose box, skip this re-render — their next action redraws.
    if (me && !$("#app").classList.contains("hidden") && !isTypingInCompose() && !_dragActive) render();
    // now that the fresh data is in, pop a card for anything that just happened TO ME (approve/comment)
    if (me && !_viewAs) { try { detectLivePings(_pingS, _pingR, _pingA); } catch (e) {} }
  }
  // true while the user is DRAGGING something (a dev-board card, an urgent task…). A background
  // re-render mid-drag destroys the dragged element, which makes the browser silently CANCEL the
  // drag — the drop never fires and the card "snaps back" as if the move didn't register (the
  // dev-board "it teleports backwards" bug). So, like typing, dragging blocks re-renders.
  let _dragActive = false;
  document.addEventListener("dragstart", function () { _dragActive = true; });
  document.addEventListener("dragend", function () { _dragActive = false; });
  document.addEventListener("drop", function () { _dragActive = false; });
  document.addEventListener("pointerup", function () { _dragActive = false; }); // belt: never let it stick on
  // true while the cursor is in a text box inside a compose area (so a live refresh won't blow it away)
  function isTypingInCompose() {
    const a = document.activeElement;
    if (!a || (a.tagName !== "INPUT" && a.tagName !== "TEXTAREA")) return false;
    return !!(a.closest && a.closest(".composer, .am-compose, .am-reply-form, .worklog-form, .note-compose, .gi-card, .gi-compose, .sa-body, .pf-composer, .reply-input, .prompt-input, .personal-compose, .am-search, .am-sheet-wrap, .acq-gnotes, .acq-form"));
  }
  function subscribeRealtime() {
    if (_rtSubbed) return; _rtSubbed = true;
    sb.channel("team-notes")
      .on("postgres_changes", { event: "*", schema: "public" }, function () {
        clearTimeout(_rtTimer); _rtTimer = setTimeout(reloadFromCloud, 400);
      })
      .subscribe();
    // A backgrounded / asleep tab can MISS live updates (the realtime socket drops). If it then saves,
    // it overwrites the cloud with its stale copy — which is how a deleted ad could "come back the next
    // day." So whenever this tab regains focus (or the network comes back), pull the latest first.
    let _hiddenSince = 0;
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) { _hiddenSince = Date.now(); return; }
      if (me && _hiddenSince && Date.now() - _hiddenSince > 8000) reloadFromCloud();
      _hiddenSince = 0;
    });
    window.addEventListener("online", function () { if (me) reloadFromCloud(); });
  }
  // ---- Live presence (who has the browser open) — via Supabase Realtime, nothing stored ----
  let presenceMap = {};          // id -> { name, color, lastActive }
  let _presenceCh = null, _lastBump = 0, _presenceTick = null;
  const IDLE_MS = 7 * 60 * 1000; // no activity for 7 min = idle
  // ---- total ACTIVE time on the app per person (so you can tell who really uses it vs. hops on/off) ----
  // Stored in the settings blob, only ever grows, and merged by MAX so concurrent users never lose time.
  let _lastActivityAt = Date.now(), _appAccum = 0, _appLastTick = Date.now(), _appFlushCounter = 0;
  function appTimeAll() { DB.settings.appTime = DB.settings.appTime || {}; return DB.settings.appTime; }
  function appTimeTotal(id) { const r = appTimeAll()[id]; return (r && r.total) || 0; }
  function fmtAppTime(ms) { const min = Math.round((ms || 0) / 60000); return min < 1 ? "<1m" : fmtMinutes(min); }
  function appTimeTick() {
    const now = Date.now();
    const since = now - _appLastTick; _appLastTick = now;
    if (now - _lastActivityAt < IDLE_MS) _appAccum += Math.min(since, 75000); // only count active time; cap so a slept/suspended tab doesn't over-count
    _appFlushCounter++;
    if (_appFlushCounter >= 3 || _appAccum >= 120000) { _appFlushCounter = 0; flushAppTime(); }
  }
  function flushAppTime() {
    if (!me || _viewAs || _appAccum < 1000) return;
    const all = appTimeAll();
    const rec = all[me.id] = all[me.id] || { name: me.name, total: 0 };
    rec.name = me.name; rec.total = (rec.total || 0) + _appAccum;
    _appAccum = 0;
    Store.save(DB);
  }
  function setupPresence() {
    if (_presenceCh || !me) return;
    _appLastTick = Date.now(); _lastActivityAt = Date.now(); _appAccum = 0; // start the time clock fresh at login
    const ch = sb.channel("online", { config: { presence: { key: me.id } } });
    ch.on("presence", { event: "sync" }, function () {
      const state = ch.presenceState();
      presenceMap = {};
      Object.keys(state).forEach(function (id) {
        const metas = state[id] || []; const m = metas[metas.length - 1] || {};
        presenceMap[id] = { name: m.name, color: m.color, lastActive: m.lastActive || 0 };
      });
      refreshOnlinePanel();
    });
    ch.subscribe(function (status) {
      if (status === "SUBSCRIBED") ch.track({ id: me.id, name: me.name, color: me.color, lastActive: Date.now() });
    });
    _presenceCh = ch;
    function bump() {
      const now = Date.now();
      if (now - _lastBump < 30000) return;  // re-broadcast activity at most every 30s
      _lastBump = now;
      if (_presenceCh) _presenceCh.track({ id: me.id, name: me.name, color: me.color, lastActive: now });
    }
    function onActivity() { _lastActivityAt = Date.now(); bump(); } // mark "active now" (for both idle + total-time)
    ["mousemove", "keydown", "click", "scroll", "touchstart"].forEach(function (ev) { window.addEventListener(ev, onActivity, { passive: true }); });
    // tick: accumulate active time, then flip green→idle on the admin's screen even with no incoming events
    if (!_presenceTick) _presenceTick = setInterval(function () { appTimeTick(); refreshOnlinePanel(); }, 60000);
    // bank the time you've used so far whenever you leave / close the tab
    document.addEventListener("visibilitychange", function () { if (document.hidden) flushAppTime(); });
    window.addEventListener("pagehide", flushAppTime);
    window.addEventListener("beforeunload", flushAppTime);
  }
  function presenceList() {
    const now = Date.now();
    const out = Object.keys(presenceMap).map(function (id) {
      const m = presenceMap[id];
      return { id: id, name: m.name || "Someone", color: m.color || "#5b8cff", idle: (now - (m.lastActive || 0)) > IDLE_MS };
    });
    out.sort(function (a, b) { if (a.idle !== b.idle) return a.idle ? 1 : -1; return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1; });
    return out;
  }
  function fillOnline(body) {
    body.innerHTML = "";
    const list = presenceList();
    if (!list.length) { body.appendChild(el('<div class="cc-empty">Nobody’s online right now.</div>')); return; }
    list.forEach(function (u) {
      const total = appTimeTotal(u.id);
      body.appendChild(el('<div class="cc-online-row"><span class="online-dot ' + (u.idle ? "idle" : "on") + '"></span><span class="user-dot" style="background:' + esc(u.color) + '"></span><b>' + esc(u.name) + '</b>'
        + '<span class="online-total" title="Total active time on the app">⏱ ' + esc(fmtAppTime(total)) + '</span>'
        + '<span class="online-status">' + (u.idle ? "idle" : "online") + "</span></div>"));
    });
  }
  function refreshOnlinePanel() { const b = document.getElementById("cc-online-body"); if (b) fillOnline(b); }

  /* ----------------------------- Auth/session -------------------------- */
  let _started = false;
  async function loadProfile(user) {
    // the real name the person typed at signup (kept in auth metadata). The login EMAIL
    // strips special characters (kailey<3 -> kailey3), so never fall back to the email.
    const metaName = (user.user_metadata && user.user_metadata.name) || null;
    const emailName = (user.email || "user").split("@")[0];
    let res = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    let p = res.data;
    if (!p) {
      // don't clobber a profile the signup trigger already made — only fill in if truly missing
      await sb.from("profiles").upsert({ id: user.id, name: metaName || emailName }, { onConflict: "id", ignoreDuplicates: true });
      res = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle(); p = res.data;
    }
    // self-heal: if the stored name got stripped down to the email slug, restore the real one
    if (p && metaName && p.name === emailName && p.name !== metaName) {
      sb.from("profiles").update({ name: metaName }).eq("id", user.id);
      p.name = metaName;
    }
    const roles = (p && p.roles && p.roles.length) ? p.roles : [(p && p.role) || "note_taker"];
    return { id: user.id, email: user.email,
             name: (p && p.name) || metaName || emailName,
             color: (p && p.color) || "#5b8cff", role: (p && p.role) || roles[0], roles: roles,
             gameIds: (p && p.game_ids) || [], approved: p ? p.approved : undefined };
  }
  async function startSession(user) {
    if (_started) return; _started = true;
    try {
      // load the profile AND all the workspace data at the same time (not one-then-the-other) — faster login.
      // loadAll runs with me still null, so its "refresh me" block is skipped; we reconcile right after.
      const both = await Promise.all([loadProfile(user), loadAll()]);
      me = both[0];
      const mine = DB.profiles.find(function (x) { return x.id === me.id; });
      if (mine) { me.role = mine.role; if (!_roleOverride) me.roles = mine.roles; me.gameIds = mine.gameIds; me.color = mine.color; me.approved = mine.approved; }
      // ----- account gate -----
      // No role yet = brand-new account the admin hasn't let in. Existing teammates all have
      // roles already, so they're never affected.
      if (!meApproved()) { showPendingScreen(); return; }
      ensureUniqueColor();
      subscribeRealtime();
      setupPresence();
      if (!ui.tabId) ui.tabId = firstTabId();
      enterApp();          // show the app first…
      rebuildSnapshot();   // …then build the save-baseline (instant now, never blocks login)
      setTimeout(function () { settingsJanitor(); }, 4000); // then sweep stuck images out of the shared blob
    } catch (e) {
      console.error("Session start failed", e);
      _started = false;
      showLoginError("Couldn't load your workspace: " + (e.message || e));
    }
  }
  function hideSplash() { const s = $("#boot-splash"); if (s) s.classList.add("hidden"); }
  function showLogin() {
    _started = false; me = null;
    if (_viewAs) { _viewAs = null; _realMe = null; document.body.classList.remove("viewing-as"); renderViewAsBar(); }
    if (_presenceCh) { try { sb.removeChannel(_presenceCh); } catch (e) {} _presenceCh = null; }
    if (_presenceTick) { clearInterval(_presenceTick); _presenceTick = null; }
    presenceMap = {};
    hideSplash();
    $("#app").classList.add("hidden");
    const ps = $("#pending-screen"); if (ps) ps.classList.add("hidden");
    $("#login-screen").classList.remove("hidden");
  }
  // Shown to a new account that hasn't been approved by an admin yet.
  function showPendingScreen() {
    hideSplash();
    $("#login-screen").classList.add("hidden");
    $("#app").classList.add("hidden");
    let scr = $("#pending-screen");
    if (!scr) {
      scr = el(
        '<div id="pending-screen" class="login-screen">' +
          '<div class="login-card pending-card">' +
            '<div class="pending-emoji">⏳</div>' +
            '<h1 class="login-title">You’re on the list!</h1>' +
            '<p class="login-sub">Your account was created. An admin just needs to approve you before you can come in — this keeps the team’s notes safe.</p>' +
            '<button id="pending-recheck" class="primary-btn" type="button" style="width:100%">I’ve been approved — let me in</button>' +
            '<button id="pending-logout" class="ghost-btn" type="button" style="width:100%;margin-top:8px">Log out</button>' +
          '</div>' +
        '</div>'
      );
      document.body.appendChild(scr);
    }
    scr.classList.remove("hidden");
    $("#pending-recheck").onclick = function () { location.reload(); };
    $("#pending-logout").onclick = function () { sb.auth.signOut().then(function () { location.reload(); }); };
  }
  // ----- account gate helpers -----
  // "approved" is a real column on profiles, enforced by database security rules. A brand-new
  // signup is approved=false and literally can't read or touch notes until an admin lets them in.
  // ids of people an admin BANNED. Stored in the settings blob (no SQL needed). A banned person is
  // locked out at the gate AND has all their content wiped (see banAndWipe).
  function bannedIds() { DB.settings = DB.settings || {}; DB.settings.bannedIds = DB.settings.bannedIds || []; return DB.settings.bannedIds; }
  function isBanned(p) { return !!(p && DB.settings && DB.settings.bannedIds && DB.settings.bannedIds.indexOf(p.id) >= 0); }
  function isProfileApproved(p) {
    if (!p) return false;
    if (isBanned(p)) return false;                            // banned = always out, overrides everything
    if ((p.name || "") === "Test") return true;               // one-click Test account is always in
    if ((p.roles || []).indexOf("admin") >= 0) return true;   // admins are always in
    if (p.approved == null) return true;                      // column not added yet (SQL not run) — don't lock anyone out
    return p.approved === true;
  }
  function meApproved() { return me ? isProfileApproved(me) : false; }
  function pendingProfiles() {
    // genuinely new people waiting to be let in — NOT the ones we banned (those have their own group)
    return DB.profiles.filter(function (p) { return !isProfileApproved(p) && !isBanned(p); });
  }
  function bannedProfiles() { return DB.profiles.filter(isBanned); }
  // let them in — flip the approved flag (keeps whatever role they have, default Game Producer)
  async function approveUser(p) {
    p.approved = true;
    render(); // optimistic — row leaves the pending group right away
    const r = await sb.from("profiles").update({ approved: true }).eq("id", p.id);
    if (r.error) { p.approved = false; render(); return uiAlert("Couldn't let them in: " + r.error.message); }
    toast("✅ " + (p.name || "Account") + " is in");
  }
  function denyUser(p) {
    uiConfirm('Deny "' + (p.name || "this account") + '"? Their account is removed and they won’t be able to get in.', function () {
      deleteProfileFully(p).then(function (err) {
        if (err) return uiAlert("Couldn't remove: " + err.message);
        DB.profiles = DB.profiles.filter(function (x) { return x.id !== p.id; });
        render();
      });
    }, { title: "Deny account", okLabel: "Deny & remove", danger: true });
  }

  /* ------------------------------- State ------------------------------- */
  let graceIntervals = []; // live countdown timers for recently-approved notes
  let urgentTimers = [];   // live countdown timers for urgent-task deadlines
  let devStatTimers = [];  // live "how long open" tickers on the dev stats page
  const ui = {
    view: "notes", tabId: firstTabId(),
    sortKey: "notes", sortDir: -1, filterUser: "", filterTab: "",
    devGame: "", openNoteId: null, payRange: "week",
    filterGame: "", dashOpen: {}, payOpen: {}, dashNoteOpen: {}
  };
  const ACTIVITY_COLORS = ["#bc8cff", "#56d4dd", "#f0883e", "#3fb950", "#f85149", "#d29922", "#5b8cff", "#e85d75"];

  function firstTabId() { return DB.tabs.length ? DB.tabs[0].id : null; }
  function hasRole(r) { return !!(me && me.roles && me.roles.indexOf(r) >= 0); }
  function role() { return me ? ((me.roles && me.roles[0]) || me.role) : null; }
  function isAdmin() { return hasRole("admin"); }
  // is the person's REAL account an admin? Ignores the top role-preview switcher, so an admin previewing
  // "developer" still counts as an admin for things like "which games can they see".
  function accountIsAdmin() {
    const mine = me && DB.profiles.find(function (x) { return x.id === me.id; });
    return !!(mine && (mine.roles || []).indexOf("admin") >= 0);
  }
  function isDev() { return hasRole("developer"); }
  function isNoteTaker() { return hasRole("note_taker"); }
  function isAssetManager() { return hasRole("asset_manager"); }
  // display names for roles (internal keys stay the same)
  const ROLE_LABELS = { note_taker: "Game Producer", developer: "Developer", asset_manager: "Asset Manager", admin: "Admin" };
  function roleLabel(r) { return ROLE_LABELS[r] || (r || "").replace("_", " "); }
  // no two note takers share a color — so the leader can tell who wrote what at a glance
  function takenColors(excludeId) {
    const t = {};
    DB.profiles.forEach(function (p) {
      if (p.id === excludeId) return;
      if ((p.roles || []).indexOf("note_taker") >= 0 && p.color) t[String(p.color).toLowerCase()] = true;
    });
    return t;
  }
  function freeColor(excludeId) {
    const taken = takenColors(excludeId);
    for (let i = 0; i < USER_COLORS.length; i++) { if (!taken[USER_COLORS[i].toLowerCase()]) return USER_COLORS[i]; }
    return USER_COLORS[0];
  }
  function ensureUniqueColor() {
    if (!me || !isNoteTaker()) return;
    const taken = takenColors(me.id);
    if (!taken[String(me.color).toLowerCase()]) return; // already unique
    const c = freeColor(me.id);
    me.color = c;
    sb.from("profiles").update({ color: c }).eq("id", me.id);
    const p = DB.profiles.find(function (x) { return x.id === me.id; }); if (p) p.color = c;
  }

  /* ----------------------------- Utilities ----------------------------- */
  function uid() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : ("id-" + Math.random().toString(36).slice(2, 10) + "-" + (performance.now() | 0));
  }
  function makeTab(name, gameId) {
    // a brand-new tab goes to the TOP of the sidebar list: give it an order smaller than every
    // existing tab's (the list sorts ascending). Falls back to Date.now() for the very first tab.
    let min = Infinity;
    DB.tabs.forEach(function (t) { if ((t.order || 0) < min) min = t.order || 0; });
    return { id: uid(), name: name, gameId: gameId || null, order: (min === Infinity ? Date.now() : min - 1000) };
  }
  function tabCreators() { DB.settings.tabCreators = DB.settings.tabCreators || {}; return DB.settings.tabCreators; }
  // "hardcore" stats — work they made that we actually KEPT. Deleting a bad urgent post / tab removes
  // the credit (it's gone from the data), so a high count = someone reliably useful, a team leader.
  function urgentPostsBy(name) { return (DB.settings.urgentTasks || []).filter(function (t) { return t.by === name; }).length; }
  // how many of this person's Good/Bad calls an admin has overruled (right-click → ❗ WRONG JUDGMENT)
  function wrongJudgmentsBy(name) { return ((DB.settings.assetManager || {}).talent || []).filter(function (t) { return t && t.wrongJudged && t.wrongJudged.by === name; }).length; }
  function tabsMadeBy(name) { const cre = tabCreators(); return DB.tabs.filter(function (t) { const c = cre[t.id]; return c && c.name === name; }).length; }
  function rejectedBy(name) { return DB.notes.filter(function (n) { return n.authorName === name && n.status === "rejected"; }).length; }
  // 1st / 2nd / 3rd / 4th …
  function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  // rank everyone on the team by some count, highest first (ties broken by name)
  function rankRows(countFn) {
    return DB.profiles.filter(isProfileApproved).map(function (p) { return { name: p.name, color: p.color || "#5b8cff", n: countFn(p.name) }; })
      .sort(function (a, b) { if (b.n !== a.n) return b.n - a.n; return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1; });
  }
  function myRankIn(rows) { const mine = (rows.find(function (x) { return x.name === me.name; }) || {}).n || 0; return 1 + rows.filter(function (x) { return x.n > mine; }).length; }
  // a little hover-only leaderboard popup for one stat
  function buildMiniBoard(title, rows, noun, joke) {
    const pop = el('<div class="mini-board"></div>');
    pop.appendChild(el('<div class="mini-board-h">🏆 ' + esc(title) + '</div>'));
    const list = el('<div class="mini-board-list"></div>');
    rows.slice(0, 8).forEach(function (r, i) {
      const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : (i + 1) + ".";
      list.appendChild(el('<div class="mini-board-row' + (r.name === me.name ? " me" : "") + '"><span class="mb-rank">' + medal +
        '</span><span class="user-dot" style="background:' + (r.color || "#5b8cff") + '"></span><span class="mb-name">' + esc(r.name) +
        '</span><span class="mb-n">' + r.n + "</span></div>"));
    });
    if (!rows.length) list.appendChild(el('<div class="mini-board-empty">No one yet</div>'));
    pop.appendChild(list);
    const rank = myRankIn(rows);
    pop.appendChild(el('<div class="mini-board-me">You’re <b>' + ordinal(rank) + "</b> in " + esc(noun) + (joke ? " " + joke : "") + "</div>"));
    return pop;
  }
  // a stat tile (number + label). If a board is given, hovering it pops a mini-leaderboard.
  function mwStatTile(num, label, cls, board) {
    const tile = el('<div class="mw-stat ' + (cls || "") + (board ? " mw-stat-board" : "") + '"><div class="mw-num">' + num + '</div><div class="mw-label">' + label + "</div></div>");
    if (board) {
      tile.appendChild(buildMiniBoard(board.title, board.rows, board.noun, board.joke));
      tile.appendChild(el('<div class="mw-hint">🏆 hover for ranks</div>'));
    }
    return tile;
  }
  // tab recaps live in the settings blob (no DB column): { from: srcTabId, items: [{id,text,done,src}] }
  function tabRecaps() { DB.settings.tabRecaps = DB.settings.tabRecaps || {}; return DB.settings.tabRecaps; }
  function tabRecap(tabId) { return tabRecaps()[tabId] || null; }
  // turn a long note into a short "test ___" recap line
  function simplifyNote(text) {
    let t = (text || "").trim().replace(/\s+/g, " ");
    if (!t) return "";
    const stop = t.search(/[.!?\n]/);
    if (stop > 12) t = t.slice(0, stop);
    if (t.length > 70) t = t.slice(0, 70) + "…";
    return t;
  }
  function makeGame(name) { return { id: uid(), name: name }; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
  function fmtDate(ts) { return new Date(ts).toLocaleDateString([], { month: "numeric", day: "numeric" }); }
  function fmtDateTime(ts) { return fmtDate(ts) + " · " + fmtTime(ts); }
  // everything in the activity feed is shown in Pacific time
  function fmtPST(ts) {
    try { return new Date(ts).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) + " PST"; }
    catch (e) { return fmtDateTime(ts); }
  }
  // ----- ACTIVITY LOG (lives in the settings blob — no new DB column) -----
  const ACTIVITY_META = {
    note_created: { ic: "📝", txt: "Created note" }, note_edited: { ic: "✏️", txt: "Edited note" }, note_reply: { ic: "💬", txt: "Replied to a note" },
    note_approved: { ic: "✅", txt: "Approved" }, note_needs: { ic: "🔄", txt: "Marked Needs Changes" },
    note_rejected: { ic: "🚫", txt: "Rejected" }, note_unapproved: { ic: "↩️", txt: "Un-approved" },
    sent_to_dev: { ic: "📤", txt: "Sent to Developer Board" },
    dev_in_progress: { ic: "🔧", txt: "Moved to In Progress" }, dev_finished: { ic: "🏁", txt: "Marked Finished" }, dev_pending: { ic: "↩️", txt: "Moved back to Pending" },
    improvement_suggested: { ic: "💡", txt: "Suggested an improvement" }, improvement_approved: { ic: "✨", txt: "Improvement approved" },
    talent_added: { ic: "🎨", txt: "Added talent" }, talent_approved: { ic: "⭐", txt: "Saved talent" }, talent_rejected: { ic: "👎", txt: "Rejected talent" },
    ad_requested: { ic: "🙋", txt: "Requested an ad" }, ad_posted: { ic: "📌", txt: "Posted an ad" }, ad_claimed: { ic: "✋", txt: "Claimed an ad" },
    ad_submitted: { ic: "📸", txt: "Marked ad submitted" }, ad_approved: { ic: "✅", txt: "Approved an ad" }, ad_denied: { ic: "🚫", txt: "Denied an ad" }, ad_reply: { ic: "📧", txt: "Replied to an ad" },
    whiteboard_added: { ic: "🖼️", txt: "Added to a whiteboard" }, prompt_created: { ic: "🧵", txt: "Started a prompt chain" }, prompt_step: { ic: "➕", txt: "Added a prompt step" },
    acquire_posted: { ic: "🎯", txt: "Posted a game to acquire" }, urgent_posted: { ic: "🚨", txt: "Posted an urgent task" }, urgent_done: { ic: "☑️", txt: "Completed an urgent task" },
    image_posted: { ic: "🎨", txt: "Posted an image" }, time_logged: { ic: "🕒", txt: "Logged time" }, game_added: { ic: "🎮", txt: "Added a game" },
    video_sent: { ic: "🎥", txt: "Sent a video example" },
    asset_request: { ic: "🧩", txt: "Requested an asset" }, test_post: { ic: "🎮", txt: "Wants to test" }
  };
  const ACTIVITY_TTL = 24 * 3600000; // live-feed events live for 24 hours, then they're cleaned out
  function logActivity(action, label, opts) {
    opts = opts || {};
    DB.settings.activity = DB.settings.activity || [];
    DB.settings.activity.push({
      id: uid(), at: Date.now(),
      who: opts.who || (me && me.name) || "System",
      whoColor: opts.whoColor || (me && me.color) || "#8c8170",
      action: action, label: label || (ACTIVITY_META[action] && ACTIVITY_META[action].txt) || action,
      entity: opts.entity || null, entityId: opts.entityId || null
    });
    // keep the live feed light: drop anything older than 24h (saves storage), with a hard cap as a backstop
    const cut = Date.now() - ACTIVITY_TTL;
    DB.settings.activity = DB.settings.activity.filter(function (e) { return (e.at || 0) >= cut; });
    if (DB.settings.activity.length > 800) DB.settings.activity = DB.settings.activity.slice(-800);
  }
  function assetReqData() { DB.settings.assetReqs = DB.settings.assetReqs || []; return DB.settings.assetReqs; }
  function activityHidden(action) { return !!((DB.settings.activityHide || {})[action]); }
  function activityList() { return (DB.settings.activity || []).filter(function (e) { return !activityHidden(e.action); }); }
  // jump straight to whatever a live-feed row is about (the note, ad, talent, urgent task, etc.)
  function goToActivity(e) {
    if (!e || !e.entity) return;
    const id = e.entityId;
    if (e.entity === "note") {
      const n = noteById(id);
      if (!n) return toast("That note isn’t here anymore.");
      ui.view = "notes"; ui.tabId = n.tabId; render();
      setTimeout(function () { if (noteById(id)) openDetail(id); }, 40);
    } else if (e.entity === "ad") { ui.view = "assets"; ui.amTab = "ads"; render(); }
    else if (e.entity === "talent") { ui.view = "assets"; ui.amTab = "talent"; render(); }
    else if (e.entity === "urgent") { ui.view = "urgent"; render(); }
    else if (e.entity === "time") { ui.view = "worklog"; render(); }
  }
  function activityRow(e) {
    const meta = ACTIVITY_META[e.action] || { ic: "•" };
    const canGo = e && ["note", "ad", "talent", "urgent", "time"].indexOf(e.entity) >= 0 && e.entityId;
    const r = el('<div class="act-row' + (canGo ? " act-clickable" : "") + '"></div>');
    r.appendChild(el('<span class="act-time">' + esc(fmtPST(e.at)) + "</span>"));
    r.appendChild(el('<span class="act-who"><span class="user-dot" style="background:' + (e.whoColor || "#8c8170") + '"></span>' + esc(e.who || "System") + "</span>"));
    r.appendChild(el('<span class="act-action">' + (meta.ic || "") + " " + esc(e.label || "") + (canGo ? ' <span class="act-go">↗</span>' : "") + "</span>"));
    if (canGo) r.onclick = function () { goToActivity(e); };
    return r;
  }
  // 🕓 History button for any item — shows that one item's timeline (Time · Person · Action)
  function openHistory(entityId, title) {
    const events = (DB.settings.activity || []).filter(function (e) { return e.entityId === entityId; });
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>🕓 History — ' + esc(title || "") + "</strong></div>"));
    const box = el('<div class="act-history"></div>');
    if (!events.length) box.appendChild(el('<div class="cc-empty">No history recorded yet.</div>'));
    events.forEach(function (e) { box.appendChild(activityRow(e)); });
    card.appendChild(box);
    const actions = el('<div class="modal-actions"></div>');
    const close = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
    actions.appendChild(close); card.appendChild(actions);
    const c = openModal(card); close.onclick = c;
  }
  function fmtDuration(ms) {
    const min = Math.round(ms / 60000);
    if (min < 1) return "<1 min";
    if (min < 60) return min + " min";
    return Math.floor(min / 60) + "h " + (min % 60) + "m";
  }
  function fmtMinutes(min) {
    min = Math.round(min);
    if (min < 60) return min + "m";
    const h = Math.floor(min / 60), m = min % 60;
    return m ? (h + "h " + m + "m") : (h + "h");
  }
  function money(n) { return "$" + (Math.round(n * 100) / 100).toFixed(2); }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function todayStr() { const d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function daysAgoStr(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function dayKey(ms) { const d = new Date(ms); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function parseDate(s) { const p = String(s).split("-"); return new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1); }
  function startOfWeek(d) { // Monday 00:00
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    const day = (x.getDay() + 6) % 7; x.setDate(x.getDate() - day); return x;
  }
  function dateLabel(s) {
    const d = parseDate(s);
    return d.toLocaleDateString([], { weekday: "short", month: "numeric", day: "numeric" });
  }
  function daysAgo(ts) {
    const d = new Date(ts); d.setHours(0, 0, 0, 0);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const n = Math.round((today - d) / 86400000);
    if (n <= 0) return "today";
    if (n === 1) return "yesterday";
    return n + " days ago";
  }
  function inCurrentWeek(dateStr) {
    const start = startOfWeek(new Date());
    const end = new Date(start); end.setDate(end.getDate() + 7);
    const d = parseDate(dateStr);
    return d >= start && d < end;
  }
  function tabName(id) { const t = DB.tabs.find(function (x) { return x.id === id; }); return t ? t.name : "(deleted tab)"; }
  function gameById(id) { return DB.games.find(function (g) { return g.id === id; }); }
  function gameName(id) { const g = gameById(id); return g ? g.name : "Unassigned"; }
  function tabGameId(tabId) { const t = DB.tabs.find(function (x) { return x.id === tabId; }); return t ? (t.gameId || null) : null; }
  // A genuine developer only sees the games an admin assigned them. But a real admin/super-admin — even
  // while previewing the developer role from the top switcher — and any role-preview session see ALL games.
  function visibleGames() {
    if (isDev() && !accountIsAdmin() && !_roleOverride) {
      const ids = (me && me.gameIds) || [];
      return DB.games.filter(function (g) { return ids.indexOf(g.id) >= 0; });
    }
    return DB.games;
  }
  // admin: change a teammate's role / assigned games (persists to the cloud)
  async function toggleUserRole(p, role) {
    let roles = (p.roles || []).slice();
    const i = roles.indexOf(role);
    if (i >= 0) roles.splice(i, 1); else roles.push(role);
    if (!roles.length) roles = ["note_taker"]; // never leave someone with no role
    const primary = roles.indexOf("admin") >= 0 ? "admin" : roles[0];
    p.roles = roles; p.role = primary; render(); // optimistic
    const r = await sb.from("profiles").update({ roles: roles, role: primary }).eq("id", p.id);
    if (r.error) uiAlert("Couldn't update roles: " + r.error.message);
  }
  async function setUserGames(profileId, gameIds) {
    const r = await sb.from("profiles").update({ game_ids: gameIds }).eq("id", profileId);
    if (r.error) return uiAlert("Couldn't update game access: " + r.error.message);
    const p = DB.profiles.find(function (x) { return x.id === profileId; }); if (p) p.gameIds = gameIds;
    render();
  }
  // private "stamp of approval" on a person (admin only; the worker never sees it)
  function profileForAuthor(n) {
    return DB.profiles.find(function (p) { return (n.authorId && p.id === n.authorId) || p.name === n.authorName; });
  }
  function isFavoriteName(name) {
    return DB.profiles.some(function (p) { return p.name === name && p.favorite; });
  }
  async function setUserFavorite(profileId, fav) {
    const r = await sb.from("profiles").update({ favorite: fav }).eq("id", profileId);
    if (r.error) return uiAlert("Couldn't update favorite: " + r.error.message);
    const p = DB.profiles.find(function (x) { return x.id === profileId; }); if (p) p.favorite = fav;
    render();
  }
  // Delete a profile WITHOUT tripping foreign-key constraints: first unlink anything that
  // points at them (their notes keep the author's name as plain text), then remove the account.
  async function deleteProfileFully(p) {
    await sb.from("notes").update({ author_id: null }).eq("author_id", p.id);
    await sb.from("time_entries").update({ user_id: null }).eq("user_id", p.id);
    const r = await sb.from("profiles").delete().eq("id", p.id);
    return r.error || null;
  }
  // Admin-only: reset a teammate's forgotten password. Runs through the secure server
  // function (admin-set-password) — the browser never holds the secret key.
  function adminResetPassword(userId, name) {
    if (!isAdmin() || !userId) return;
    uiPrompt({ title: "Reset " + (name || "their") + " password", label: "Type a new password for them, then tell them what it is — they’ll use it to log in.", placeholder: "new password (even 1 letter)", okLabel: "Set password" }, function (val) {
      const np = (val || "").trim();
      if (!np) return;
      sb.functions.invoke("admin-set-password", { body: { userId: userId, password: np } }).then(function (r) {
        const errMsg = (r.data && r.data.error) || (r.error && (r.error.message || r.error)) || null;
        if (errMsg) return uiAlert("Couldn’t reset it: " + errMsg + "\n\n(Is the admin-set-password function deployed in Supabase?)");
        toast("✅ " + (name || "Their") + " password is set — give it to them");
      });
    });
  }
  // Ban a teammate AND erase everything they ever posted (notes, chats/replies, ads, talent, prompts,
  // urgent posts, whiteboard scribbles, dev-board marks, their pay rate + availability). They can't log
  // back in. This is the "someone went rogue / spammed the notes" button.
  async function banAndWipe(p) {
    const name = p.name, pid = p.id;
    // 1) their notes + time entries — drop locally so cloudSave deletes them from the cloud too
    DB.notes = DB.notes.filter(function (n) { return n.authorId !== pid && n.authorName !== name; });
    DB.timeEntries = DB.timeEntries.filter(function (e) { return e.userId !== pid && e.userName !== name; });
    // 2) everything that lives in the shared settings blob
    const reps = allReplies();                                   // chats / replies under notes
    Object.keys(reps).forEach(function (nid) { reps[nid] = (reps[nid] || []).filter(function (r) { return r.by !== name; }); });
    if (DB.settings.assetManager) {                              // ads + talent (tombstoned so they can't resurrect)
      const am = DB.settings.assetManager;
      (am.ads || []).forEach(function (a) {
        if (a.feed) a.feed = a.feed.filter(function (f) { return f.by !== name; });
        if (a.responses) a.responses = a.responses.filter(function (rs) { return rs.username !== name; });
        if (a.by === name || a.requestedBy === name) { amTombstone("ads", a.id); recordDeletion("ads", a.id); amDeleteRow(a.id); }
      });
      am.ads = (am.ads || []).filter(function (a) { return a.by !== name && a.requestedBy !== name; });
      (am.talent || []).forEach(function (t) { if (t.by === name) { amTombstone("talent", t.id); recordDeletion("talent", t.id); amDeleteRow(t.id); } });
      am.talent = (am.talent || []).filter(function (t) { return t.by !== name; });
    }
    if (DB.settings.promptFeed) {
      DB.settings.promptFeed.forEach(function (ch) { if (ch.by === name) delTomb("promptFeed", ch.id); });
      DB.settings.promptFeed = DB.settings.promptFeed.filter(function (ch) { return ch.by !== name; });
      DB.settings.promptFeed.forEach(function (ch) { if (ch.steps) { ch.steps.forEach(function (s) { if (s.by === name) delTomb("pfStep", s.id); }); ch.steps = ch.steps.filter(function (s) { return s.by !== name; }); } });
    }
    if (DB.settings.acquire) { DB.settings.acquire.forEach(function (g) { if (g.by === name) delTomb("acquire", g.id); }); DB.settings.acquire = DB.settings.acquire.filter(function (g) { return g.by !== name; }); }
    if (DB.settings.urgentTasks) { DB.settings.urgentTasks.forEach(function (t) { if (t.by === name) { delTomb("urgentTasks", t.id); amDeleteRow(t.id); } }); DB.settings.urgentTasks = DB.settings.urgentTasks.filter(function (t) { return t.by !== name; }); }
    if (DB.settings.whiteboards) Object.keys(DB.settings.whiteboards).forEach(function (k) { const b = DB.settings.whiteboards[k]; if (b && b.items) { b.items.forEach(function (it) { if (it.by === name) delTomb("wb", it.id); }); b.items = b.items.filter(function (it) { return it.by !== name; }); } });
    if (DB.settings.devActivity) Object.keys(DB.settings.devActivity).forEach(function (nid) { const d = DB.settings.devActivity[nid]; if (d && d.by === name) { delTomb("devActivity", nid); delete DB.settings.devActivity[nid]; } });
    if (DB.settings.activity) { DB.settings.activity.forEach(function (e) { if (e.who === name) delTomb("activity", e.id); }); DB.settings.activity = DB.settings.activity.filter(function (e) { return e.who !== name; }); } // live feed
    if (DB.settings.availability) delete DB.settings.availability[pid];
    if (DB.settings.rates) delete DB.settings.rates[name];
    // 3) lock them out
    const ids = bannedIds(); if (ids.indexOf(pid) < 0) ids.push(pid);
    p.approved = false;
    // 4) push it all: delete their comments + flip approved in the DB, then sync notes/time/settings
    try { await sb.from("note_comments").delete().eq("author_name", name); } catch (e) {}
    try { sb.from("profiles").update({ approved: false }).eq("id", pid); } catch (e) {}
    Store.save(DB);
    render();
    toast("🚫 " + (name || "They") + " is banned and their content was erased.");
  }
  function confirmBanAndWipe(p) {
    uiConfirm('Ban "' + (p.name || "this person") + '" and ERASE everything they posted — their notes, chats, ads, prompts, urgent posts and more? They won’t be able to log back in.\n\nThis can’t be undone.', function () {
      banAndWipe(p);
    }, { title: "Ban & erase content", okLabel: "Ban & erase", danger: true });
  }
  function unbanUser(p) {
    const ids = bannedIds(); const i = ids.indexOf(p.id); if (i >= 0) ids.splice(i, 1);
    p.approved = true;
    try { sb.from("profiles").update({ approved: true }).eq("id", p.id); } catch (e) {}
    Store.save(DB); render();
    toast("♻️ " + (p.name || "They") + " can log in again (their old content stays erased).");
  }
  function removeUser(p) {
    uiConfirm('Remove "' + (p.name || "this account") + '" from the team? They disappear from this list (good for test accounts).', function () {
      deleteProfileFully(p).then(function (err) {
        if (err) return uiAlert("Couldn't remove: " + err.message);
        DB.profiles = DB.profiles.filter(function (x) { return x.id !== p.id; });
        render();
      });
    }, { title: "Remove account", okLabel: "Remove", danger: true });
  }
  function noteById(id) { return DB.notes.find(function (n) { return n.id === id; }); }
  function $(s) { return document.querySelector(s); }
  function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
  // make a textarea grow to fit ALL its text — a big note in a small scrolling box makes
  // drag-selecting jump up and down; with no inner scrollbar the selection stays put
  function autoGrowTA(ta, min) {
    function fit() { ta.style.height = "auto"; ta.style.height = Math.max(min || 80, ta.scrollHeight + 2) + "px"; }
    ta.style.overflowY = "hidden"; ta.style.resize = "none"; // it sizes itself now
    ta.addEventListener("input", fit);
    setTimeout(fit, 0); // measure after it's in the DOM (scrollHeight is 0 before)
    return fit;
  }

  /* ------------------- Custom dialogs (no native popups) -------------- */
  function openModal(card) {
    const overlay = el('<div class="modal"></div>');
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    function close() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); document.removeEventListener("keydown", onKey); }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    return close;
  }
  // text-entry dialog styled like the composer; onOk(value) only fires on confirm
  function uiPrompt(opts, onOk) {
    opts = opts || {};
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>' + esc(opts.title || "") + "</strong></div>"));
    if (opts.label) { const p = el('<p class="prompt-label"></p>'); p.textContent = opts.label; card.appendChild(p); }
    const field = opts.multiline ? el('<textarea class="prompt-input prompt-area"></textarea>') : el('<input class="prompt-input" type="text" />');
    if (opts.placeholder) field.setAttribute("placeholder", opts.placeholder);
    field.value = opts.value || "";
    card.appendChild(field);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn' + (opts.danger ? " danger-btn" : "") + '" type="button" style="margin-top:0">' + esc(opts.okLabel || "OK") + "</button>");
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    function submit() { const v = field.value; close(); onOk(v); }
    ok.onclick = submit;
    field.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        if (!opts.multiline) { e.preventDefault(); submit(); }
        else if (e.ctrlKey || e.metaKey) { e.preventDefault(); submit(); }
      }
    });
    setTimeout(function () { field.focus(); if (field.select) field.select(); }, 0);
  }
  function uiConfirm(message, onYes, opts) {
    opts = opts || {};
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>' + esc(opts.title || "Please confirm") + "</strong></div>"));
    const msg = el('<p class="prompt-message"></p>'); msg.textContent = message; card.appendChild(msg);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">' + esc(opts.cancelLabel || "Cancel") + "</button>");
    const ok = el('<button class="primary-btn' + (opts.danger ? " danger-btn" : "") + '" type="button" style="margin-top:0">' + esc(opts.okLabel || "Confirm") + "</button>");
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = function () { close(); if (opts.onCancel) opts.onCancel(); }; // optional "No" action (Esc still just closes)
    ok.onclick = function () { close(); onYes(); };
    setTimeout(function () { ok.focus(); }, 0);
  }
  function uiAlert(message, onClose) {
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Notice</strong></div>'));
    const msg = el('<p class="prompt-message"></p>'); msg.textContent = message; card.appendChild(msg);
    const actions = el('<div class="modal-actions"></div>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">OK</button>');
    actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    ok.onclick = function () { close(); if (onClose) onClose(); };
    setTimeout(function () { ok.focus(); }, 0);
  }
  // non-blocking toast — auto-dismisses, no click needed
  let _toastTimer = null;
  function toast(message) {
    let t = document.getElementById("toast");
    if (!t) { t = el('<div id="toast" class="toast"></div>'); document.body.appendChild(t); }
    t.textContent = message;
    t.classList.add("show");
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2200);
  }
  // a quick celebration banner (used when a note is posted)
  let _celebrateTimer = null;
  function celebrate(message) {
    let o = document.getElementById("celebrate");
    if (!o) { o = el('<div id="celebrate" class="celebrate"><span class="celebrate-emoji">🎉</span><span class="celebrate-msg"></span></div>'); document.body.appendChild(o); }
    o.querySelector(".celebrate-msg").textContent = message || "Yay — you posted!";
    o.classList.remove("show"); void o.offsetWidth; o.classList.add("show");
    clearTimeout(_celebrateTimer);
    _celebrateTimer = setTimeout(function () { o.classList.remove("show"); }, 1700);
  }
  // a burst of confetti raining from the top (used on leaderboard hover — pure flair)
  let _confettiAt = 0;
  function confettiBurst() {
    const now = Date.now();
    if (now - _confettiAt < 350) return; // tiny cooldown so it doesn't machine-gun
    _confettiAt = now;
    const colors = ["#f85149", "#3fb950", "#5b8cff", "#d29922", "#ffd700", "#bc8cff", "#56d4dd", "#e85d75"];
    const layer = el('<div class="confetti-layer"></div>');
    document.body.appendChild(layer);
    for (let i = 0; i < 40; i++) {
      const p = el('<div class="confetti-piece"></div>');
      p.style.left = (Math.random() * 100) + "vw";
      p.style.background = colors[(Math.random() * colors.length) | 0];
      p.style.animationDelay = (Math.random() * 0.25) + "s";
      p.style.animationDuration = (1.1 + Math.random() * 1.1) + "s";
      if (Math.random() < 0.5) p.style.borderRadius = "50%";
      layer.appendChild(p);
    }
    setTimeout(function () { layer.remove(); }, 2600);
  }
  // right-click context menu. items: [{label, danger?, onClick}]
  function closeContextMenu() { const m = document.querySelector(".context-menu"); if (m && m.parentNode) m.parentNode.removeChild(m); }
  function showContextMenu(x, y, items) {
    closeContextMenu();
    const menu = el('<div class="context-menu"></div>');
    items.forEach(function (it) {
      const mi = el('<div class="context-item' + (it.danger ? " danger" : "") + '">' + esc(it.label) + "</div>");
      mi.onclick = function (e) { e.stopPropagation(); closeContextMenu(); it.onClick(); };
      menu.appendChild(mi);
    });
    menu.style.left = "-9999px"; menu.style.top = "0px";
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    let px = x, py = y;
    if (px + rect.width > window.innerWidth - 6) px = window.innerWidth - rect.width - 6;
    if (py + rect.height > window.innerHeight - 6) py = window.innerHeight - rect.height - 6;
    menu.style.left = Math.max(6, px) + "px"; menu.style.top = Math.max(6, py) + "px";
    setTimeout(function () { document.addEventListener("click", closeContextMenu, { once: true }); }, 0);
  }

  /* =====================================================================
     LOGIN
     ===================================================================== */
  function setupLogin() {
    const palette = $("#color-palette");
    let pickedColor = USER_COLORS[0];
    USER_COLORS.forEach(function (c, i) {
      const sw = el('<div class="color-swatch" style="background:' + c + '"></div>');
      if (i === 0) sw.classList.add("selected");
      sw.onclick = function () {
        palette.querySelectorAll(".color-swatch").forEach(function (s) { s.classList.remove("selected"); });
        sw.classList.add("selected"); pickedColor = c;
      };
      palette.appendChild(sw);
    });

    document.querySelectorAll(".mode-btn").forEach(function (btn) {
      btn.onclick = function () {
        document.querySelectorAll(".mode-btn").forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        const m = btn.dataset.mode;
        $("#auth-login").classList.toggle("hidden", m !== "login");
        $("#auth-signup").classList.toggle("hidden", m !== "signup");
        hideLoginError();
      };
    });

    // pre-fill the last name used (Remember me)
    try { const last = localStorage.getItem("teamNotes.lastName"); if (last) $("#li-name").value = last; } catch (e) {}

    $("#li-btn").onclick = async function () {
      const name = $("#li-name").value.trim(), pass = $("#li-pass").value;
      if (!name || !pass) return showLoginError("Enter your name and password.");
      const email = nameToEmail(name);
      if (!email) return showLoginError("Please enter a valid name.");
      hideLoginError(); $("#li-btn").disabled = true; $("#li-btn").textContent = "Logging in...";
      // NEVER hang silently: any network failure used to leave "Logging in..." forever with no clue
      let error = null;
      try {
        const res = await Promise.race([
          sb.auth.signInWithPassword({ email: email, password: pass }),
          new Promise(function (resolve) { setTimeout(function () { resolve({ error: { message: "__timeout" } }); }, 15000); })
        ]);
        error = res && res.error;
      } catch (e) { error = { message: (e && e.message) || "network problem" }; }
      $("#li-btn").disabled = false; $("#li-btn").textContent = "Log in";
      if (error) {
        if (error.message === "__timeout") return showLoginError("The server didn’t answer in 15s. Close any other Team Notes tabs and try again — or the database may be having a moment.");
        if (/invalid login credentials/i.test(error.message || "")) return showLoginError("Wrong name or password.");
        return showLoginError("Login failed: " + (error.message || "connection problem") + ". Try again in a moment.");
      }
      if ($("#li-remember").checked) { try { localStorage.setItem("teamNotes.lastName", name); } catch (e) {} }
      else { try { localStorage.removeItem("teamNotes.lastName"); } catch (e) {} }
      // success → onAuthStateChange starts the session
    };
    $("#li-pass").addEventListener("keydown", function (e) { if (e.key === "Enter") $("#li-btn").click(); });

    $("#su-btn").onclick = async function () {
      const name = $("#su-name").value.trim(), pass = $("#su-pass").value;
      if (!name) return showLoginError("Enter your name.");
      if (!pass) return showLoginError("Enter a password (anything works).");
      const email = nameToEmail(name);
      if (!email) return showLoginError("Please use letters or numbers in your name.");
      hideLoginError(); $("#su-btn").disabled = true; $("#su-btn").textContent = "Creating...";
      const { data, error } = await sb.auth.signUp({ email: email, password: pass, options: { data: { name: name } } });
      if (error) {
        $("#su-btn").disabled = false; $("#su-btn").textContent = "Create account";
        if (/already|registered|exists/i.test(error.message)) return showLoginError("That name is taken — pick another, or log in.");
        return showLoginError(error.message);
      }
      if (data.user) { try { await sb.from("profiles").update({ name: name, color: pickedColor }).eq("id", data.user.id); } catch (e) {} }
      try { localStorage.setItem("teamNotes.lastName", name); } catch (e) {}
      $("#su-btn").disabled = false; $("#su-btn").textContent = "Create account";
      if (!data.session) showLoginError("Account created! Switch to “Log in” and sign in.");
      // if a session was created (email confirmation off) → onAuthStateChange enters the app
    };
    $("#su-pass").addEventListener("keydown", function (e) { if (e.key === "Enter") $("#su-btn").click(); });

    // PREVIEW SITES ONLY: one-click Guest sign-in so testers can always get in without an account.
    // Hidden on production (the button, not the account — auth itself is shared with production).
    const guestBtn = $("#guest-btn");
    if (guestBtn && location.hostname !== "team-notes-woad.vercel.app") {
      guestBtn.classList.remove("hidden");
      guestBtn.onclick = async function () {
        hideLoginError(); guestBtn.disabled = true; guestBtn.textContent = "Signing in…";
        const email = nameToEmail("Guest Tester"), pass = "guest-tester-2026";
        let res;
        try {
          res = await sb.auth.signInWithPassword({ email: email, password: pass });
          if (res.error) {
            // first time ever: create the shared Guest account, which signs us in
            const su = await sb.auth.signUp({ email: email, password: pass, options: { data: { name: "Guest Tester" } } });
            if (su.data && su.data.user) { try { await sb.from("profiles").update({ name: "Guest Tester", color: "#9aa0a6" }).eq("id", su.data.user.id); } catch (e) {} }
            res = (su.data && su.data.session) ? su : await sb.auth.signInWithPassword({ email: email, password: pass });
          }
        } catch (e) { res = { error: { message: (e && e.message) || "connection problem" } }; }
        guestBtn.disabled = false; guestBtn.textContent = "🧪 Sign in as Guest (test site)";
        if (res && res.error) showLoginError("Guest sign-in failed: " + res.error.message);
      };
    }

    // one-click Test account — the login button was removed (you use the top role-switcher on your
    // main account instead). Handler is kept but guarded in case the button isn't on the page.
    const _testBtn = $("#test-login");
    if (_testBtn) _testBtn.onclick = async function () {
      hideLoginError(); $("#test-login").disabled = true; $("#test-login").textContent = "Logging in...";
      const email = nameToEmail("test"), pass = "test123";
      let res = await sb.auth.signInWithPassword({ email: email, password: pass });
      if (res.error) {
        // first time: create the Test account, which logs us in (email confirmation is off)
        const su = await sb.auth.signUp({ email: email, password: pass, options: { data: { name: "Test" } } });
        if (su.error && !/already|registered|exists/i.test(su.error.message)) {
          $("#test-login").disabled = false; $("#test-login").textContent = "⚡ Log in as Test account";
          return showLoginError(su.error.message);
        }
        if (su.data && su.data.user) { try { await sb.from("profiles").update({ name: "Test" }).eq("id", su.data.user.id); } catch (e) {} }
        if (!su.data.session) { res = await sb.auth.signInWithPassword({ email: email, password: pass }); }
      }
      $("#test-login").disabled = false; $("#test-login").textContent = "⚡ Log in as Test account";
      if (res.error) showLoginError(res.error.message);
    };
  }
  // turn a display name into a stable behind-the-scenes login email (so people sign in by name)
  function nameToEmail(name) {
    const slug = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    return slug ? (slug + "@teamnotes.app") : "";
  }
  function showLoginError(m) { const e = $("#login-error"); e.textContent = m; e.classList.remove("hidden"); }
  function hideLoginError() { $("#login-error").classList.add("hidden"); }

  // click your name (top-right) to change display name + color
  function openProfileModal() {
    if (!me) return;
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Your profile</strong></div>'));
    card.appendChild(el('<p class="prompt-label">Display name</p>'));
    const nameInput = el('<input class="prompt-input" type="text" />'); nameInput.value = me.name || "";
    card.appendChild(nameInput);
    card.appendChild(el('<p class="prompt-label" style="margin-top:14px">Your color' + (isNoteTaker() ? " <span class=\"muted-small\">(only free colors — each game producer is unique)</span>" : "") + "</p>"));
    const pal = el('<div class="color-palette"></div>');
    let picked = me.color || USER_COLORS[0];
    const taken = isNoteTaker() ? takenColors(me.id) : {};
    USER_COLORS.forEach(function (c) {
      // a color another note taker already owns simply doesn't appear as an option
      if (taken[c.toLowerCase()]) return;
      const sw = el('<div class="color-swatch" style="background:' + c + '"></div>');
      if (String(c).toLowerCase() === String(picked).toLowerCase()) sw.classList.add("selected");
      sw.onclick = function () { pal.querySelectorAll(".color-swatch").forEach(function (s) { s.classList.remove("selected"); }); sw.classList.add("selected"); picked = c; };
      pal.appendChild(sw);
    });
    card.appendChild(pal);
    // change your own password — you're already signed in, so no old password needed
    card.appendChild(el('<p class="prompt-label" style="margin-top:14px">Password</p>'));
    const pwBtn = el('<button class="ghost-btn" type="button" style="margin-top:0">🔑 Change my password</button>');
    pwBtn.onclick = function () {
      uiPrompt({ title: "New password", label: "Type a new password — you’ll use it next time you log in.", placeholder: "new password (even 1 letter)", okLabel: "Change password" }, function (val) {
        const np = (val || "").trim();
        if (!np) return;
        sb.auth.updateUser({ password: np }).then(function (r) {
          if (r.error) return uiAlert("Couldn’t change it: " + r.error.message);
          toast("✅ Password changed");
        });
      });
    };
    card.appendChild(pwBtn);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Save</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    ok.onclick = async function () {
      const newName = nameInput.value.trim();
      if (!newName) return;
      if (isNoteTaker() && takenColors(me.id)[String(picked).toLowerCase()]) {
        return uiAlert("Someone just claimed that color — pick another. Everyone needs a different one.");
      }
      ok.disabled = true; ok.textContent = "Saving...";
      const r = await sb.from("profiles").update({ name: newName, color: picked }).eq("id", me.id);
      if (r.error) { ok.disabled = false; ok.textContent = "Save"; return uiAlert("Couldn't save: " + r.error.message); }
      try { await sb.auth.updateUser({ data: { name: newName } }); } catch (e) {}
      me.name = newName; me.color = picked;
      const p = DB.profiles.find(function (x) { return x.id === me.id; }); if (p) { p.name = newName; p.color = picked; }
      close(); render();
    };
    setTimeout(function () { nameInput.focus(); nameInput.select(); }, 0);
  }

  // ---- per-role tab access (admin-configurable in Settings) ----
  const ACCESS_TABS = [
    ["nav-notes", "📝 Notes"], ["nav-urgent", "🚨 Urgent Task"], ["nav-devboard", "🗂 Developer Board"], ["nav-worklog", "🕒 $ubmit Time"],
    ["nav-imagegen", "🎨 Image Generation"], ["nav-whiteboard", "🖼️ Whiteboard"], ["nav-promptfeed", "🧵 Prompt Feed"],
    ["nav-assets", "🗃️ Asset Manager"], ["nav-acquire", "🎯 Acquire Game"], ["nav-testing", "🎮 Team Testing"],
    ["nav-assetreq", "🧩 Asset Requests"], ["nav-devstats", "📊 My Stats"], ["nav-history", "📜 History"], ["nav-rejections", "🔔 Notifications"],
    ["nav-leaderboard", "🏆 Leaderboard"]
  ];
  const ACCESS_ROLES = [["note_taker", "Game Producer"], ["developer", "Developer"], ["asset_manager", "Asset Manager"]];
  function accessTabsFor(roleKey) { return ACCESS_TABS; }
  const DEFAULT_ACCESS = {
    note_taker: ["nav-notes", "nav-urgent", "nav-worklog", "nav-imagegen", "nav-whiteboard", "nav-promptfeed", "nav-assets", "nav-acquire", "nav-testing", "nav-rejections", "nav-leaderboard"],
    developer: ["nav-devboard", "nav-whiteboard", "nav-assetreq", "nav-devstats", "nav-promptfeed"],
    asset_manager: ["nav-urgent", "nav-worklog", "nav-imagegen", "nav-whiteboard", "nav-promptfeed", "nav-assets", "nav-rejections", "nav-leaderboard"]
  };
  function accessAllows(role, navId) {
    const ta = (DB.settings.tabAccess || {})[role];
    if (ta && typeof ta[navId] === "boolean") return ta[navId];
    return DEFAULT_ACCESS[role] ? DEFAULT_ACCESS[role].indexOf(navId) >= 0 : false;
  }
  function canSeeTab(navId) {
    if (isAdmin()) return true; // admin has free range — always sees every tab
    return (me.roles || []).some(function (r) { return accessAllows(r, navId); });
  }
  function applyRoleUI() {
    if (!me) return;
    $("#user-dot").style.background = me.color;
    $("#user-name-label").textContent = me.name;
    document.querySelectorAll(".admin-only").forEach(function (n) { n.classList.toggle("hidden", !isAdmin()); });
    ACCESS_TABS.forEach(function (t) { const b = document.getElementById(t[0]); if (b) b.classList.toggle("hidden", !canSeeTab(t[0])); });
    // Asset Requests + My Stats are dev tools — never on the admin's own sidebar (admin sees asset requests inside the Dev Board)
    if (isAdmin()) { ["nav-assetreq", "nav-devstats"].forEach(function (id) { const b = document.getElementById(id); if (b) b.classList.add("hidden"); }); }
    const rcb = $("#recap-btn"); if (rcb) rcb.classList.toggle("hidden", !(isNoteTaker() && !isAdmin()));
    // 🏆 Leaderboard now lives in the topbar (glowing) instead of the bottom-left sidebar
    const lbNav = document.getElementById("nav-leaderboard"); if (lbNav) lbNav.classList.add("hidden");
    const lbTop = $("#top-leaderboard"); if (lbTop) lbTop.classList.toggle("hidden", isDev() || !canSeeTab("nav-leaderboard"));
    renderTestSwitch();
  }

  // quick role switcher in the topbar — for the "test" account AND any admin, for testing.
  // It's SESSION-ONLY: it never writes to the real profile, so switching can't lock you out.
  function renderTestSwitch() {
    const box = $("#test-switch"); if (!box) return;
    const myProfile = DB.profiles.find(function (x) { return x.id === me.id; });
    const trueRoles = (myProfile && myProfile.roles) || me.roles || [];
    const canSwitch = (me.name && me.name.toLowerCase() === "test") || trueRoles.indexOf("admin") >= 0;
    box.classList.toggle("hidden", !canSwitch);
    if (!canSwitch) return;
    box.innerHTML = "";
    [["note_taker", "Game Producer"], ["developer", "Developer"], ["asset_manager", "Asset Manager"], ["admin", "Admin"]].forEach(function (o) {
      const on = (me.roles || []).indexOf(o[0]) >= 0 && (me.roles || []).length === 1;
      const b = el('<button type="button" class="test-role-btn' + (on ? " on" : "") + '">' + o[1] + "</button>");
      b.onclick = function () {
        me.roles = [o[0]]; _roleOverride = true; // in-memory only; real profile untouched
        if (o[0] === "admin") { ui.view = "command"; }
        else if (o[0] === "developer") { ui.view = "devboard"; if (!ui.devGame && DB.games.length) ui.devGame = DB.games[0].id; }
        else if (o[0] === "asset_manager") ui.view = "assets";
        else { ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); }
        render();
      };
      box.appendChild(b);
    });
    // "Recent" — jump to the what's-new changelog (doesn't change your role)
    const rb = el('<button type="button" class="test-role-btn' + (ui.view === "recent" ? " on" : "") + '">🆕 Patch Notes</button>');
    rb.onclick = function () { ui.view = "recent"; render(); };
    box.appendChild(rb);
  }

  /* ---------------------------------------------------------------------
     VIEW ACCOUNT — step into a teammate's POV (read-only). Admin-only.
     Swaps `me` for a clone of their profile so every view, badge, recap and
     notification renders exactly as they'd see it. Nothing can be saved.
     --------------------------------------------------------------------- */
  function meClone(p) {
    const roles = (p.roles && p.roles.length) ? p.roles.slice() : [p.role || "note_taker"];
    return { id: p.id, name: p.name, color: p.color || "#5b8cff",
             role: p.role || roles[0], roles: roles, gameIds: (p.gameIds || []).slice(),
             hourlyRate: p.hourlyRate || 0, favorite: !!p.favorite, approved: p.approved };
  }
  function enterViewAs(p) {
    if (!isAdmin() || !p) return;
    if (p.id === (me && me.id)) { toast("That’s already you 🙂"); return; }
    _realMe = me;
    me = meClone(p);
    _viewAs = { id: p.id, name: p.name };
    _roleOverride = false;
    closeContextMenu();
    // land on whatever this person's home screen is
    if (isDev()) { ui.view = "devboard"; if (!ui.devGame && DB.games.length) ui.devGame = DB.games[0].id; }
    else if (isAssetManager() && !isNoteTaker()) { ui.view = "assets"; }
    else { ui.view = "notes"; ui.tabId = firstTabId(); }
    document.body.classList.add("viewing-as");
    render();
    renderViewAsBar();
    // show them their recap pop-up too (that's a big part of "their POV")
    if (isNoteTaker() && !isAdmin()) { try { showProducerRecap(); } catch (e) {} }
  }
  function exitViewAs() {
    if (!_viewAs) return;
    me = _realMe; _realMe = null; _viewAs = null;
    document.body.classList.remove("viewing-as");
    ui.view = "settings";
    render();
    renderViewAsBar();
  }
  function renderViewAsBar() {
    let bar = $("#viewas-bar");
    if (!_viewAs) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = el('<div id="viewas-bar" class="viewas-bar"></div>');
      document.body.appendChild(bar);
    }
    bar.innerHTML = "";
    bar.appendChild(el('<span class="viewas-eye">👁</span>'));
    bar.appendChild(el('<span class="viewas-txt">Viewing <b>' + esc(_viewAs.name) + '</b>’s account · read-only — nothing saves except clearing their notifications (✕ Dismiss)</span>'));
    const x = el('<button type="button" class="viewas-exit">Exit ✕</button>');
    x.onclick = exitViewAs;
    bar.appendChild(x);
  }

  function enterApp() {
    hideSplash();
    $("#login-screen").classList.add("hidden");
    $("#app").classList.remove("hidden");
    // the Test account always starts as Game Producer — no need to click it each login
    // (still switchable with the top buttons; session-only, never touches the real profile)
    if (me && me.name && me.name.toLowerCase() === "test" && !_roleOverride) {
      me.roles = ["note_taker"]; me.role = "note_taker"; _roleOverride = true;
    }
    applyRoleUI();

    // default landing view per role(s) — admins land on the Command Center
    if (isAdmin()) { ui.view = "command"; }
    else if (isNoteTaker()) { ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); }
    else if (isDev()) { ui.view = "devboard"; if (!ui.devGame && DB.games.length) ui.devGame = DB.games[0].id; }
    else if (isAssetManager()) { ui.view = "assets"; }
    else { ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); }

    // A deep link (shared in Discord, etc.) overrides the default landing spot so the teammate
    // lands right on the assignment — a tab, a view like Image Generation, or a specific note.
    applyDeepLink();

    render();
    openDeepNoteIfAny();
    clearDeepHash();
    // auto-pop the recap for game producers — but at most ONCE AN HOUR (logging in twice quickly
    // won't spam it). It's also always available from the 👋 Recap button up top.
    if (isNoteTaker() && !isAdmin()) {
      DB.settings.recapAutoAt = DB.settings.recapAutoAt || {};
      const last = DB.settings.recapAutoAt[me.id] || 0;
      if (Date.now() - last > 3600000) {
        DB.settings.recapAutoAt[me.id] = Date.now(); Store.save(DB);
        showProducerRecap();
      }
    }
  }

  /* =====================================================================
     DEEP LINKS — clickable URLs you can paste in Discord that jump a
     teammate straight to a tab, a view (e.g. Image Generation), or a note.
     Hash-based (#go=urgent / #tab=<id> / #note=<id>) so it works on the
     static site with no server routing.
     ===================================================================== */
  // friendly slugs people might share → the real ui.view name
  const LINK_VIEW_ALIAS = {
    urgent: "urgent", urgenttask: "urgent", notes: "notes", note: "notes",
    imagegen: "imagegen", image: "imagegen", imagegeneration: "imagegen",
    assets: "assets", assetmanager: "assets", whiteboard: "whiteboard",
    promptfeed: "promptfeed", prompts: "promptfeed", acquire: "acquire",
    testing: "testing", teamtesting: "testing", worklog: "worklog", submittime: "worklog",
    devboard: "devboard", leaderboard: "leaderboard", rejections: "rejections",
    notifications: "rejections", history: "history", dashboard: "dashboard",
    command: "command", settings: "settings"
  };
  function deepLinkBase() { return location.origin + location.pathname; }
  function deepLinkFor(target) {
    let h = "";
    if (target.noteId) h = "note=" + encodeURIComponent(target.noteId);
    else if (target.tabId) h = "tab=" + encodeURIComponent(target.tabId);
    else if (target.view) { h = "go=" + encodeURIComponent(target.view); if (target.amTab) h += "&am=" + encodeURIComponent(target.amTab); }
    return deepLinkBase() + "#" + h;
  }
  function parseHashTarget() {
    const raw = (location.hash || "").replace(/^#/, "").trim();
    if (!raw) return null;
    const params = {};
    raw.split("&").forEach(function (kv) { const i = kv.indexOf("="); if (i > 0) params[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    if (params.note) return { noteId: params.note };
    if (params.tab) return { tabId: params.tab };
    if (params.go) { const v = LINK_VIEW_ALIAS[params.go.toLowerCase().replace(/[^a-z]/g, "")]; return v ? { view: v, amTab: params.am } : null; }
    return null;
  }
  // read the hash and point ui at the right place (called on load + on hashchange). Returns true if it navigated.
  function applyDeepLink() {
    const t = parseHashTarget();
    if (!t) return false;
    if (t.noteId) {
      const n = noteById(t.noteId);
      if (!n) { toast("That note isn’t here anymore."); return false; }
      ui.view = "notes"; ui.tabId = n.tabId; ui._openNoteOnLoad = n.id;
    } else if (t.tabId) {
      const tab = DB.tabs.find(function (x) { return x.id === t.tabId; });
      if (!tab) { toast("That tab isn’t here anymore."); return false; }
      ui.view = "notes"; ui.tabId = tab.id;
    } else if (t.view) {
      // don't strand someone on a tab their role can't open
      const navId = "nav-" + t.view;
      if (document.getElementById(navId) && !canSeeTab(navId)) { toast("You don’t have access to that tab."); return false; }
      ui.view = t.view;
      if (t.amTab) ui.amTab = t.amTab;
      if (t.view === "notes" && !ui.tabId) ui.tabId = firstTabId();
      if (t.view === "devboard" && !ui.devGame && DB.games.length) ui.devGame = DB.games[0].id;
    }
    return true;
  }
  function openDeepNoteIfAny() {
    if (!ui._openNoteOnLoad) return;
    const nid = ui._openNoteOnLoad; ui._openNoteOnLoad = null;
    setTimeout(function () { if (noteById(nid)) openDetail(nid); }, 60);
  }
  function clearDeepHash() { try { history.replaceState(null, "", deepLinkBase()); } catch (e) { try { location.hash = ""; } catch (e2) {} } }
  // what link does the page you're on right now produce?
  function currentDeepTarget() {
    if (ui.view === "notes" && ui.tabId) return { tabId: ui.tabId };
    const t = { view: ui.view };
    if (ui.view === "assets" && ui.amTab) t.amTab = ui.amTab;
    return t;
  }
  function copyLink(url, what) {
    const done = function () { toast("🔗 Link copied" + (what ? " — " + what : "") + ". Paste it in Discord."); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(url).then(done, function () { promptCopyLink(url); }); return; }
    } catch (e) {}
    promptCopyLink(url);
  }
  function promptCopyLink(url) { try { window.prompt("Copy this link (Ctrl/Cmd+C), then paste it in Discord:", url); } catch (e) { uiAlert(url); } }
  // navigate live if a link is opened while the app is already running in this tab
  window.addEventListener("hashchange", function () {
    if (!me || $("#app").classList.contains("hidden")) return;
    if (applyDeepLink()) { render(); openDeepNoteIfAny(); clearDeepHash(); }
  });

  /* =====================================================================
     SIDEBAR
     ===================================================================== */
  function buildTabItem(tab) {
    const active = (ui.view === "notes" && ui.tabId === tab.id) ? " active" : "";
    const item = el(
      '<div class="tab-item' + active + (tab.highlighted ? " tab-highlight" : "") + '" draggable="true">' +
        (tab.highlighted ? '<span class="tab-star">★</span>' : '') +
        '<span class="tab-name">' + esc(tab.name) + '</span>' +
        ((tab.devUserIds && tab.devUserIds.length) ? '<span class="tab-shared" title="Shared with ' + tab.devUserIds.length + ' developer(s)">👁</span>' : '') +
        '<span class="tab-actions">' +
          '<button class="tab-mini-btn" data-act="edit" title="Edit">✎</button>' +
          (isAdmin() ? '<button class="tab-mini-btn" data-act="delete" title="Delete">🗑</button>' : '') +
        '</span>' +
      '</div>'
    );
    item.onclick = function (e) {
      const act = e.target.dataset.act;
      if (act === "edit") return editTab(tab);
      if (act === "delete") return deleteTab(tab);
      ui.view = "notes"; ui.tabId = tab.id; render();
    };
    item.oncontextmenu = function (e) {
      e.preventDefault();
      const items = [
        { label: "Open", onClick: function () { ui.view = "notes"; ui.tabId = tab.id; render(); } },
        { label: "🔗 Copy link to this tab", onClick: function () { copyLink(deepLinkFor({ tabId: tab.id }), "opens “" + tab.name + "”"); } },
        { label: "✎ Edit — rename / assign game", onClick: function () { editTab(tab); } },
        { label: tab.highlighted ? "☆ Remove highlight" : "⭐ Highlight this tab", onClick: function () { tab.highlighted = !tab.highlighted; Store.save(DB); render(); } }
      ];
      if (isAdmin()) items.push({ label: "👁 Show to developer…", onClick: function () { openDevShareDialog(tab); } });
      // Deleting a tab also deletes EVERYONE'S notes in it — admins only.
      if (isAdmin()) items.push({ label: "Delete", danger: true, onClick: function () { deleteTab(tab); } });
      showContextMenu(e.clientX, e.clientY, items);
    };
    // drag up/down to reorder freely
    item.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", tab.id); e.dataTransfer.effectAllowed = "move"; item.classList.add("dragging"); });
    item.addEventListener("dragend", function () { item.classList.remove("dragging", "drop-before", "drop-after"); });
    item.addEventListener("dragover", function (e) {
      e.preventDefault();
      const rect = item.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      item.classList.toggle("drop-before", before);
      item.classList.toggle("drop-after", !before);
    });
    item.addEventListener("dragleave", function () { item.classList.remove("drop-before", "drop-after"); });
    item.addEventListener("drop", function (e) {
      e.preventDefault();
      const draggedId = e.dataTransfer.getData("text/plain");
      const rect = item.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      item.classList.remove("drop-before", "drop-after");
      reorderTabs(draggedId, tab.id, before);
    });
    return item;
  }
  function reorderTabs(draggedId, targetId, before) {
    if (draggedId === targetId) return;
    const dragged = DB.tabs.find(function (t) { return t.id === draggedId; });
    if (!dragged) return;
    const list = DB.tabs.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    const di = list.findIndex(function (t) { return t.id === draggedId; });
    if (di >= 0) list.splice(di, 1);
    let ti = list.findIndex(function (t) { return t.id === targetId; });
    if (ti < 0) return;
    const insertAt = before ? ti : ti + 1;
    const prev = list[insertAt - 1], next = list[insertAt];
    if (!prev) dragged.order = (next.order || 0) - 1;
    else if (!next) dragged.order = (prev.order || 0) + 1;
    else dragged.order = ((prev.order || 0) + (next.order || 0)) / 2;
    Store.save(DB); render();
  }

  // tag teammates on a post — they'll see it in their Rejected feed under "Tagged you"
  function openMentionDialog(n) {
    const people = DB.profiles.slice().sort(function (a, b) { return (a.name || "").localeCompare(b.name || ""); });
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Tag teammates</strong></div>'));
    card.appendChild(el('<p class="prompt-label">They’ll get this post in their <b>Rejected</b> feed (“Tagged you”). Great for sending an asset manager a layout to turn into an ad.</p>'));
    const picked = {};
    (n.mentions || []).forEach(function (nm) { picked[nm] = true; });
    const listEl = el('<div class="dev-share-list"></div>');
    people.forEach(function (p) {
      if (p.name === me.name) return; // no tagging yourself
      const roles = (p.roles || []).map(roleLabel).join(", ");
      const row = el('<label class="dev-share-row"><input type="checkbox"' + (picked[p.name] ? " checked" : "") + ' /> <span class="user-dot" style="background:' + (p.color || "#5b8cff") + '"></span> <span>' + esc(p.name) + (roles ? ' <span class="muted-small">(' + esc(roles) + ")</span>" : "") + "</span></label>");
      row.querySelector("input").onchange = function (e) { picked[p.name] = e.target.checked; };
      listEl.appendChild(row);
    });
    card.appendChild(listEl);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Save tags</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    ok.onclick = function () {
      n.mentions = Object.keys(picked).filter(function (nm) { return picked[nm]; });
      Store.save(DB); close(); render();
    };
  }

  // pick exactly which developers can see a note tab (read-only)
  function openDevShareDialog(tab) {
    const devs = DB.profiles.filter(function (p) { return (p.roles || [p.role]).indexOf("developer") >= 0; });
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Show “' + esc(tab.name) + '” to…</strong></div>'));
    if (!devs.length) {
      card.appendChild(el('<p class="hint" style="margin:8px 0 0">No one has the Developer role yet. Add it in Settings first.</p>'));
    } else {
      card.appendChild(el('<p class="prompt-label">Pick which developers can view this tab (read-only).</p>'));
    }
    const picked = {};
    (tab.devUserIds || []).forEach(function (id) { picked[id] = true; });
    const listEl = el('<div class="dev-share-list"></div>');
    devs.forEach(function (p) {
      const row = el('<label class="dev-share-row"><input type="checkbox"' + (picked[p.id] ? " checked" : "") + ' /> <span class="user-dot" style="background:' + (p.color || "#5b8cff") + '"></span> <span>' + esc(p.name) + "</span></label>");
      row.querySelector("input").onchange = function (e) { picked[p.id] = e.target.checked; };
      listEl.appendChild(row);
    });
    card.appendChild(listEl);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Save</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    ok.onclick = function () {
      tab.devUserIds = Object.keys(picked).filter(function (id) { return picked[id]; });
      tab.devVisible = tab.devUserIds.length > 0;
      Store.save(DB); close(); render();
    };
  }

  function addGame() {
    uiPrompt({ title: "New game", placeholder: "e.g. FPS", okLabel: "Add" }, function (v) {
      v = (v || "").trim(); if (!v) return;
      const g = makeGame(v); DB.games.push(g); logActivity("game_added", "Added game " + esc(v), { entity: "game", entityId: g.id }); Store.save(DB); render();
    });
  }
  function renameGame(g) {
    uiPrompt({ title: "Rename game", value: g.name, okLabel: "Save" }, function (v) {
      v = (v || "").trim(); if (!v) return;
      g.name = v; Store.save(DB); render();
    });
  }
  function deleteGame(g) {
    uiConfirm('Delete game "' + g.name + '"? Its tabs become Unassigned (notes are kept).', function () {
      DB.tabs.forEach(function (t) { if (t.gameId === g.id) t.gameId = null; });
      DB.games = DB.games.filter(function (x) { return x.id !== g.id; });
      if (ui.devGame === g.id) ui.devGame = "";
      // remove this game's id from every developer it was assigned to, so counts don't get stuck on dead games
      DB.profiles.forEach(function (p) {
        if ((p.gameIds || []).indexOf(g.id) >= 0) {
          p.gameIds = p.gameIds.filter(function (id) { return id !== g.id; });
          sb.from("profiles").update({ game_ids: p.gameIds }).eq("id", p.id);
        }
      });
      // also drop it from the saved dev-game order
      if (DB.settings.devGameOrder) DB.settings.devGameOrder = DB.settings.devGameOrder.filter(function (id) { return id !== g.id; });
      Store.save(DB); render();
    }, { title: "Delete game", okLabel: "Delete", danger: true });
  }

  function renderSidebar() {
    const list = $("#tab-list");
    const titleEl = $("#tabs-section-title");
    list.innerHTML = "";

    // DEVELOPER: tab list becomes the Games navigation
    if (isDev()) {
      titleEl.textContent = "Games";
      $("#add-tab-btn").classList.add("hidden");
      const mine = visibleGames();
      if (ui.devGame && !mine.find(function (g) { return g.id === ui.devGame; })) ui.devGame = "";
      if (!ui.devGame && mine.length) ui.devGame = mine[0].id; // default to first assigned game
      if (!mine.length) list.appendChild(el('<div class="empty-state" style="padding:18px;font-size:12px">No games assigned yet — ask your admin.</div>'));
      mine.forEach(function (g) {
        const item = el('<div class="tab-item' + (ui.devGame === g.id && ui.view === "devboard" ? " active" : "") + '"><span class="tab-name">' + esc(g.name) + '</span></div>');
        item.onclick = function () { ui.devGame = g.id; ui.view = "devboard"; render(); };
        list.appendChild(item);
      });
      // note tabs an admin shared specifically with THIS developer
      const shared = DB.tabs.filter(function (t) { return (t.devUserIds || []).indexOf(me.id) >= 0; });
      if (shared.length) {
        list.appendChild(el('<div class="game-header">Shared Notes</div>'));
        shared.forEach(function (tab) {
          const active = (ui.view === "notes" && ui.tabId === tab.id) ? " active" : "";
          const it = el('<div class="tab-item' + active + '"><span class="tab-name">📄 ' + esc(tab.name) + "</span></div>");
          it.onclick = function () { ui.view = "notes"; ui.tabId = tab.id; render(); };
          list.appendChild(it);
        });
      }
      return;
    }

    // NOTE TAKER / ADMIN: flat, freely re-orderable list (games still tracked internally
    // for the dev board, but no sectioning/labels on the sidebar — drag to arrange)
    titleEl.textContent = "Note Tabs";
    $("#add-tab-btn").classList.remove("hidden");
    if (!DB.tabs.length) {
      list.appendChild(el('<div class="empty-state" style="padding:20px;font-size:12px">No tabs yet. Click ＋.</div>'));
      return;
    }
    DB.tabs.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
      .forEach(function (tab) { list.appendChild(buildTabItem(tab)); });
  }
  function tabDialog(existing) {
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>' + (existing ? "Edit tab" : "New tab") + "</strong></div>"));

    // 1) tab name first
    card.appendChild(el('<p class="prompt-label">Tab name</p>'));
    const nameInput = el('<input class="prompt-input" type="text" placeholder="e.g. 6/24 FPS Notes" />');
    nameInput.value = existing ? existing.name : "";
    card.appendChild(nameInput);

    // 2) which game — buttons (admin establishes the few games)
    card.appendChild(el('<p class="prompt-label" style="margin-top:14px">Which game is this for?</p>'));
    const gameToggle = el('<div class="cat-toggle game-toggle"></div>');
    card.appendChild(gameToggle);
    // "" = Nothing (a general tab, e.g. notes about the app itself)
    let selectedGame = existing ? (existing.gameId || "") : (DB.games[0] ? DB.games[0].id : "");
    function renderGameToggle() {
      gameToggle.innerHTML = "";
      const none = el('<button type="button" class="cat-btn game-btn' + (selectedGame === "" ? " active" : "") + '">🗒️ Nothing (general)</button>');
      none.onclick = function () { selectedGame = ""; renderGameToggle(); };
      gameToggle.appendChild(none);
      DB.games.forEach(function (g) {
        const b = el('<button type="button" class="cat-btn game-btn' + (selectedGame === g.id ? " active" : "") + '">' + esc(g.name) + "</button>");
        b.onclick = function () { selectedGame = g.id; renderGameToggle(); };
        gameToggle.appendChild(b);
      });
    }
    renderGameToggle();

    // 3) optional recap from a previous tab (new tabs only)
    let recapSel = null;
    if (!existing && DB.tabs.length) {
      card.appendChild(el('<p class="prompt-label" style="margin-top:14px">📋 Recap from a previous tab? <span class="muted-small">(pulls a quick “what to test” list you can simplify)</span></p>'));
      recapSel = el('<select class="ui-select"></select>');
      recapSel.appendChild(el('<option value="">No recap</option>'));
      DB.tabs.slice().sort(function (a, b) { return (b.order || 0) - (a.order || 0); }).forEach(function (t) { const o = el("<option></option>"); o.value = t.id; o.textContent = t.name; recapSel.appendChild(o); });
      card.appendChild(recapSel);
    }

    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">' + (existing ? "Save" : "Create") + "</button>");
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    function submit() {
      const name = nameInput.value.trim();
      if (!name) return;
      const gid = selectedGame || null; // null = general / "Nothing"
      if (existing) { existing.name = name; existing.gameId = gid; }
      else {
        const tab = makeTab(name, gid); DB.tabs.push(tab); ui.view = "notes"; ui.tabId = tab.id;
        tabCreators()[tab.id] = { name: me.name, at: Date.now() }; // who made it (settings blob, no DB column)
        if (recapSel && recapSel.value) {
          const srcNotes = DB.notes.filter(function (n) { return n.tabId === recapSel.value; }).sort(function (a, b) { return a.createdAt - b.createdAt; });
          tabRecaps()[tab.id] = { from: recapSel.value, items: srcNotes.slice(0, 20).map(function (n) { return { id: uid(), text: simplifyNote(n.text) || "(note)", done: false, src: n.id }; }) };
        }
      }
      close(); Store.save(DB); render();
    }
    ok.onclick = submit;
    nameInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    setTimeout(function () { nameInput.focus(); nameInput.select(); }, 0);
  }
  function addTab() { tabDialog(null); }
  function editTab(tab) { tabDialog(tab); }
  function deleteTab(tab) {
    if (!isAdmin()) return uiAlert("Only an admin can delete a whole tab (it would remove everyone’s notes in it)."); // safety: producers can't wipe a tab
    const count = DB.notes.filter(function (n) { return n.tabId === tab.id; }).length;
    uiConfirm('Delete "' + tab.name + '" and its ' + count + ' note(s)? This cannot be undone.', function () {
      DB.tabs = DB.tabs.filter(function (t) { return t.id !== tab.id; });
      DB.notes = DB.notes.filter(function (n) { return n.tabId !== tab.id; });
      if (ui.tabId === tab.id) ui.tabId = firstTabId();
      Store.save(DB); render();
    }, { title: "Delete tab", okLabel: "Delete", danger: true });
  }

  /* =====================================================================
     NOTES VIEW (note taker + admin)
     ===================================================================== */
  // notes sort: manual drag order (asc). On the ADMIN view, settled-approved notes still
  // group to the bottom so the review queue stays on top; within each group, manual order wins.
  function noteComparator(a, b) {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1; // pinned float to the top
    // for admins, DONE notes (approved + rejected) sink to the bottom right away so the active
    // stuff to act on (pending / needs-changes) stays up top — no delayed teleport
    const done = function (n) { return isAdmin() && (n.status === "approved" || n.status === "rejected") ? 1 : 0; };
    const aDown = done(a), bDown = done(b);
    if (aDown !== bDown) return aDown - bDown;
    return (a.order || 0) - (b.order || 0);
  }
  function notesSortedForTab(tabId) {
    return DB.notes
      .filter(function (n) { return n.tabId === tabId && n.kind !== "image_gen"; })
      .sort(noteComparator);
  }
  function reorderNotes(draggedId, targetId, before) {
    if (draggedId === targetId) return;
    const dragged = noteById(draggedId), target = noteById(targetId);
    if (!dragged || !target || dragged.tabId !== target.tabId) return;
    const list = notesSortedForTab(target.tabId);
    const di = list.findIndex(function (n) { return n.id === draggedId; });
    if (di >= 0) list.splice(di, 1);
    let ti = list.findIndex(function (n) { return n.id === targetId; });
    if (ti < 0) return;
    const insertAt = before ? ti : ti + 1;
    const prev = list[insertAt - 1], next = list[insertAt];
    if (!prev) dragged.order = (next.order || 0) - 1;
    else if (!next) dragged.order = (prev.order || 0) + 1;
    else dragged.order = ((prev.order || 0) + (next.order || 0)) / 2;
    Store.save(DB); render();
  }

  function renderNotes() {
    const c = $("#view-container");
    const tab = DB.tabs.find(function (t) { return t.id === ui.tabId; });
    if (!tab) {
      $("#view-title").textContent = "Notes";
      c.innerHTML = '<div class="empty-state">No tab selected. Create one with ＋ on the left.</div>';
      return;
    }
    $("#view-title").textContent = tab.name;
    // hover the tab name up top to see who created it (instant custom tooltip, not the slow native one)
    const _creator = tabCreators()[tab.id];
    if (_creator && _creator.name) $("#view-title").setAttribute("data-tip", "Created by " + _creator.name + (_creator.at ? " · " + fmtDate(_creator.at) : ""));
    else $("#view-title").removeAttribute("data-tip");
    c.innerHTML = "";
    // developers get a read-only view of tabs an admin shared with them
    const canWrite = isNoteTaker() || isAdmin();
    if (isDev() && (tab.devUserIds || []).indexOf(me.id) < 0) { c.innerHTML = '<div class="empty-state">This tab isn’t shared with you.</div>'; return; }
    if (canWrite) c.appendChild(buildComposer(tab));
    else c.appendChild(el('<p class="hint" style="margin-top:0">👁 Read-only — shared with developers by the admin.</p>'));

    if (tabRecap(tab.id)) c.appendChild(buildRecapPanel(tab));

    // every note (incl. rejected & needs-changes) stays in the list so the reason is visible
    const notes = clusterChains(notesSortedForTab(tab.id));

    const listEl = el('<div class="notes-list"></div>');
    if (!notes.length) listEl.appendChild(el('<div class="empty-state">No notes yet.</div>'));
    let _i = 0;
    while (_i < notes.length) {
      const cid = noteChainId(notes[_i]);
      // a run of 2+ chained notes → one connected block (stacked + linked, stays together in a column)
      if (cid && notes[_i + 1] && noteChainId(notes[_i + 1]) === cid) {
        const group = el('<div class="chain-group"></div>');
        while (_i < notes.length && noteChainId(notes[_i]) === cid) {
          group.appendChild(buildNoteCard(notes[_i], { draggable: canWrite }));
          if (_i + 1 < notes.length && noteChainId(notes[_i + 1]) === cid) group.appendChild(el('<div class="chain-link"><span>🔗</span></div>'));
          _i++;
        }
        listEl.appendChild(group);
      } else {
        listEl.appendChild(buildNoteCard(notes[_i], { draggable: canWrite }));
        _i++;
      }
    }
    c.appendChild(listEl);
  }
  // a "what to test" recap pulled from a previous tab, shown at the top of a new tab
  function buildRecapPanel(tab) {
    const rec = tabRecap(tab.id);
    const canWrite = isNoteTaker() || isAdmin();
    const wrap = el('<div class="recap-panel"></div>');
    const head = el('<div class="recap-panel-head"><span class="recap-panel-title">📋 Recap — what to test from <b>' + esc(tabName(rec.from)) + "</b></span></div>");
    const goSrc = el('<button class="ghost-btn" type="button" style="padding:3px 10px;font-size:12px">Open ↗</button>');
    goSrc.onclick = function () { ui.tabId = rec.from; render(); };
    head.appendChild(goSrc);
    if (canWrite) { const dz = el('<button class="icon-btn" type="button" title="Remove recap">✕</button>'); dz.onclick = function () { delete tabRecaps()[tab.id]; Store.save(DB); render(); }; head.appendChild(dz); }
    wrap.appendChild(head);
    const list = el('<div class="recap-items"></div>');
    if (!rec.items.length) list.appendChild(el('<div class="recap-empty">No recap lines.</div>'));
    rec.items.forEach(function (it) {
      const row = el('<div class="recap-item' + (it.done ? " done" : "") + '"></div>');
      const chk = el('<button class="recap-chk' + (it.done ? " on" : "") + '" type="button">' + (it.done ? "✓" : "") + "</button>");
      chk.onclick = function () { it.done = !it.done; Store.save(DB); render(); };
      row.appendChild(chk);
      const txt = el('<span class="recap-item-text"></span>'); txt.textContent = it.text;
      if (canWrite) { txt.title = "Click to edit"; txt.onclick = function () { editRecapItem(it, txt); }; }
      row.appendChild(txt);
      if (canWrite) { const rm = el('<button class="recap-item-rm" type="button" title="Remove">✕</button>'); rm.onclick = function () { rec.items = rec.items.filter(function (x) { return x.id !== it.id; }); Store.save(DB); render(); }; row.appendChild(rm); }
      list.appendChild(row);
    });
    wrap.appendChild(list);
    if (canWrite) {
      const add = el('<button class="ghost-btn recap-add" type="button">+ Add a line</button>');
      add.onclick = function () { rec.items.push({ id: uid(), text: "test ", done: false }); Store.save(DB); render(); };
      wrap.appendChild(add);
    }
    return wrap;
  }
  function editRecapItem(it, txtEl) {
    const inp = el('<input class="text-input recap-edit" type="text" />'); inp.value = it.text;
    txtEl.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    function commit() { if (done) return; done = true; it.text = inp.value.trim() || it.text; Store.save(DB); render(); }
    inp.addEventListener("blur", commit);
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); inp.blur(); } });
  }

  /* =====================================================================
     IMAGE GENERATION — a second feed for AI-generated images
     ===================================================================== */
  // Image Generation = reviewable image posts (kind="image_gen"), shown as a clean
  // grid on a graph-paper canvas. Each card has an author + caption + tags and goes
  // through the same approve / needs-changes / reject flow as notes.
  const IG_TAB = { id: null, name: "Image Generation" };
  let _igComposer = null; // so a paste anywhere on this view drops into the composer
  function renderImageGen() {
    $("#view-title").textContent = "🎨 Image Generation";
    const c = $("#view-container"); c.innerHTML = "";
    _igComposer = null;

    if (isNoteTaker() || isAdmin() || isAssetManager()) {
      c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Post an AI-generated image — paste it (Ctrl+V) and write what it’s for (e.g. “thumbnail for zombie game”). The admin reviews it just like a note: approve, needs changes, or reject. You\'ll see the feedback in <strong>Rejected</strong>.</p>'));
      const composer = buildComposer(IG_TAB, { kind: "image_gen" });
      _igComposer = composer;
      c.appendChild(composer);
    } else {
      c.appendChild(el('<p class="hint" style="margin-top:0">Generated images from the team.</p>'));
    }

    const board = el('<div class="ig-board"></div>');
    const grid = el('<div class="ig-grid"></div>');
    let posts = DB.notes.filter(function (n) { return n.kind === "image_gen"; });
    posts.sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.createdAt - a.createdAt; });
    if (!posts.length) {
      board.appendChild(el('<div class="wb-empty"><span class="wb-empty-big">🎨</span>No image posts yet — paste a generated image above to start.</div>'));
    } else {
      posts.forEach(function (n) { grid.appendChild(buildNoteCard(n, { adminDelete: true })); });
      board.appendChild(grid);
    }
    c.appendChild(board);
  }

  /* =====================================================================
     WHITEBOARD — a true Miro-style infinite canvas: pan, zoom, drop anywhere
     ===================================================================== */
  // each game has its own board; "general" is the no-game board
  function wbBoards() { DB.settings.whiteboards = DB.settings.whiteboards || {}; return DB.settings.whiteboards; }
  function wbCurrentKey() {
    const games = visibleGames(); // devs only get the games they're assigned to
    if (!ui.wbGame || (ui.wbGame !== "general" && !games.find(function (g) { return g.id === ui.wbGame; }))) {
      ui.wbGame = games.length ? games[0].id : "general";
    }
    return ui.wbGame;
  }
  function wbData() {
    const boards = wbBoards();
    const key = wbCurrentKey();
    boards[key] = boards[key] || { items: [] };
    if (!boards[key].items) boards[key].items = [];
    return boards[key];
  }
  function persistWB() { Store.save(DB); }
  const _wbView = { panX: 60, panY: 60, zoom: 1 };
  let _wbBoardEl = null, _wbWrapEl = null;
  // per-session undo stack (snapshots of the current board's items)
  let _wbUndo = [];
  function wbPushUndo() { try { _wbUndo.push(JSON.stringify(wbData().items)); if (_wbUndo.length > 80) _wbUndo.shift(); } catch (e) {} }
  function wbUndo() {
    if (!_wbUndo.length) return;
    const prev = _wbUndo.pop();
    try { wbData().items = JSON.parse(prev); } catch (e) { return; }
    persistWB(); renderWhiteboard();
  }
  function applyWBTransform() {
    if (_wbBoardEl) _wbBoardEl.style.transform = "translate(" + _wbView.panX + "px," + _wbView.panY + "px) scale(" + _wbView.zoom + ")";
    if (_wbWrapEl) {
      const g = 28 * _wbView.zoom; // grid moves & scales with the canvas
      _wbWrapEl.style.backgroundSize = g + "px " + g + "px";
      _wbWrapEl.style.backgroundPosition = _wbView.panX + "px " + _wbView.panY + "px";
    }
    const z = $("#wb-zoom"); if (z) z.textContent = Math.round(_wbView.zoom * 100) + "%";
  }
  function wbViewCenterWorld() {
    const rect = _wbWrapEl.getBoundingClientRect();
    return { x: (rect.width / 2 - _wbView.panX) / _wbView.zoom, y: (rect.height / 2 - _wbView.panY) / _wbView.zoom };
  }
  function wbAddImage(dataURL) {
    const wb = wbData();
    wbPushUndo();
    const ctr = _wbWrapEl ? wbViewCenterWorld() : { x: 100, y: 100 };
    const item = { id: uid(), type: "image", x: ctr.x - 120, y: ctr.y - 90, src: dataURL, by: me.name, byColor: me.color };
    wb.items.push(item); logActivity("whiteboard_added", "Added a picture to a whiteboard" + (ui.wbGame ? " (" + gameName(ui.wbGame) + ")" : ""), { entity: "whiteboard", entityId: item.id }); renderWhiteboard();
    uploadAMImage(dataURL).then(function (url) { item.src = url; persistWB(); }).catch(function (e) { console.error("whiteboard upload failed", e); });
  }
  function wbAddText() {
    const wb = wbData();
    wbPushUndo();
    const ctr = _wbWrapEl ? wbViewCenterWorld() : { x: 100, y: 100 };
    wb.items.push({ id: uid(), type: "text", x: ctr.x - 60, y: ctr.y - 20, text: "New label", fontSize: 16 });
    persistWB(); renderWhiteboard();
  }
  function wbMakeDraggable(handleEl, elm, item) {
    handleEl.addEventListener("pointerdown", function (e) {
      if (e.target.closest(".wb-remove") || e.target.closest(".wb-resize")) return;
      e.stopPropagation(); // don't pan the board while moving an item
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, ox = item.x || 0, oy = item.y || 0;
      let moved = false;
      try { handleEl.setPointerCapture(e.pointerId); } catch (er) {}
      elm.classList.add("wb-dragging");
      function mv(ev) {
        if (!moved) { moved = true; wbPushUndo(); } // snapshot on first real move
        item.x = ox + (ev.clientX - sx) / _wbView.zoom; item.y = oy + (ev.clientY - sy) / _wbView.zoom;
        elm.style.left = item.x + "px"; elm.style.top = item.y + "px";
      }
      function up() { elm.classList.remove("wb-dragging"); handleEl.removeEventListener("pointermove", mv); handleEl.removeEventListener("pointerup", up); if (moved) persistWB(); }
      handleEl.addEventListener("pointermove", mv);
      handleEl.addEventListener("pointerup", up);
    });
  }
  // drag the corner handle to resize: image → width (aspect kept), text → font size
  function wbMakeResizable(handle, elm, item) {
    handle.addEventListener("pointerdown", function (e) {
      e.stopPropagation(); e.preventDefault();
      const sx = e.clientX;
      let started = false;
      try { handle.setPointerCapture(e.pointerId); } catch (er) {}
      const isImg = item.type === "image";
      const img = isImg ? elm.querySelector("img") : null;
      const startW = isImg ? (item.w || img.offsetWidth) : (item.w || elm.offsetWidth);
      function mv(ev) {
        if (!started) { started = true; wbPushUndo(); }
        const d = (ev.clientX - sx) / _wbView.zoom;
        if (isImg) { item.w = Math.max(40, startW + d); img.style.width = item.w + "px"; }
        else { item.w = Math.max(80, startW + d); elm.style.width = item.w + "px"; elm.style.maxWidth = "none"; } // text grows wider, not downward
      }
      function up() { handle.removeEventListener("pointermove", mv); handle.removeEventListener("pointerup", up); if (started) persistWB(); }
      handle.addEventListener("pointermove", mv);
      handle.addEventListener("pointerup", up);
    });
  }
  function renderWhiteboard() {
    $("#view-title").textContent = "🖼️ Whiteboard";
    const c = $("#view-container"); c.innerHTML = "";

    // one-time migration: old single board → current game's board
    const legacy = DB.settings.whiteboard;
    if (legacy && legacy.items && legacy.items.length) {
      const cur = wbData();
      cur.items = cur.items.concat(legacy.items);
      DB.settings.whiteboard = { items: [] };
      persistWB();
    }

    // game picker — each game has its own canvas (devs only see their assigned games)
    const games = visibleGames();
    const picker = el('<div class="wb-games"></div>');
    function gameBtn(key, label) {
      const b = el('<button type="button" class="wb-game-btn' + (wbCurrentKey() === key ? " on" : "") + '">' + esc(label) + "</button>");
      b.onclick = function () { if (ui.wbGame === key) return; ui.wbGame = key; _wbUndo = []; _wbView.panX = 60; _wbView.panY = 60; _wbView.zoom = 1; renderWhiteboard(); };
      return b;
    }
    games.forEach(function (g) { picker.appendChild(gameBtn(g.id, g.name)); });
    picker.appendChild(gameBtn("general", "General"));
    c.appendChild(picker);

    const wb = wbData();

    const bar = el('<div class="wb-bar"></div>');
    bar.appendChild(el('<span class="hint" style="margin:0">Paste (Ctrl+V) or drop images anywhere · drag the empty space to pan · scroll to zoom.</span>'));
    const spacer = el('<span style="flex:1"></span>'); bar.appendChild(spacer);
    bar.appendChild(el('<span id="wb-zoom" class="wb-zoom">100%</span>'));
    const zoomOut = el('<button class="ghost-btn" type="button" title="Zoom out">－</button>'); zoomOut.onclick = function () { wbZoomBy(1 / 1.2); };
    const zoomIn = el('<button class="ghost-btn" type="button" title="Zoom in">＋</button>'); zoomIn.onclick = function () { wbZoomBy(1.2); };
    const reset = el('<button class="ghost-btn" type="button" title="Reset view">Reset</button>'); reset.onclick = function () { _wbView.panX = 60; _wbView.panY = 60; _wbView.zoom = 1; applyWBTransform(); };
    const addText = el('<button class="ghost-btn" type="button">＋ Text</button>'); addText.onclick = wbAddText;
    bar.appendChild(zoomOut); bar.appendChild(zoomIn); bar.appendChild(reset); bar.appendChild(addText);
    c.appendChild(bar);

    const wrap = el('<div class="wb-wrap wb-infinite"></div>'); _wbWrapEl = wrap;
    const board = el('<div class="wb-board"></div>'); _wbBoardEl = board;

    wb.items.forEach(function (item) {
      let elm, dragHandle;
      if (item.type === "image") {
        elm = el('<div class="wb-item wb-image"></div>');
        const img = el('<img src="' + esc(item.src) + '" draggable="false" />');
        img.style.width = (item.w || 240) + "px";
        elm.appendChild(img);
        if (item.by) {
          const by = el('<div class="wb-by"><span class="user-dot" style="background:' + (item.byColor || "#5b8cff") + '"></span><span>' + esc(item.by) + "</span></div>");
          elm.appendChild(by);
        }
        dragHandle = elm; // drag the whole image
      } else {
        elm = el('<div class="wb-item wb-text"></div>');
        if (item.w) { elm.style.width = item.w + "px"; elm.style.maxWidth = "none"; }
        // a grip to move it (so the body stays free for typing)
        const grip = el('<span class="wb-move" title="Drag to move">⠿</span>');
        // the text is ALWAYS editable — click to place the caret and type anywhere
        const body = el('<div class="wb-text-body" contenteditable="true" spellcheck="false"></div>');
        body.textContent = item.text || "";
        if (item.fontSize) body.style.fontSize = item.fontSize + "px";
        body.addEventListener("focus", function () { wbPushUndo(); });
        body.addEventListener("input", function () { item.text = body.textContent; });
        body.addEventListener("blur", function () { item.text = body.textContent.trim() || "label"; persistWB(); });
        elm.appendChild(grip); elm.appendChild(body);
        dragHandle = grip; // only the grip moves it
      }
      const rm = el('<button class="wb-remove" type="button" title="Remove">✕</button>');
      rm.onclick = function () { wbPushUndo(); delTomb("wb", item.id); wb.items = wb.items.filter(function (x) { return x.id !== item.id; }); persistWB(); renderWhiteboard(); };
      elm.appendChild(rm);
      const handle = el('<span class="wb-resize" title="Drag to resize"></span>');
      elm.appendChild(handle);
      wbMakeResizable(handle, elm, item);
      elm.style.left = (item.x || 0) + "px"; elm.style.top = (item.y || 0) + "px";
      wbMakeDraggable(dragHandle, elm, item);
      board.appendChild(elm);
    });
    wrap.appendChild(board);

    if (!wb.items.length) wrap.appendChild(el('<div class="wb-empty"><span class="wb-empty-big">🖼️</span>Empty canvas — paste a screenshot (Ctrl+V) or click ＋ Text. Drag to pan, scroll to zoom.</div>'));

    // pan by dragging empty space
    wrap.addEventListener("pointerdown", function (e) {
      if (e.target.closest(".wb-item")) return;
      const sx = e.clientX, sy = e.clientY, opx = _wbView.panX, opy = _wbView.panY;
      try { wrap.setPointerCapture(e.pointerId); } catch (er) {}
      wrap.classList.add("wb-panning");
      function mv(ev) { _wbView.panX = opx + (ev.clientX - sx); _wbView.panY = opy + (ev.clientY - sy); applyWBTransform(); }
      function up() { wrap.classList.remove("wb-panning"); wrap.removeEventListener("pointermove", mv); wrap.removeEventListener("pointerup", up); }
      wrap.addEventListener("pointermove", mv);
      wrap.addEventListener("pointerup", up);
    });
    // zoom toward the cursor
    wrap.addEventListener("wheel", function (e) {
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const worldX = (mx - _wbView.panX) / _wbView.zoom, worldY = (my - _wbView.panY) / _wbView.zoom;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      _wbView.zoom = Math.min(4, Math.max(0.2, _wbView.zoom * factor));
      _wbView.panX = mx - worldX * _wbView.zoom; _wbView.panY = my - worldY * _wbView.zoom;
      applyWBTransform();
    }, { passive: false });
    // drop images anywhere
    wrap.addEventListener("dragover", function (e) { e.preventDefault(); });
    wrap.addEventListener("drop", function (e) { e.preventDefault(); imageFromDrop(e, function (d) { wbAddImage(d); }); });

    c.appendChild(wrap);
    applyWBTransform();
  }
  function wbZoomBy(factor) {
    if (!_wbWrapEl) return;
    const rect = _wbWrapEl.getBoundingClientRect();
    const mx = rect.width / 2, my = rect.height / 2;
    const worldX = (mx - _wbView.panX) / _wbView.zoom, worldY = (my - _wbView.panY) / _wbView.zoom;
    _wbView.zoom = Math.min(4, Math.max(0.2, _wbView.zoom * factor));
    _wbView.panX = mx - worldX * _wbView.zoom; _wbView.panY = my - worldY * _wbView.zoom;
    applyWBTransform();
  }

  /* =====================================================================
     PROMPT FEED — share the exact prompt + what the AI produced, chained
     downward as you refine. A learning resource anyone can reuse.
     ===================================================================== */
  function pfData() { DB.settings.promptFeed = DB.settings.promptFeed || []; return DB.settings.promptFeed; }
  function persistPF() { Store.save(DB); }
  function uploadStepImages(step) {
    (step.images || []).forEach(function (src, i) {
      if (typeof src === "string" && src.indexOf("data:") === 0) {
        uploadAMImage(src).then(function (u) { step.images[i] = u; persistPF(); if (ui.view === "promptfeed") renderPromptFeed(); }).catch(function (e) { console.error("prompt image upload failed", e); });
      }
    });
  }
  // one prompt → result entry composer (used for new chains and follow-up steps)
  function buildStepComposer(submitLabel, onSubmit) {
    const wrap = el('<div class="pf-composer"></div>');
    const promptTa = el('<textarea class="pf-input" rows="2" placeholder="Paste the EXACT prompt you used — e.g. “write me an ad for a zombie game”"></textarea>');
    const holder = el('<div class="img-holder"></div>');
    const fileInput = el('<input type="file" accept="image/*" multiple style="display:none" />');
    const resultTa = el('<textarea class="pf-input pf-result-ta" rows="2" placeholder="The AI result — paste an image above, and/or write the text result (e.g. the ad copy). Optional."></textarea>');
    let images = [];
    function renderThumbs() {
      holder.innerHTML = "";
      images.forEach(function (src, idx) {
        const t = el('<div class="img-thumb"><img src="' + src + '" /><div class="img-thumb-actions"><button class="rm-b" type="button">✕</button></div></div>');
        t.querySelector(".rm-b").onclick = function () { images.splice(idx, 1); renderThumbs(); };
        holder.appendChild(t);
      });
    }
    function addFromFile(f) { if (!f || f.type.indexOf("image") !== 0) return; const r = new FileReader(); r.onload = function (ev) { downscaleImage(ev.target.result, 1400, function (out) { images.push(out); renderThumbs(); }); }; r.readAsDataURL(f); }
    function pasteImg(e) { const items = (e.clipboardData || {}).items || []; let h = false; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { h = true; addFromFile(items[i].getAsFile()); } } if (h) e.preventDefault(); }
    promptTa.addEventListener("paste", pasteImg); resultTa.addEventListener("paste", pasteImg);
    const addBtn = el('<button class="ghost-btn" type="button">📎 Add image</button>'); addBtn.onclick = function () { fileInput.click(); };
    fileInput.onchange = function () { Array.prototype.forEach.call(fileInput.files, addFromFile); fileInput.value = ""; };
    const post = el('<button class="primary-btn" type="button" style="margin-top:0">' + esc(submitLabel) + "</button>");
    post.onclick = function () {
      const p = promptTa.value.trim();
      if (!p) return uiAlert("Paste the prompt first.");
      const step = { id: uid(), prompt: p, resultText: resultTa.value.trim(), images: images.slice(), by: me.name, byColor: me.color, createdAt: Date.now() };
      onSubmit(step);
    };
    wrap.appendChild(el('<div class="pf-label">① The prompt</div>'));
    wrap.appendChild(promptTa);
    wrap.appendChild(el('<div class="pf-arrow">↓</div>'));
    wrap.appendChild(el('<div class="pf-label">② What the AI gave you</div>'));
    wrap.appendChild(holder);
    wrap.appendChild(resultTa);
    const row = el('<div class="composer-row"></div>');
    row.appendChild(addBtn); row.appendChild(fileInput); row.appendChild(el('<span class="spacer"></span>')); row.appendChild(post);
    wrap.appendChild(row);
    return wrap;
  }
  function buildPFStep(ch, step, refresh) {
    const s = el('<div class="pf-step"></div>');
    const pb = el('<div class="pf-prompt"></div>');
    pb.appendChild(el('<div class="pf-tag">PROMPT</div>'));
    const ptext = el('<div class="pf-prompt-text"></div>'); ptext.textContent = step.prompt; pb.appendChild(ptext);
    s.appendChild(pb);
    s.appendChild(el('<div class="pf-arrow">↓</div>'));
    const rb = el('<div class="pf-result-block"></div>');
    rb.appendChild(el('<div class="pf-tag pf-tag-ai">AI RESULT</div>'));
    (step.images || []).forEach(function (src) { const img = el('<img class="pf-img" src="' + esc(src) + '" />'); img.onclick = function () { openLightbox(src); }; rb.appendChild(img); });
    if (step.resultText) { const rt = el('<div class="pf-result-text"></div>'); rt.textContent = step.resultText; rb.appendChild(rt); }
    if (!(step.images || []).length && !step.resultText) rb.appendChild(el('<div class="hint" style="margin:0">(no result attached)</div>'));
    rb.appendChild(el('<div class="pf-by"><span class="user-dot" style="background:' + (step.byColor || "#5b8cff") + '"></span>' + esc(step.by || "") + "</div>"));
    s.appendChild(rb);
    if (isAdmin() || step.by === me.name) {
      const d = el('<button class="pf-step-del" type="button" title="Delete this step">✕</button>');
      d.onclick = function () {
        delTomb("pfStep", step.id);
        ch.steps = ch.steps.filter(function (x) { return x.id !== step.id; });
        if (!ch.steps.length) { delTomb("promptFeed", ch.id); DB.settings.promptFeed = pfData().filter(function (x) { return x.id !== ch.id; }); }
        persistPF(); refresh();
      };
      s.appendChild(d);
    }
    return s;
  }
  function buildPFChain(ch, refresh) {
    const card = el('<div class="pf-chain"></div>');
    const head = el('<div class="pf-chain-head"></div>');
    head.appendChild(el('<span class="user-dot" style="background:' + (ch.byColor || "#5b8cff") + '"></span>'));
    head.appendChild(el("<span><b>" + esc(ch.by || "") + "</b> · " + fmtDateTime(ch.createdAt) + " · " + ch.steps.length + " step" + (ch.steps.length === 1 ? "" : "s") + "</span>"));
    if (isAdmin() || ch.by === me.name) {
      const del = el('<button class="pf-del" type="button" title="Delete whole chain">🗑</button>');
      del.onclick = function () { uiConfirm("Delete this whole prompt chain?", function () { delTomb("promptFeed", ch.id); DB.settings.promptFeed = pfData().filter(function (x) { return x.id !== ch.id; }); persistPF(); refresh(); }, { title: "Delete chain", okLabel: "Delete", danger: true }); };
      head.appendChild(del);
    }
    card.appendChild(head);
    ch.steps.forEach(function (step, idx) {
      if (idx > 0) card.appendChild(el('<div class="pf-arrow pf-arrow-chain">↓ refine ↓</div>'));
      card.appendChild(buildPFStep(ch, step, refresh));
    });
    // admin feedback — shown in red to EVERYONE so the whole team learns
    if (ch.adminNote) {
      const an = el('<div class="pf-adminnote"></div>');
      an.appendChild(el('<span class="pf-adminnote-tag">🛑 Admin feedback</span>'));
      const body = el('<div></div>'); body.textContent = ch.adminNote; an.appendChild(body);
      card.appendChild(an);
    }
    if (isAdmin()) {
      const anBtn = el('<button class="ghost-btn" type="button" style="margin-top:10px">' + (ch.adminNote ? "✎ Edit admin feedback" : "🛑 Add admin feedback (needs changes)") + "</button>");
      anBtn.onclick = function () {
        uiPrompt({ title: "Admin feedback", label: "Everyone sees this in red — a learning point for the team.", value: ch.adminNote || "", multiline: true, okLabel: "Save" }, function (v) {
          ch.adminNote = (v || "").trim() || null; persistPF(); refresh();
        });
      };
      card.appendChild(anBtn);
    }
    // always-visible "keep the chain going" composer at the bottom (no button to reveal it)
    const addWrap = el('<div class="pf-addnext"></div>');
    addWrap.appendChild(el('<div class="pf-arrow pf-arrow-chain">↓ keep it going ↓</div>'));
    const comp = buildStepComposer("Add step", function (step) {
      ch.steps.push(step); persistPF(); refresh(); uploadStepImages(step);
    });
    addWrap.appendChild(comp);
    card.appendChild(addWrap);
    return card;
  }
  // a compact feed card: 1 image + the first prompt. Click to open the full chain.
  function buildPFPreview(ch) {
    const first = ch.steps[0] || {};
    const card = el('<div class="pf-card"></div>');
    card.style.background = amTint(ch.byColor);
    if (ch.favorite) card.appendChild(el('<div class="pf-fav-badge" title="Good">⭐</div>'));
    else if (ch.bad) card.appendChild(el('<div class="pf-fav-badge bad" title="Bad">👎</div>'));
    const img = (first.images || [])[0];
    if (img) card.appendChild(el('<img class="pf-card-img" src="' + esc(img) + '" />'));
    else card.appendChild(el('<div class="pf-card-noimg">📝</div>'));
    // good/bad note sits on top of the thumbnail, labeled
    if (ch.markNote) {
      const ov = el('<div class="pf-marknote ' + (ch.bad ? "bad" : "good") + '"></div>');
      ov.appendChild(el('<span class="pf-marknote-tag">Admin feedback</span>'));
      const t = document.createElement("div"); t.textContent = ch.markNote; ov.appendChild(t);
      card.appendChild(ov);
    }
    const bodyEl = el('<div class="pf-card-body"></div>');
    const pt = el('<div class="pf-card-prompt"></div>'); pt.textContent = first.prompt || "(no prompt)"; bodyEl.appendChild(pt);
    const meta = el('<div class="pf-card-meta"></div>');
    meta.appendChild(el('<span class="user-dot" style="background:' + (ch.byColor || "#5b8cff") + '"></span>'));
    meta.appendChild(el("<span>" + esc(ch.by || "") + " · " + ch.steps.length + " step" + (ch.steps.length === 1 ? "" : "s") + (ch.steps.length > 1 ? " 🔗" : "") + "</span>"));
    bodyEl.appendChild(meta);
    card.appendChild(bodyEl);
    card.onclick = function () { openPFChainModal(ch); };
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: "👤 Posted by " + (ch.by || "unknown"), onClick: function () {} },
        { label: ch.favorite ? "☆ Remove good" : "⭐ Mark good (keep it going)", onClick: function () { ch.favorite = !ch.favorite; if (ch.favorite) ch.bad = false; persistPF(); renderPromptFeed(); } },
        { label: ch.bad ? "🚫 Remove bad" : "👎 Mark bad", onClick: function () { ch.bad = !ch.bad; if (ch.bad) ch.favorite = false; persistPF(); renderPromptFeed(); } },
        { label: ch.markNote ? "📝 Edit note" : "📝 Add a note", onClick: function () {
          uiPrompt({ title: "Note on this prompt", label: "Shows on top of the thumbnail for everyone (e.g. “keep this chain going” or “bad because…”).", value: ch.markNote || "", multiline: true, okLabel: "Save" }, function (v) { ch.markNote = (v || "").trim() || null; persistPF(); renderPromptFeed(); });
        } }
      ]);
    });
    return card;
  }
  function openPFChainModal(ch) {
    const card = el('<div class="modal-card pf-modal-card"></div>');
    const head = el('<div class="modal-head"><strong>Prompt chain — first ➜ latest</strong></div>');
    const closeBtn = el('<button class="icon-btn" type="button">✕</button>'); head.appendChild(closeBtn);
    const bodyWrap = el('<div class="pf-modal-body"></div>');
    card.appendChild(head); card.appendChild(bodyWrap);
    const close = openModal(card);
    function refresh() {
      if (!pfData().find(function (x) { return x.id === ch.id; })) { close(); renderPromptFeed(); return; }
      bodyWrap.innerHTML = ""; bodyWrap.appendChild(buildPFChain(ch, refresh));
    }
    closeBtn.onclick = function () { close(); renderPromptFeed(); };
    refresh();
  }
  function renderPromptFeed() {
    $("#view-title").textContent = "🧵 Prompt Feed";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">A wall of prompts the team used. Each card shows one prompt + what it made — <b>click it</b> to open the full chain (first ➜ latest refinements). Copy any prompt to reuse it.</p>'));
    const newBox = el('<div class="pf-newchain"></div>');
    newBox.appendChild(el('<h3 class="pf-h">Start a new prompt chain</h3>'));
    newBox.appendChild(buildStepComposer("Post prompt", function (step) {
      const chain = { id: uid(), by: me.name, byColor: me.color, createdAt: Date.now(), steps: [step] };
      pfData().unshift(chain); logActivity("prompt_created", "Started a prompt chain", { entity: "prompt", entityId: chain.id }); persistPF(); renderPromptFeed(); uploadStepImages(step);
    }));
    c.appendChild(newBox);
    // All / Favorites / Bad filter (right-click any card to mark it — shared for everyone)
    ui.pfFilter = ui.pfFilter || "all";
    const seg = el('<div class="am-seg" style="margin-bottom:16px"></div>');
    [["all", "All"], ["fav", "⭐ Favorites"], ["bad", "👎 Bad"]].forEach(function (o) {
      const b = el('<button type="button" class="am-seg-btn' + (ui.pfFilter === o[0] ? " on" : "") + '">' + o[1] + "</button>");
      b.onclick = function () { ui.pfFilter = o[0]; renderPromptFeed(); };
      seg.appendChild(b);
    });
    c.appendChild(seg);
    let chains = pfData().slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
    if (ui.pfFilter === "fav") chains = chains.filter(function (ch) { return ch.favorite; });
    else if (ui.pfFilter === "bad") chains = chains.filter(function (ch) { return ch.bad; });
    if (!chains.length) {
      const msg = ui.pfFilter === "fav" ? "No favorites yet — right-click a prompt card and ⭐ Mark good."
        : ui.pfFilter === "bad" ? "Nothing marked bad. 👍"
        : "No prompt chains yet — share the first one above. 🧵";
      c.appendChild(el('<div class="empty-state">' + msg + "</div>")); return;
    }
    const grid = el('<div class="pf-grid"></div>');
    chains.forEach(function (ch) { grid.appendChild(buildPFPreview(ch)); });
    c.appendChild(grid);
  }

  /* =====================================================================
     MY WORK — your personal feed: stats + the feedback on your own posts
     (needs-changes, rejected) and your image-generation posts, all in one place
     ===================================================================== */
  function renderRejections() {
    $("#view-title").textContent = "🔔 Notifications";
    const c = $("#view-container");
    c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Your posts and the feedback on them. Fix anything marked <strong>Needs changes</strong> to send it back for review.</p>'));

    // every dismissable card registers its key here so ONE "Clear all" button can wipe them together.
    // mkDismiss also tags the card (card._notifKey) so RIGHT-CLICK → Dismiss works (see buildNoteCard).
    const _allKeys = [];
    function mkDismiss(card, key) {
      _allKeys.push(key);
      card._notifKey = key;
      const dz = el('<button class="notif-dismiss" type="button" title="Dismiss — remove this from your notifications">✕ Dismiss</button>');
      dz.onclick = function (e) { e.stopPropagation(); dismissNotif(key); };
      card.appendChild(dz);
      return dz;
    }
    const _clearBar = el('<div class="notif-clearbar"></div>');
    const _clearBtn = el('<button class="ghost-btn notif-clearall" type="button">🧹 Clear all notifications</button>');
    _clearBtn.onclick = function () { if (!_allKeys.length) { toast("Nothing to clear 👍"); return; } dismissMany(_allKeys.slice()); };
    _clearBar.appendChild(_clearBtn);
    c.appendChild(_clearBar);

    const mine = DB.notes.filter(function (n) { return n.authorName === me.name; });
    const approved = mine.filter(function (n) { return n.status === "approved"; });
    const needs = mine.filter(function (n) { return n.status === "needs_changes"; });
    const rejected = mine.filter(function (n) { return n.status === "rejected"; });
    const pending = mine.filter(function (n) { return n.status === "pending"; });
    const imageGen = mine.filter(function (n) { return n.kind === "image_gen"; });

    const tagged = DB.notes.filter(function (n) { return (n.mentions || []).indexOf(me.name) >= 0; });

    // ---- stats row ---- (only show the stats that apply to this person's role)
    const stats = el('<div class="mw-stats"></div>');
    function stat(num, label, cls) { stats.appendChild(mwStatTile(num, label, cls)); }
    // note-takers (and admins) get the note pipeline stats.
    // ❗ Wrong judgments leads (user's call, Jul 11 — replaced 🚨 Urgent posted + 🗂 Tabs made): how many
    // of your Good/Bad talent calls an admin overruled. Hover pops the mini-leaderboard.
    if (isNoteTaker() || isAdmin()) {
      stats.appendChild(mwStatTile(wrongJudgmentsBy(me.name), "❗ Wrong judgments", wrongJudgmentsBy(me.name) ? "bad" : "ok",
        { title: "Wrong judgments (admin overruled)", rows: rankRows(wrongJudgmentsBy), noun: "overruled calls", joke: "🧐" }));
      stat(needs.length, "Needs changes", "warn");
      stats.appendChild(mwStatTile(rejected.length, "Rejected", "bad",
        { title: "Most rejected notes", rows: rankRows(rejectedBy), noun: "most rejected notes", joke: "😅" }));
      stat(pending.length, "Awaiting review", "");
    }
    // asset managers get their own metrics (and nothing else if that's all they are)
    if (isAssetManager()) {
      const am = amData();
      const myAds = (am.ads || []).filter(function (a) { return a.by === me.name; });
      const myAdsApproved = myAds.filter(adApproved);
      const myTalent = (am.talent || []).filter(function (t) { return t.by === me.name; });
      stat(myAds.length, "Ads posted", "");
      stat(myAdsApproved.length, "Ads approved", "ok");
      stat(myTalent.filter(function (t) { return t.status === "approved"; }).length, "Talent saved", "");
      stat(myRejectedTalent().length, "Talent rejected", myRejectedTalent().length ? "bad" : "");
    }
    if (stats.children.length) c.appendChild(stats);

    if (isAssetManager()) {
      const go = el('<button class="primary-btn" type="button" style="margin:0 0 8px">📌 Post an ad in Asset Manager</button>');
      go.onclick = function () { ui.view = "assets"; ui.amTab = "ads"; render(); };
      c.appendChild(go);
    }

    // ❗ WRONG JUDGMENT — an admin overruled a Good/Bad call you made on a talent card
    const wjMine = (amData().talent || []).filter(function (t) {
      return t && t.wrongJudged && t.wrongJudged.by === me.name && !isNotifDismissed("wj-" + t.id + "-" + t.wrongJudged.at);
    }).sort(function (a, b) { return (b.wrongJudged.at || 0) - (a.wrongJudged.at || 0); });
    if (wjMine.length) {
      c.appendChild(el('<h3 class="mw-h">❗ Wrong judgment — an admin overruled your call</h3>'));
      const wjList = el('<div class="notes-list mw-list"></div>');
      wjMine.forEach(function (t) {
        const wj = t.wrongJudged;
        const card = el('<div class="note-card"></div>');
        card.appendChild(el('<div class="rej-project">🗃️ Asset Manager</div>'));
        const msg = el('<div class="note-text"></div>');
        msg.innerHTML = "You marked <b>" + esc(t.name || "(no name)") + "</b> as <b>" + (TIER_LABEL[wj.was] || wj.was) + "</b> — " + esc(wj.admin || "an admin") + " says they’re actually <b>" + (TIER_LABEL[wj.now] || wj.now) + "</b>.";
        card.appendChild(msg);
        if (wj.note) { const why = el('<div class="wj-why"></div>'); why.textContent = "🗒 " + (wj.admin || "Admin") + ": " + wj.note; card.appendChild(why); }
        const open = el('<button class="ghost-btn" type="button" style="margin-top:8px">🔎 See their card</button>');
        open.onclick = function () { ui.view = "assets"; ui.amHighlight = t.id; ui.amTab = t.status === "approved" ? "saved" : "talent"; render(); };
        card.appendChild(open);
        mkDismiss(card, "wj-" + t.id + "-" + wj.at);
        wjList.appendChild(card);
      });
      c.appendChild(wjList);
    }

    // only "Rejected" is always shown; the other sections appear once they have at least 1 item.
    // Pass a dismissPrefix to make each card dismissible — once you click ✕ Dismiss it's gone from
    // your notifications for good (remembered per-person in DB.settings.notifDismiss).
    function section(title, arr, emptyMsg, alwaysShow, dismissPrefix) {
      if (dismissPrefix) arr = arr.filter(function (n) { return !isNotifDismissed(dismissPrefix + n.id); });
      if (!arr.length && !alwaysShow) return;
      c.appendChild(el('<h3 class="mw-h">' + title + '</h3>'));
      const list = el('<div class="notes-list mw-list"></div>');
      if (!arr.length) { list.appendChild(el('<div class="empty-state">' + emptyMsg + '</div>')); }
      else {
        arr.sort(function (a, b) { return b.createdAt - a.createdAt; });
        arr.forEach(function (n) {
          const card = buildNoteCard(n);
          card.insertBefore(el('<div class="rej-project">' + esc(n.kind === "image_gen" ? "Image Generation" : tabName(n.tabId)) + "</div>"), card.firstChild);
          if (dismissPrefix) { mkDismiss(card, dismissPrefix + n.id); }
          list.appendChild(card);
        });
      }
      c.appendChild(list);
    }

    // 🎥 (admins) notes that have a video example and are still awaiting YOUR call (not approved/rejected/needs-changes)
    if (isAdmin()) {
      const toReview = DB.notes.filter(function (n) { return n.status === "pending" && noteVideo(n) && !isNotifDismissed("vidreview-" + n.id); })
        .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      if (toReview.length) {
        c.appendChild(el('<h3 class="mw-h">🎥 Has a video — needs your review</h3>'));
        const wrap = el('<div class="notes-list mw-list"></div>');
        toReview.forEach(function (n) {
          const card = buildNoteCard(n);
          card.insertBefore(el('<div class="rej-project">🎥 Video example · awaiting your call · ' + esc(tabName(n.tabId)) + "</div>"), card.firstChild);
          mkDismiss(card, "vidreview-" + n.id);
          wrap.appendChild(card);
        });
        c.appendChild(wrap);
      }
    }
    // ♻️ (admins) you asked for changes and someone fixed it — back in your court to re-review
    if (isAdmin()) {
      const resubKey = function (n) { return "resub-" + n.id + "-" + (noteResubmits()[n.id] || n.createdAt || 0); };
      const resub = DB.notes.filter(function (n) { return n.status === "pending" && n.everReturned && !isNotifDismissed(resubKey(n)); })
        .sort(function (a, b) { return (noteResubmits()[b.id] || b.createdAt || 0) - (noteResubmits()[a.id] || a.createdAt || 0); });
      if (resub.length) {
        c.appendChild(el('<h3 class="mw-h">♻️ Fixed & resubmitted — re-review</h3>'));
        const wrap = el('<div class="notes-list mw-list"></div>');
        resub.forEach(function (n) {
          const card = buildNoteCard(n);
          card.insertBefore(el('<div class="rej-project">♻️ Changes made' + (n.savedBy ? " by " + esc(n.savedBy) : "") + " · " + esc(tabName(n.tabId)) + "</div>"), card.firstChild);
          mkDismiss(card, resubKey(n));
          wrap.appendChild(card);
        });
        c.appendChild(wrap);
      }
    }
    // 🎥 a video YOU requested just got uploaded — the request is solved
    const vidDone = DB.notes.filter(function (n) {
      const f = videoFills()[n.id];
      // only while the note still needs your call — once you approve/reject it, this clears
      return f && f.reqBy === me.name && noteVideo(n) && n.status === "pending" && !isNotifDismissed("vidfill-" + n.id + "-" + f.at);
    });
    if (vidDone.length) {
      c.appendChild(el('<h3 class="mw-h">🎥 Video you asked for is ready</h3>'));
      const wrap = el('<div class="notes-list mw-list"></div>');
      vidDone.sort(function (a, b) { return videoFills()[b.id].at - videoFills()[a.id].at; });
      vidDone.forEach(function (n) {
        const f = videoFills()[n.id];
        const card = buildNoteCard(n);
        card.insertBefore(el('<div class="rej-project">🎥 ' + esc(f.by || "Someone") + " added the clip you requested</div>"), card.firstChild);
        mkDismiss(card, "vidfill-" + n.id + "-" + f.at);
        wrap.appendChild(card);
      });
      c.appendChild(wrap);
    }
    // 💬 a reply on a thread you’re in that matters to you — a question, or an answer to YOUR question.
    // (Plain chatter that has nothing to do with a question you care about stays out of here.)
    // If you dismiss one, it disappears until a brand-new relevant reply arrives.
    const replied = DB.notes.filter(function (n) {
      const t = threadPingsMe(n);
      return t && !isNotifDismissed(replyNotifKey(n));
    });
    if (replied.length) {
      c.appendChild(el('<h3 class="mw-h">💬 New replies & answers</h3>'));
      const wrap = el('<div class="notes-list mw-list"></div>');
      // newest first
      replied.sort(function (a, b) { const la = threadPingsMe(a), lb = threadPingsMe(b); return (lb ? lb.at : 0) - (la ? la.at : 0); });
      replied.forEach(function (n) {
        ui.replyOpen = ui.replyOpen || {}; ui.replyOpen[n.id] = true; // show the chain open in the notification zone
        const card = buildNoteCard(n);
        card.insertBefore(el('<div class="rej-project">' + esc(n.kind === "image_gen" ? "Image Generation" : tabName(n.tabId)) + "</div>"), card.firstChild);
        // top-right "Dismiss" — for replies that don't matter to you, clear it from here
        mkDismiss(card, replyNotifKey(n));
        wrap.appendChild(card);
      });
      c.appendChild(wrap);
    }
    // 🎬 someone asked you to add a video example to your note
    const vidReq = mine.filter(function (n) { return noteVideoReq(n) && !noteVideo(n); });
    if (vidReq.length) {
      c.appendChild(el('<h3 class="mw-h">🎬 Video example requested — add a clip</h3>'));
      const wrap = el('<div class="notes-list mw-list"></div>');
      vidReq.forEach(function (n) {
        const card = buildNoteCard(n);
        card.insertBefore(el('<div class="rej-project">' + esc(n.kind === "image_gen" ? "Image Generation" : tabName(n.tabId)) + "</div>"), card.firstChild);
        wrap.appendChild(card);
      });
      c.appendChild(wrap);
    }
    section("🚫 Rejected", rejected, "No rejected posts. 🎉", true, "rej-");
    section("🔔 Tagged you — others want your eyes on these", tagged, "", false, "tag-");
    section("⚠ Needs changes — fix these", needs, "");
    section("🎨 My image generation", imageGen, "");
    // talent the admin rejected (with the reason) — asset managers' version of "rejected"
    const rejTalent = myRejectedTalent();
    if (rejTalent.length) {
      c.appendChild(el('<h3 class="mw-h">🎨 Talent feedback — why these weren’t a fit</h3>'));
      const list = el('<div class="am-grid am-grid-wide"></div>');
      rejTalent.forEach(function (t) {
        const tc = el('<div class="am-talent rejected"></div>'); tc.style.background = amTint(t.byColor);
        tc.appendChild(el('<div class="am-talent-name">' + discordSvg() + " " + esc(t.name || "(no name)") + "</div>"));
        if (t.price) tc.appendChild(el('<div class="am-talent-price">💲 ' + esc(t.price) + "</div>"));
        tc.appendChild(el('<div class="am-rejected-badge">Rejected</div>'));
        const rr = el('<div class="am-reject-reason"></div>'); rr.textContent = "Why: " + (t.rejectReason || "(no reason given)"); tc.appendChild(rr);
        list.appendChild(tc);
      });
      c.appendChild(list);
    }
    if (!_allKeys.length) _clearBar.remove(); // nothing dismissable → hide the Clear-all button
    else _clearBtn.textContent = "🧹 Clear all notifications (" + _allKeys.length + ")";
    markRejSeen(); // opening the tab clears its notification badge
  }

  /* =====================================================================
     HISTORY — your personal track record + scoring (game producers)
     ===================================================================== */
  function historyCat(n) {
    if (n.status === "approved" && !n.everReturned) return "firsttry";
    if (n.status === "approved" && n.everReturned) return "edited";
    if (n.status === "needs_changes") return "needs";
    if (n.status === "rejected") return "rejected";
    return "pending";
  }
  function renderHistory() {
    $("#view-title").textContent = "📜 History";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Your whole track record. Click a stat to filter to those notes.</p>'));
    const s = myScoreRow() || { firstTry: 0, editedApproved: 0, needsNow: 0, rejected: 0, streak: 0, bestStreak: 0 };
    ui.histFilter = ui.histFilter || "all";
    const tiles = el('<div class="cc-pulse hist-tiles"></div>');
    [
      ["firsttry", "🔥", s.firstTry || 0, "First-try approved"],
      ["edited", "✏️", s.editedApproved || 0, "Edited & approved"],
      ["needs", "🔄", s.needsNow || 0, "Needs changes"],
      ["rejected", "🚫", s.rejected || 0, "Rejected"],
      ["streak", "⚡", s.streak || 0, "Day streak · best " + (s.bestStreak || 0)]
    ].forEach(function (t) {
      const tile = el('<button class="cc-tile hist-tile' + (ui.histFilter === t[0] ? " on" : "") + '" type="button"><div class="cc-tile-ic">' + t[1] + '</div><div class="cc-tile-n">' + t[2] + '</div><div class="cc-tile-l">' + t[3] + "</div></button>");
      tile.onclick = function () { ui.histFilter = (ui.histFilter === t[0] ? "all" : t[0]); renderHistory(); };
      tiles.appendChild(tile);
    });
    c.appendChild(tiles);
    // my notes (plus notes I fixed for someone else and got approved)
    const mine = DB.notes.filter(function (n) { return n.authorName === me.name || (n.status === "approved" && n.everReturned && n.savedBy === me.name); });
    let list = mine.slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
    const f = ui.histFilter;
    if (f === "streak") list = list.filter(function (n) { return historyCat(n) === "firsttry"; });
    else if (f !== "all") list = list.filter(function (n) { return historyCat(n) === f; });
    const wrap = el('<div class="notes-list"></div>');
    if (!list.length) wrap.appendChild(el('<div class="empty-state">Nothing here' + (f !== "all" ? " in this category" : " yet") + ".</div>"));
    list.forEach(function (n) {
      const card = buildNoteCard(n);
      card.insertBefore(el('<div class="rej-project">' + esc(n.kind === "image_gen" ? "Image Generation" : tabName(n.tabId)) + "</div>"), card.firstChild);
      wrap.appendChild(card);
    });
    c.appendChild(wrap);
  }

  // a quick recap window when a GAME PRODUCER logs in (no one else gets it)
  function showProducerRecap(mode) {
    // mode: "demo" (sample data, from Recent) · "force" (manual open from the top button) · undefined (auto, guarded)
    if (mode !== "demo" && mode !== "force") {
      if (!me || !isNoteTaker() || isAdmin()) return;
      if (ui._recapShown) return; ui._recapShown = true;
    }
    const rows = scoreboard("firstTry");
    const myIdx = rows.findIndex(function (r) { return r.user === me.name; });
    let meRow = (myIdx >= 0 ? rows[myIdx] : null) || myScoreRow() || { firstTry: 0, needsNow: 0, streak: 0, bestStreak: 0 };
    let rank = myIdx >= 0 ? myIdx + 1 : null;
    DB.settings.lbLastRank = DB.settings.lbLastRank || {};
    let prev = DB.settings.lbLastRank[me.id];
    // first-try is a "while you were gone" delta — only the ones approved since you last saw this recap.
    // first time ever (no marker yet) → treat you as already caught up, so old approvals don't show as "new"
    DB.settings.recapSeen = DB.settings.recapSeen || {};
    const firstRun = DB.settings.recapSeen[me.id] == null;
    const lastSeen = firstRun ? Date.now() : DB.settings.recapSeen[me.id];
    let newFirstTry = firstRun ? 0 : DB.notes.filter(function (n) { return n.authorName === me.name && n.status === "approved" && !n.everReturned && (n.approvedAt || 0) > lastSeen; }).length;
    // demo mode (from the Recent screen) — show lively sample numbers if there's no real data
    const demoMode = mode === "demo" && (!meRow || !meRow.firstTry);
    if (demoMode) { meRow = { firstTry: 7, needsNow: 2, streak: 3, bestStreak: 5 }; rank = 4; prev = 6; newFirstTry = 2; }

    const card = el('<div class="modal-card recap-card"></div>');
    const head = el('<div class="modal-head"><strong>👋 Welcome back, ' + esc((me.name || "").split(" ")[0]) + "!</strong></div>");
    const xb = el('<button class="icon-btn" type="button">✕</button>'); head.appendChild(xb);
    card.appendChild(head);

    // clean number tiles, like the History / Rejected headers
    const tiles = el('<div class="recap-tiles"></div>');
    function tile(ic, num, label, cls, onClick) {
      const t = el('<' + (onClick ? "button" : "div") + ' class="recap-tile' + (cls ? " " + cls : "") + (onClick ? " recap-tile-btn" : "") + '"' + (onClick ? ' type="button"' : "") + '><div class="recap-tile-ic">' + ic + '</div><div class="recap-tile-num">' + num + '</div><div class="recap-tile-lbl">' + label + "</div></" + (onClick ? "button" : "div") + ">");
      if (onClick) t.onclick = onClick;
      tiles.appendChild(t);
    }
    tile("🔥", newFirstTry, "New first-trys", "", function () { close(); ui.view = "history"; ui.histFilter = "firsttry"; render(); });
    tile("🔄", meRow.needsNow || 0, "Needs changes", (meRow.needsNow ? "warn" : ""), function () { close(); ui.view = "history"; ui.histFilter = "needs"; render(); });
    // replies people left on your posts (live in your Rejected feed)
    const replyN = demoMode ? 2 : DB.notes.filter(function (n) { return n.authorName === me.name && hasReplyFromOthers(n, me.name); }).length;
    tile("💬", replyN, "Replies on posts", (replyN ? "warn" : ""), function () { close(); ui.view = "rejections"; render(); });
    let rankNum = rank ? "#" + rank : "—";
    if (rank && prev != null && rank < prev) rankNum += ' <span class="rank-arrow up">▲</span>';
    else if (rank && prev != null && rank > prev) rankNum += ' <span class="rank-arrow down">▼</span>';
    tile("🏆", rankNum, "Rank", "", function () { close(); ui.view = "leaderboard"; render(); });
    tile("⚡", meRow.streak || 0, "Day streak", "");
    card.appendChild(tiles);

    // banner: only the rank CHANGE + how far to the next spot (the rank number is already in the tile)
    const parts = [];
    if (rank) {
      if (prev != null && rank < prev) parts.push("📈 Up from #" + prev + "!");
      else if (prev != null && rank > prev) parts.push("📉 Down from #" + prev);
      const above = demoMode ? { firstTry: (meRow.firstTry || 0) + 5 } : (myIdx > 0 ? rows[myIdx - 1] : null);
      if (above) parts.push("<span class='recap-away'>" + ((above.firstTry || 0) - (meRow.firstTry || 0) + 1) + " more to pass #" + (rank - 1) + "</span>");
      // (at #1 there's nothing useful to add — the rank tile already says it)
    } else parts.push("Post some notes to get on the board!");
    if (demoMode) parts.unshift("👁 <b>Demo</b>");
    if (parts.length) card.appendChild(el('<div class="recap-banner">' + parts.join(" &nbsp;·&nbsp; ") + "</div>"));

    // things to do
    const sec = el('<div class="recap-section"></div>');
    sec.appendChild(el('<div class="recap-h">✅ Things to do</div>'));
    let myNeeds = DB.notes.filter(function (n) { return n.authorName === me.name && n.status === "needs_changes"; });
    if (demoMode && !myNeeds.length) myNeeds = [{ text: "Shop UI overlaps on mobile", demo: true }, { text: "Coin VFX missing on the first gun", demo: true }];
    if (!myNeeds.length) sec.appendChild(el('<div class="recap-empty">Nothing 🎉</div>'));
    myNeeds.slice(0, 5).forEach(function (n) {
      const item = el('<button class="recap-todo" type="button">✏️ ' + esc((n.text || "note").slice(0, 48)) + "</button>");
      item.onclick = function () { close(); if (n.demo) { toast("(demo) would open that note"); return; } ui.view = "notes"; ui.tabId = n.tabId; render(); };
      sec.appendChild(item);
    });
    card.appendChild(sec);

    const ub = el('<button class="primary-btn recap-go" type="button">🚨 Open Urgent tasks</button>');
    ub.onclick = function () { close(); ui.view = "urgent"; render(); };
    card.appendChild(ub);

    const close = openModal(card);
    xb.onclick = close;
    // viewing the recap "catches you up" — reset the first-try delta + remember this rank
    if (!demoMode) {
      DB.settings.recapSeen = DB.settings.recapSeen || {};
      DB.settings.recapSeen[me.id] = Date.now();
      if (rank) DB.settings.lbLastRank[me.id] = rank;
      Store.save(DB);
    }
  }

  /* =====================================================================
     LEADERBOARD — simple public ranking (everyone but devs)
     ===================================================================== */
  function buildLbColumn(metric, title, sub, scoreLbl, emptyMsg) {
    const col = el('<div class="lb-col"></div>');
    col.appendChild(el('<div class="lb-col-h">' + title + '<span class="lb-col-sub">' + sub + "</span></div>"));
    const rows = scoreboard(metric);
    if (!rows.length || !(rows[0][metric] || 0)) { col.appendChild(el('<div class="empty-state">' + emptyMsg + "</div>")); return col; }
    const board = el('<div class="lb-board"></div>');
    rows.forEach(function (r, i) {
      const val = r[metric] || 0;
      const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : (i + 1);
      const row = el('<div class="lb-card lb-rank-' + (i < 3 ? (i + 1) : "n") + '"></div>');
      row.appendChild(el('<div class="lb-medal">' + medal + "</div>"));
      const nameWrap = el('<div class="lb-namewrap"></div>');
      nameWrap.appendChild(el('<span class="user-dot lb-dot" style="background:' + (r.color || "#5b8cff") + '"></span>'));
      nameWrap.appendChild(el('<span class="lb-name">' + esc(r.user) + (isFavoriteName(r.user) ? ' <span class="lb-heart" title="Expert">❤️</span>' : "") + (r.streak ? ' <span class="lb-streak">⚡' + r.streak + "</span>" : "") + "</span>"));
      row.appendChild(nameWrap);
      const score = el('<div class="lb-score"></div>');
      score.appendChild(el('<span class="lb-pct">' + val + "</span>"));
      score.appendChild(el('<span class="lb-lbl">' + scoreLbl + "</span>"));
      row.appendChild(score);
      row.addEventListener("mouseenter", confettiBurst); // 🎉 rain confetti on hover
      board.appendChild(row);
    });
    col.appendChild(board);
    return col;
  }
  function renderLeaderboard() {
    $("#view-title").textContent = "🏆 Leaderboard";
    const c = $("#view-container");
    c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0">🔥 <b>First-Try Approved</b> — notes nailed on the first try with zero edits. Cleaner notes climb higher.</p>'));
    const wrap = el('<div class="lb-solo"></div>');
    wrap.appendChild(buildLbColumn("firstTry", "🔥 First-Try Approved", "Zero-edit approvals", "First Try Approved", "No first-try scores yet 🎯"));
    c.appendChild(wrap);
  }

  // Reusable composer. opts.note => edit mode; else create mode.
  function buildComposer(tab, opts) {
    opts = opts || {};
    const editing = !!opts.note;
    const kind = opts.kind || (opts.note && opts.note.kind) || "note";
    const imageGen = kind === "image_gen";
    const wrap = el(
      '<div class="composer">' +
        '<div class="composer-typerow"' + (imageGen ? ' style="display:none"' : '') + '><span class="composer-typelabel">Type:</span><div class="cat-toggle"></div><span class="type-sep"></span><button type="button" class="bug-toggle">🐛 Small Bug</button></div>' +
        '<textarea placeholder="' + (imageGen ? "Say what it’s for — e.g. thumbnail for zombie game, loading screen for RPG..." : "Write a note for " + esc(tab.name) + "...") + '"></textarea>' +
        '<div class="composer-hint">Paste with Ctrl+V, drag images in, or click “Add image”. You can add several to one note.</div>' +
        '<div class="img-holder"></div>' +
        '<div class="composer-row">' +
          '<button class="ghost-btn add-img-btn" type="button">📎 Add image</button>' +
          '<input type="file" accept="image/*" multiple class="file-input" style="display:none" />' +
          '<span class="spacer"></span>' +
          (editing ? '<button class="ghost-btn cancel-btn" type="button">Cancel</button>' : '') +
          '<button class="primary-btn post-btn" type="button" style="margin-top:0">' + (editing ? "Save changes" : "Post note") + '</button>' +
        '</div>' +
      '</div>'
    );
    const ta = wrap.querySelector("textarea");
    const holder = wrap.querySelector(".img-holder");
    const fileInput = wrap.querySelector(".file-input");
    const catToggle = wrap.querySelector(".cat-toggle");
    let category = editing ? (opts.note.category || DEFAULT_CATEGORY) : DEFAULT_CATEGORY;
    function renderCatToggle() {
      catToggle.innerHTML = "";
      NOTE_CATEGORIES.forEach(function (copt) {
        const active = category === copt.value ? " active cat-" + copt.value : "";
        const b = el('<button type="button" class="cat-btn' + active + '">' + esc(copt.label) + "</button>");
        b.onclick = function () { category = copt.value; renderCatToggle(); saveDraft(); };
        catToggle.appendChild(b);
      });
    }
    renderCatToggle();
    // Small Bug is independent of Video/Personal — can be added to either
    let isBug = editing ? !!opts.note.bug : false;
    const bugToggle = wrap.querySelector(".bug-toggle");
    function renderBugToggle() { bugToggle.classList.toggle("active", isBug); }
    bugToggle.onclick = function () { isBug = !isBug; renderBugToggle(); saveDraft(); };
    renderBugToggle();
    const authorOverride = null; // "post as someone else" removed
    let images = editing ? (opts.note.images ? opts.note.images.slice() : []) : [];
    if (editing) ta.value = opts.note.text || "";
    // a "still broken" re-report drops the old note in here, ready for you to add your comment
    let prefillReReport = null;
    if (!editing && !imageGen && ui.composerPrefill) {
      ta.value = ui.composerPrefill.text || "";
      images = (ui.composerPrefill.images || []).slice();
      prefillReReport = ui.composerPrefill.reReport || null;
      ui.composerPrefill = null;
      setTimeout(function () { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {} }, 0);
    }

    // DRAFT — a note you're writing survives a background refresh (someone else's activity) so it can
    // never just vanish. Kept in memory only (session), keyed per tab. Cleared once the note is posted.
    const draftKey = (!editing && tab && tab.id) ? (tab.id + ":" + kind) : null;
    function saveDraft() {
      if (!draftKey) return;
      ui.noteDrafts = ui.noteDrafts || {};
      if (!ta.value.trim() && !images.length) { delete ui.noteDrafts[draftKey]; return; }
      ui.noteDrafts[draftKey] = { text: ta.value, images: images.slice(), category: category, isBug: isBug };
    }
    function clearDraft() { if (draftKey && ui.noteDrafts) delete ui.noteDrafts[draftKey]; }
    // restore an in-progress draft on (re)render — but never clobber a prefill or an edit
    if (draftKey && !prefillReReport && !ta.value && !images.length && ui.noteDrafts && ui.noteDrafts[draftKey]) {
      const _d = ui.noteDrafts[draftKey];
      ta.value = _d.text || "";
      images = (_d.images || []).slice();
      if (_d.category) { category = _d.category; renderCatToggle(); }
      isBug = !!_d.isBug; renderBugToggle();
      renderThumbs();
    }
    ta.addEventListener("input", saveDraft);
    autoGrowTA(ta);

    // let the Image Generation view route a pasted/dropped image straight into this composer
    wrap.addImageDataURL = function (dataURL) { downscaleImage(dataURL, 1400, function (out) { images.push(out); renderThumbs(); }); };

    function addFromFile(file) {
      if (!file || file.type.indexOf("image") !== 0) return;
      const reader = new FileReader();
      reader.onload = function (ev) { downscaleImage(ev.target.result, 1400, function (out) { images.push(out); renderThumbs(); }); };
      reader.readAsDataURL(file);
    }

    function renderThumbs() {
      holder.innerHTML = "";
      images.forEach(function (src, idx) {
        const thumb = el(
          '<div class="img-thumb">' +
            '<img src="' + src + '" />' +
            '<div class="img-thumb-actions">' +
              '<button class="draw-b" title="Draw on image" type="button">✏️</button>' +
              '<button class="rm-b" title="Remove" type="button">✕</button>' +
            '</div>' +
          '</div>'
        );
        thumb.querySelector(".rm-b").onclick = function () { images.splice(idx, 1); renderThumbs(); };
        thumb.querySelector(".draw-b").onclick = function () { openDrawModal(src, function (r) { images[idx] = r; renderThumbs(); }); };
        holder.appendChild(thumb);
      });
      saveDraft(); // keep the draft in sync whenever images change (add / remove / drawn on)
    }
    renderThumbs();

    ta.addEventListener("paste", function (e) {
      const items = (e.clipboardData || {}).items || [];
      let handled = false;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image") === 0) { handled = true; addFromFile(items[i].getAsFile()); }
      }
      if (handled) e.preventDefault();
    });

    wrap.querySelector(".add-img-btn").onclick = function () { fileInput.click(); };
    fileInput.onchange = function () { Array.prototype.forEach.call(fileInput.files, addFromFile); fileInput.value = ""; };

    wrap.addEventListener("dragover", function (e) { e.preventDefault(); wrap.classList.add("drag-over"); });
    wrap.addEventListener("dragleave", function (e) { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove("drag-over"); });
    wrap.addEventListener("drop", function (e) {
      e.preventDefault(); wrap.classList.remove("drag-over");
      Array.prototype.forEach.call((e.dataTransfer || {}).files || [], addFromFile);
    });

    if (editing) wrap.querySelector(".cancel-btn").onclick = function () { if (opts.onCancel) opts.onCancel(); };

    wrap.querySelector(".post-btn").onclick = function () {
      const text = ta.value.trim();
      if (imageGen && !images.length) return uiAlert("Add your generated image first.");
      if (!text && !images.length) return uiAlert("Write something or add an image first.");
      if (editing) {
        // ⚠️ Use the LIVE note object, not the one captured when the modal opened. A background refresh
        // (common right after a picture change — the upload takes a few seconds) replaces every note in
        // DB.notes with a fresh copy, orphaning the captured reference. Editing the orphan looked like it
        // worked but saved nothing — that was the "I submit the edit and the text won't stay" bug.
        const n = DB.notes.find(function (x) { return x.id === opts.note.id; }) || opts.note;
        n.text = text; n.images = images.slice(); n.category = category; n.bug = isBug; n.updatedAt = Date.now();
        // "saver" credit: a note taker fixed SOMEONE ELSE'S needs-changes note (counts if it's later approved)
        if (isNoteTaker() && n.status === "needs_changes" && n.authorName !== me.name) {
          n.savedBy = me.name; n.savedByColor = me.color;
        }
        // an ADMIN personally fixing someone else's note = the author didn't get it right on their own.
        // Mark it "edited" so a later approve is a NORMAL approve — never 🔥 First-try.
        if (isAdmin() && n.authorName !== me.name) n.everReturned = true;
        // ANYONE fixing a needs-changes note sends it back to review (rejected is final, not editable)
        if (n.status === "needs_changes") {
          n.status = "pending"; n.approvedAt = null; n.changeReason = null;
          noteResubmits()[n.id] = Date.now(); // ping the admin: a fix is ready to re-review
        }
        logActivity("note_edited", "Edited “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id });
        Store.save(DB);
        if (opts.onSaved) opts.onSaved();
      } else {
        const author = authorOverride || me;
        const newId = uid();
        DB.notes.push({
          id: newId, tabId: tab.id, authorId: author.id, kind: kind,
          authorName: author.name, authorColor: author.color,
          text: text, images: images.slice(), category: (imageGen ? null : category), bug: (imageGen ? false : isBug),
          createdAt: Date.now(), updatedAt: null, order: -Date.now(),
          status: "pending", approvedAt: null, devStatus: "pending",
          comments: []
        });
        logActivity(imageGen ? "image_posted" : "note_created",
          (imageGen ? "Posted an image" : "Created note") + (text ? " “" + (text.length > 36 ? text.slice(0, 36) + "…" : text) + "”" : "") + (tab && tab.name ? " in " + tab.name : ""),
          { entity: "note", entityId: newId, who: author.name, whoColor: author.color });
        // if this was a "still broken" re-report, link it back so dev stats count the bounce
        if (prefillReReport) { reReports().push({ id: uid(), newNoteId: newId, origId: prefillReReport.origId, origFinishedBy: prefillReReport.origFinishedBy || null, at: Date.now() }); }
        Store.save(DB);
        ta.value = ""; images = []; renderThumbs(); clearDraft();
        ui.justPosted = newId;
        celebrate(imageGen ? "Nice — image posted! 🎨" : "Yay — note posted! ✨");
        render();
      }
    };
    return wrap;
  }

  // how many times a note has been bounced back (Needs Changes) — drives the "×2 / 2nd time" round
  function noteReturns() { DB.settings.noteReturns = DB.settings.noteReturns || {}; return DB.settings.noteReturns; }
  // when a needs-changes note is fixed & sent back to review — timestamp so admins get re-pinged each resubmit
  function noteResubmits() { DB.settings.noteResubmit = DB.settings.noteResubmit || {}; return DB.settings.noteResubmit; }
  function noteRound(n) { return (noteReturns()[n.id] || 0) + 1; } // 1 = first pass, 2 = resubmitted once, ...

  /* ----- Video example on a note (a Google Drive link) — settings blob, no DB column ----- */
  function noteVideos() { DB.settings.noteVideos = DB.settings.noteVideos || {}; return DB.settings.noteVideos; }
  function noteVideo(n) { return noteVideos()[n.id] || null; }
  // who requested a video → gets notified when it's actually uploaded (the request clears, so we stash it here)
  function videoFills() { DB.settings.videoFills = DB.settings.videoFills || {}; return DB.settings.videoFills; }
  function sendVideoExample(n) {
    uiPrompt({ title: "Send a video example", label: "Upload your clip to Google Drive, then paste the share link. They’ll get a clean ▶ button to watch it.", value: noteVideo(n) || "", placeholder: "https://drive.google.com/...", okLabel: "Attach video" }, function (v) {
      const url = (v || "").trim();
      const map = noteVideos();
      if (url) {
        const req = noteVideoReq(n);
        // if someone fulfilled another person's request, notify that requester
        if (req && req.by && req.by !== me.name) videoFills()[n.id] = { reqBy: req.by, by: me.name, at: Date.now() };
        map[n.id] = url; delete noteVideoReqs()[n.id]; toast("🎥 Video example attached");
        logActivity("video_sent", "Sent a video example on “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id });
      } else delete map[n.id];
      Store.save(DB); render();
    });
  }
  // "request a video" — flag a note so its author gets pinged to add a clip (clears once they do)
  function noteVideoReqs() { DB.settings.noteVideoReqs = DB.settings.noteVideoReqs || {}; return DB.settings.noteVideoReqs; }
  function noteVideoReq(n) { return noteVideoReqs()[n.id] || null; }
  function requestVideo(n) {
    noteVideoReqs()[n.id] = { by: me.name, byColor: me.color, at: Date.now() };
    Store.save(DB); toast("🎬 Video example requested"); render();
  }
  /* ----- chain related notes together — settings blob, no DB column ----- */
  function noteChainMap() { DB.settings.noteChains = DB.settings.noteChains || {}; return DB.settings.noteChains; }
  function noteChainId(n) { return noteChainMap()[n.id] || null; }
  function chainMembers(cid) { const m = noteChainMap(); return cid ? Object.keys(m).filter(function (k) { return m[k] === cid; }) : []; }
  // reorder a note list so chained notes sit together (anchored at the first member's spot)
  function clusterChains(list) {
    const out = [], placed = {};
    list.forEach(function (n) {
      if (placed[n.id]) return;
      const cid = noteChainId(n);
      if (cid) list.forEach(function (m) { if (!placed[m.id] && noteChainId(m) === cid) { out.push(m); placed[m.id] = true; } });
      else { out.push(n); placed[n.id] = true; }
    });
    return out;
  }
  function chainNotes(aId, bId) {
    if (aId === bId) return;
    const m = noteChainMap();
    if (m[aId] && m[bId] && m[aId] !== m[bId]) {            // both already chained → merge b's chain into a's
      const from = m[bId], to = m[aId];
      Object.keys(m).forEach(function (k) { if (m[k] === from) m[k] = to; });
    } else {
      const cid = m[aId] || m[bId] || uid();               // reuse an existing chain if either is in one
      m[aId] = cid; m[bId] = cid;
    }
    Store.save(DB);
  }
  function unchainNote(n) {
    const m = noteChainMap(); const cid = m[n.id]; delete m[n.id];
    const left = chainMembers(cid);
    if (left.length === 1) delete m[left[0]];               // a chain of one isn't a chain
    Store.save(DB); render();
  }
  // clean YouTube-style button — click opens the Drive link in a new tab
  // Turn a pasted share link into something we can PLAY inside the app. Handles the common ones
  // (Google Drive, YouTube, Loom, Vimeo, Streamable) + direct video files (.mp4/.webm/.mov…).
  function videoEmbed(url) {
    url = (url || "").trim();
    if (!url) return { kind: "none", src: url };
    let m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/i);
    if (m) return { kind: "iframe", src: "https://www.youtube.com/embed/" + m[1] };
    if (/drive\.google\.com/i.test(url)) { m = url.match(/\/d\/([\w-]+)/) || url.match(/[?&]id=([\w-]+)/); if (m) return { kind: "iframe", src: "https://drive.google.com/file/d/" + m[1] + "/preview" }; }
    m = url.match(/loom\.com\/(?:share|embed)\/([\w-]+)/i);
    if (m) return { kind: "iframe", src: "https://www.loom.com/embed/" + m[1] };
    m = url.match(/streamable\.com\/(?:e\/)?([\w-]+)/i);
    if (m) return { kind: "iframe", src: "https://streamable.com/e/" + m[1] };
    m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
    if (m) return { kind: "iframe", src: "https://player.vimeo.com/video/" + m[1] };
    if (/\.(mp4|webm|ogg|ogv|mov|m4v)(\?|#|$)/i.test(url)) return { kind: "video", src: url };
    return { kind: "none", src: url };
  }
  // play a video in a modal, with a Fullscreen button (and a fallback to open it in a new tab)
  function openVideoPlayer(url) {
    const info = videoEmbed(url);
    const card = el('<div class="modal-card video-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>▶ Video</strong></div>'));
    const stage = el('<div class="video-stage"></div>');
    if (info.kind === "iframe") {
      const f = el('<iframe class="video-frame" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe>');
      f.setAttribute("frameborder", "0"); f.src = info.src; stage.appendChild(f);
    } else if (info.kind === "video") {
      const v = el('<video class="video-frame" controls autoplay playsinline></video>'); v.src = info.src; stage.appendChild(v);
    } else {
      stage.appendChild(el('<div class="video-noembed">This link can’t be played inside the app — use “Open in new tab”.</div>'));
    }
    card.appendChild(stage);
    const actions = el('<div class="modal-actions video-actions"></div>');
    if (info.kind !== "none") {
      const fs = el('<button class="ghost-btn" type="button">⛶ Fullscreen</button>');
      fs.onclick = function () {
        const v = stage.querySelector("video");
        if (v && v.webkitEnterFullscreen) { v.webkitEnterFullscreen(); return; } // iPhone: video goes fullscreen natively
        if (document.fullscreenElement) { (document.exitFullscreen || function () {}).call(document); return; }
        const req = stage.requestFullscreen || stage.webkitRequestFullscreen;
        if (req) req.call(stage); else if (v && v.requestFullscreen) v.requestFullscreen();
      };
      actions.appendChild(fs);
    }
    const openTab = el('<button class="ghost-btn" type="button">↗ Open in new tab</button>');
    openTab.onclick = function () { window.open(url, "_blank", "noopener"); };
    actions.appendChild(openTab);
    const closeBtn = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
    actions.appendChild(closeBtn);
    card.appendChild(actions);
    const close = openModal(card);
    closeBtn.onclick = close;
  }
  function buildVideoExample(url, label, onRemove) {
    const vid = el('<button class="vidx-btn" type="button"><span class="vidx-play">▶</span><span class="vidx-lbl">' + esc(label || "Watch video example") + "</span></button>");
    // open in a NEW TAB (Google Drive / YouTube / wherever the link lives) instead of the in-app player —
    // people can watch + pause over there and keep using the app in this tab. (openVideoPlayer kept for later.)
    vid.onclick = function (e) { e.stopPropagation(); window.open(url, "_blank", "noopener"); };
    if (!onRemove) return vid;
    // admins get a visible ✕ to pull a video someone attached (works on the board too, not just right-click)
    const wrap = el('<div class="vidx-wrap"></div>');
    wrap.appendChild(vid);
    const x = el('<button class="vidx-rm" type="button" title="Remove this video">✕</button>');
    x.onclick = function (e) { e.stopPropagation(); onRemove(); };
    wrap.appendChild(x);
    return wrap;
  }
  // remover passed to buildVideoExample for admins (null for everyone else)
  function videoRemover(n) { return isAdmin() ? function () { delTomb("noteVideos", n.id); delete noteVideos()[n.id]; Store.save(DB); render(); toast("🎥 Video removed"); } : null; }

  /* ----- Replies on notes (a little chat under each note) — settings blob, no DB column ----- */
  function allReplies() { DB.settings.noteReplies = DB.settings.noteReplies || {}; return DB.settings.noteReplies; }
  function noteReplies(id) { return allReplies()[id] || []; }
  function addNoteReply(n, text, images) {
    const map = allReplies();
    const reply = { id: uid(), by: me.name, byColor: me.color, text: text, images: (images || []).slice(), at: Date.now() };
    (map[n.id] = map[n.id] || []).push(reply);
    // an ADMIN clarifying someone's still-pending note = the note needed help → later approve is a NORMAL
    // approve, never 🔥 First-try. (Comments AFTER a decision don't touch the badge — only pending ones.)
    if (isAdmin() && n.authorName !== me.name && n.status === "pending") n.everReturned = true;
    // show it in the Command Center Live Feed (clickable → jumps to the note)
    const snip = (text || "").trim();
    logActivity("note_reply", "Replied on “" + noteSnippet(n) + "”" + (snip ? ": " + esc(snip.length > 40 ? snip.slice(0, 40) + "…" : snip) : " (picture)"), { entity: "note", entityId: n.id });
    Store.save(DB);
    return reply;
  }
  function deleteNoteReply(n, replyId) {
    const map = allReplies();
    // tombstone the id so the cross-device merge can never resurrect a deleted comment
    DB.settings.noteRepliesDel = DB.settings.noteRepliesDel || [];
    if (DB.settings.noteRepliesDel.indexOf(replyId) < 0) DB.settings.noteRepliesDel.push(replyId);
    if (map[n.id]) { map[n.id] = map[n.id].filter(function (r) { return r.id !== replyId; }); Store.save(DB); }
  }
  // does this note have a reply from someone other than the given name? (for notifying the author)
  function hasReplyFromOthers(n, name) { return noteReplies(n.id).some(function (r) { return r.by !== name; }); }
  // A reply only hits the notification center if it ASKS something — a "?" in the text.
  // No question mark = it's just an FYI note for the coder, not something the author needs to act on.
  function replyPings(r) { return /\?/.test((r && r.text) || ""); }
  // The reply that should notify ME on note n (or null). I get pinged when someone else's reply is
  //  (a) a question (has a "?"), OR
  //  (b) any reply that came AFTER a question I asked in this thread — i.e. they're answering me.
  // Plain back-and-forth that has nothing to do with a question I care about stays quiet.
  function threadPingsMe(n) {
    const reps = noteReplies(n.id);
    if (!reps.length) return null;
    // admins run the pipeline, so they're "in" every thread — they get pinged on any note's questions/replies
    // (e.g. a dev asking about a note the admin approved). The note's author is always in their own thread.
    const iIn = isAdmin() || n.authorName === me.name || reps.some(function (r) { return r.by === me.name; });
    if (!iIn) return null;
    const myQAt = reps.reduce(function (m, r) { return (r.by === me.name && replyPings(r)) ? Math.max(m, r.at) : m; }, 0);
    const others = reps.filter(function (r) { return r.by !== me.name; });
    if (!others.length) return null;
    const last = others[others.length - 1];
    if (replyPings(last) || (myQAt > 0 && last.at > myQAt)) return last;
    return null;
  }
  // notifications a person has personally dismissed (per account, keyed the same way the badge is).
  // Keyed to the latest reply time so a BRAND-NEW reply un-dismisses it and pings again.
  // ── BRAND-NEW dismiss engine — backed by its OWN table (notif_dismissed) ─────────────────────────────
  // A dismiss is now ONE tiny, independent row write. It does NOT ride on the shared settings blob, so it
  // can't be lost to a save race, a size limit, or a blocked note. `_notifDismissLive` is the in-memory
  // lookup (loaded from the table on every load, add-only). The old blob copy is kept ONLY as a read
  // fallback for anyone whose device hasn't loaded the table yet — new dismissals go straight to the table.
  function notifDismissed() { DB.settings.notifDismiss = DB.settings.notifDismiss || {}; DB.settings.notifDismiss[me.id] = DB.settings.notifDismiss[me.id] || {}; return DB.settings.notifDismiss[me.id]; }
  function isNotifDismissed(key) { return !!(key && (_notifDismissLive[key] || (DB.settings.notifDismiss && DB.settings.notifDismiss[me.id] && DB.settings.notifDismiss[me.id][key]))); }
  // write one (or many) dismissals to their own table. Reliable single-row writes; falls back to a console
  // note (and the blob) if the table isn't created yet.
  function writeDismissals(keys) {
    if (!me || !keys.length) return;
    const rows = keys.map(function (k) { return { user_id: me.id, notif_key: k }; });
    try {
      const p = sb.from("notif_dismissed").upsert(rows);
      if (p && p.then) p.then(function (r) {
        if (r && r.error) {
          console.warn("notif_dismissed write failed (run supabase-schema-notif-dismissed.sql):", r.error.message);
          // table missing → fall back to the old blob path so dismiss still works until the SQL is run
          keys.forEach(function (k) { notifDismissed()[k] = true; });
          if (_viewAs) flushSettings(); else Store.save(DB);
        }
      });
    } catch (e) {
      keys.forEach(function (k) { notifDismissed()[k] = true; });
      if (_viewAs) flushSettings(); else Store.save(DB);
    }
  }
  function dismissNotif(key) {
    if (!key) return;
    _notifDismissLive[key] = true;   // instant, local — the card disappears now
    writeDismissals([key]);          // persist as its own row (independent of everything else)
    updateNavBadges(); renderRejections();
  }
  // dismiss a whole batch at once (the "Clear all" button)
  function dismissMany(keys) {
    if (!keys || !keys.length) return;
    keys.forEach(function (k) { if (k) _notifDismissLive[k] = true; });
    writeDismissals(keys.filter(Boolean));
    updateNavBadges(); renderRejections();
  }
  function replyNotifKey(n) { const t = threadPingsMe(n); return t ? ("reply-" + n.id + "-" + t.at) : null; }
  // a chain of replies + an inline box, shown under a note (or a dev task) when opened
  function buildReplyPanel(n, opts) {
    opts = opts || {};
    const wrap = el('<div class="reply-panel"></div>');
    wrap.addEventListener("click", function (e) { e.stopPropagation(); }); // don't open the task detail when typing
    if (opts.header) wrap.appendChild(el('<div class="task-attach-head">' + opts.header + "</div>"));
    const list = el('<div class="reply-list"></div>');
    const reps = noteReplies(n.id);
    if (!reps.length) list.appendChild(el('<div class="reply-empty">No replies yet — say something 👇</div>'));
    reps.forEach(function (r) {
      // devs see the message but not who wrote it (internal names aren't shown on the dev side)
      const dot = isDev() ? "" : '<span class="user-dot" style="background:' + (r.byColor || "#5b8cff") + '"></span>';
      const meta = isDev() ? fmtDateTime(r.at) : "<b>" + esc(r.by) + "</b> · " + fmtDateTime(r.at);
      const row = el('<div class="reply-row">' + dot + '<div class="reply-main"><div class="reply-meta">' + meta + "</div></div></div>");
      const main = row.querySelector(".reply-main");
      if (r.text) { const body = el('<div class="reply-text"></div>'); body.textContent = r.text; main.appendChild(body); }
      (r.images || []).forEach(function (src) {
        const im = el('<img class="reply-img" src="' + esc(src) + '" />');
        im.onclick = function (e) { e.stopPropagation(); openLightbox(src); };
        main.appendChild(im);
      });
      if (isAdmin() || r.by === me.name) {
        const del = el('<button class="reply-del" type="button" title="Delete">✕</button>');
        del.onclick = function () { deleteNoteReply(n, r.id); render(); };
        row.appendChild(del);
      }
      list.appendChild(row);
    });
    wrap.appendChild(list);
    const box = el('<div class="reply-box"></div>');
    const inp = el('<input class="reply-input text-input" type="text" placeholder="Write a reply… end with a ? to ping their notifications" />');
    const send = el('<button class="primary-btn reply-send" type="button" style="margin-top:0">Reply</button>');
    let imgs = [];
    // paste-only image tray — no big ＋ box taking space; thumbnails appear only after you paste
    const tray = el('<div class="reply-tray"></div>');
    function drawTray() {
      tray.innerHTML = "";
      imgs.forEach(function (src, idx) {
        const w = el('<div class="reply-thumb"><img src="' + esc(src) + '" /></div>');
        const rm = el('<button class="reply-thumb-rm" type="button" title="Remove">✕</button>');
        rm.onclick = function () { imgs.splice(idx, 1); drawTray(); };
        w.appendChild(rm); tray.appendChild(w);
      });
    }
    function submit() {
      const t = inp.value.trim();
      if (!t && !imgs.length) return;
      ui.replyFocusId = n.id;
      const pics = imgs.slice();
      const reply = addNoteReply(n, t, pics);
      // upload any pasted pictures, then swap the data URLs for storage links
      pics.forEach(function (src, i) {
        if (typeof src === "string" && src.indexOf("data:") === 0) {
          uploadAMImage(src).then(function (url) { reply.images[i] = url; Store.save(DB); if (ui.view) render(); }).catch(function () {});
        }
      });
      render();
      if (opts.onReply) opts.onReply(); // e.g. refresh the detail modal so the new reply shows there too
    }
    send.onclick = submit;
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    // paste a picture straight into the reply box
    inp.addEventListener("paste", function (e) {
      const items = (e.clipboardData || {}).items || [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image") === 0) {
          e.preventDefault();
          const fr = new FileReader(); fr.onload = function (ev) { imgs.push(ev.target.result); drawTray(); }; fr.readAsDataURL(items[i].getAsFile());
        }
      }
    });
    box.appendChild(inp); box.appendChild(send);
    wrap.appendChild(box);
    wrap.appendChild(tray);
    // ONLY focus the note you just opened — otherwise multiple open panels fight over focus and
    // your comment lands in the wrong note's box
    if (ui.replyFocusId === n.id) { ui.replyFocusId = null; setTimeout(function () { inp.focus(); }, 0); }
    return wrap;
  }

  function buildNoteCard(n, opts) {
    opts = opts || {};
    const st = STATUS[n.status] || STATUS.pending;
    // show the review round (×2, ×3…) only on a re-review — i.e. a PENDING note that was bounced
    // and fixed. The "Needs Changes" state itself never shows ×N (that was reading as ×2 first time).
    const _ret = noteReturns()[n.id] || 0;
    const _roundTxt = (_ret >= 1 && n.status === "pending") ? ' <span class="round-badge">×' + (_ret + 1) + "</span>" : "";
    // a pending note that's waiting on a requested video shows "Waiting for video" instead of "Pending"
    const _waitVid = n.status === "pending" && !!noteVideoReq(n) && !noteVideo(n);
    const _unsure = n.status === "pending" && noteUnsure(n); // admin parked it as "not sure yet"
    const _minor = noteMinor(n); // approved as "minor" — counts as approved but NOT as a first-try
    const mine = n.authorName === me.name;
    // Needs Changes = anyone can fix it. Rejected = final/dead (note takers can't edit). Admin can always edit.
    const canEdit = isAdmin() || (isNoteTaker() && (n.status === "needs_changes" || (mine && n.status !== "rejected")));
    // note takers can remove their own notes — but NOT rejected ones (those stay as a record; only admin clears them)
    const canDelete = isNoteTaker() && mine && n.status !== "rejected";

    const _chainId = noteChainId(n);
    const card = el('<div class="note-card sticky' + (n.pinned ? " pinned" : "") + (ui.justPosted === n.id ? " note-justposted" : "") + (ui.justApproved === n.id ? " note-justapproved" : "") + (ui.chaining === n.id ? " chain-anchor" : "") + (ui.chainHL && _chainId === ui.chainHL ? " chain-hl" : "") + '"></div>');
    if (ui.justPosted === n.id) ui.justPosted = null; // animate once
    if (ui.justApproved === n.id) ui.justApproved = null; // flash where it moved to, once
    card.style.background = amTint(n.authorColor); // sticky-note paper in the author's color

    const head = el(
      '<div class="note-head">' +
        (opts.draggable ? '<span class="note-grip" title="Drag to reorder">⠿</span>' : "") +
        '<span class="user-dot" style="background:' + (n.authorColor || "#5b8cff") + '"></span>' +
        '<span class="note-author">' + esc(n.authorName) + '</span>' +
        '<span class="note-time">' + fmtDateTime(n.createdAt) + (!isDev() && n.kind !== "image_gen" && catLabel(n.category) ? " · " + esc(catLabel(n.category)) : "") + '</span>' +
        (n.updatedAt ? '<span class="note-edited">(edited)</span>' : '') +
        (n.pinned ? '<span class="pin-badge">📌 Pinned</span>' : '') +
        // first-try replaces the green "Approved" entirely — it's either/or
        (n.status === "approved" && !n.everReturned ? '' : (_unsure ? '<span class="status-badge status-unsure">🤔 Not sure yet</span>' : (_waitVid ? '<span class="status-badge status-waitvid">🎬 Waiting for video</span>' : '<span class="status-badge ' + st.cls + '">' + st.label + _roundTxt + '</span>'))) +
        (n.status === "approved" && !n.everReturned && !_minor ? '<span class="ft-badge">🔥 First-try approved</span>' : '') +
        (n.status === "approved" && !n.everReturned && _minor ? '<span class="minor-badge">✅ Approved · minor</span>' : '') +
        (n.status === "approved" && n.everReturned ? '<span class="edit-badge">✏️ Approved after edits' + (n.savedBy ? " · " + esc(n.savedBy) : "") + '</span>' : '') +
        (n.bug ? '<span class="bug-badge">🐛 Small Bug</span>' : '') +
        (n.status === "approved" && n.devStatus && n.devStatus !== "pending" ? '<span class="devbadge ' + DEV_STATUS[n.devStatus].cls + '">Dev: ' + DEV_STATUS[n.devStatus].label + '</span>' : '') +
      '</div>'
    );
    if (n.status === "needs_changes") { const r = buildReasonEl(n); if (r) head.appendChild(r); }
    card.appendChild(head);

    if (n.text) { const b = el('<div class="note-text"></div>'); b.textContent = n.text; card.appendChild(b); }
    (n.images || []).forEach(function (src) {
      const img = el('<img class="note-img" src="' + src + '" />');
      img.onclick = function () { openLightbox(src, { onDraw: adminDrawOn(n, src) }); };
      card.appendChild(img);
    });

    // a video example someone attached (Google Drive) — clean ▶ button, opens in a new tab
    const _vidx = noteVideo(n);
    if (_vidx) card.appendChild(buildVideoExample(_vidx, null, videoRemover(n)));
    else { const _vreq = noteVideoReq(n); if (_vreq) card.appendChild(el('<div class="vidreq-flag">🎬 Video example requested' + (_vreq.by ? " by " + esc(_vreq.by) : "") + " — add one with “Send video example”</div>")); }

    if (n.status === "rejected" && n.rejectReason) {
      const rn = el('<div class="reject-note"><strong>🚫 Why this was rejected:</strong> </div>');
      const span = document.createElement("span"); span.textContent = n.rejectReason; rn.appendChild(span);
      card.appendChild(rn);
    }

    // admin feedback on an image post (right-click → leave feedback)
    const fb = imgFeedback(n);
    if (fb && fb.text) {
      const fbEl = el('<div class="img-feedback"><span class="img-feedback-tag">🛠 Admin feedback</span> </div>');
      const span = document.createElement("span"); span.textContent = fb.text; fbEl.appendChild(span);
      card.appendChild(fbEl);
    }

    if (n.mentions && n.mentions.length) {
      const mw = el('<div class="note-mentions"></div>');
      n.mentions.forEach(function (nm) { const chip = el('<span class="mention-chip"></span>'); chip.textContent = "🔔 @" + nm; mw.appendChild(chip); });
      card.appendChild(mw);
    }

    // someone other than the author suggested a reworded version
    const imp = noteImprovement(n);
    if (imp) {
      const ib = el('<div class="note-improvement"></div>');
      ib.appendChild(el('<div class="imp-head">✍️ Improvement by <b>' + esc(imp.by) + "</b>" + (imp.reason ? " · " + esc(imp.reason) : "") + "</div>"));
      const it = el('<div class="imp-text"></div>'); it.textContent = imp.text; ib.appendChild(it);
      if (isAdmin()) {
        const row = el('<div class="imp-actions"></div>');
        const ai = el('<button class="review-btn approve" type="button">✓ Approve improvement</button>');
        ai.onclick = function () { n.text = imp.text; n.authorName = imp.by; n.authorColor = imp.byColor; logActivity("improvement_approved", "Approved " + esc(imp.by) + "’s reword of “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id }); setNoteImprovement(n.id, null); setStatus(n, "approved"); };
        const ao = el('<button class="ghost-btn" type="button">Approve original instead</button>');
        ao.onclick = function () { setNoteImprovement(n.id, null); setStatus(n, "approved"); };
        const dx = el('<button class="ghost-btn" type="button">Dismiss</button>');
        dx.onclick = function () { setNoteImprovement(n.id, null); Store.save(DB); render(); };
        row.appendChild(ai); row.appendChild(ao); row.appendChild(dx); ib.appendChild(row);
      }
      card.appendChild(ib);
    }

    const actions = el('<div class="note-actions"></div>');
    if (canEdit) { const e = el('<button class="ghost-btn" type="button">Edit</button>'); e.onclick = function () { editNote(n); }; actions.appendChild(e); }
    // replies — a little chat under the note (right-click also opens it). Badge shows the count.
    const _repN = noteReplies(n.id).length;
    if (!isDev() || _repN) {
      const rb = el('<button class="ghost-btn reply-toggle" type="button">💬' + (_repN ? ' <span class="reply-count">' + _repN + "</span>" : " Reply") + "</button>");
      rb.onclick = function () { ui.replyOpen = ui.replyOpen || {}; const willOpen = !ui.replyOpen[n.id]; ui.replyOpen[n.id] = willOpen; if (willOpen) ui.replyFocusId = n.id; render(); };
      actions.appendChild(rb);
    }
    // once a video is attached the buttons disappear — the clean ▶ play button up top IS the video.
    // (replace / remove it via right-click on the note.) Until then, offer to send or request one.
    if (!isDev() && !noteVideo(n)) {
      const vb = el('<button class="ghost-btn" type="button">🎥 Send video example</button>');
      vb.onclick = function () { sendVideoExample(n); };
      actions.appendChild(vb);
      const reqb = el('<button class="ghost-btn" type="button">🎬 ' + (noteVideoReq(n) ? "Video requested" : "Request video") + "</button>");
      reqb.onclick = function () { requestVideo(n); };
      actions.appendChild(reqb);
    }

    if (isAdmin() && n.status === "approved") {
      // an approved note can always be undone (admin only)
      actions.appendChild(el('<span class="spacer"></span>'));
      const un = el('<button class="ghost-btn" type="button">↩ Un-approve</button>');
      un.onclick = function () { uiConfirm("Move this back to Pending Review?", function () { unapproveNote(n); }, { title: "Un-approve", okLabel: "Un-approve" }); };
      const nc = el('<button class="review-btn needs" type="button">⚠ Needs Changes</button>'); nc.onclick = function () { setStatus(n, "needs_changes"); };
      const rj = el('<button class="ghost-btn btn-reject" type="button">Reject</button>'); rj.onclick = function () { rejectNote(n); };
      actions.appendChild(un); actions.appendChild(nc); actions.appendChild(rj);
    } else if (isAdmin()) {
      actions.appendChild(el('<span class="spacer"></span>'));
      const ap = el('<button class="review-btn approve" type="button">✓ Approve → Dev Queue</button>'); ap.onclick = function () { setStatus(n, "approved"); };
      const nc = el('<button class="review-btn needs" type="button">⚠ Needs Changes</button>'); nc.onclick = function () { setStatus(n, "needs_changes"); };
      const rj = el('<button class="ghost-btn btn-reject" type="button">Reject</button>'); rj.onclick = function () { rejectNote(n); };
      actions.appendChild(ap); actions.appendChild(nc); actions.appendChild(rj);
    }
    if (canDelete || (isAdmin() && opts.adminDelete)) {
      const d = el('<button class="ghost-btn btn-reject" type="button">Delete</button>');
      d.onclick = function () { deleteNote(n); };
      actions.appendChild(d);
    }
    card.appendChild(actions);

    // comments visible to admin (developers leave clarifications here)
    if (isAdmin() && n.comments && n.comments.length) {
      const cc = el('<div class="note-comments"></div>');
      cc.appendChild(el('<h4 style="margin:0 0 6px;font-size:11px;color:var(--muted)">💬 Developer comments</h4>'));
      n.comments.forEach(function (cm) { cc.appendChild(renderComment(cm)); });
      card.appendChild(cc);
    }

    // reply chain opens under the note when toggled
    if (ui.replyOpen && ui.replyOpen[n.id]) card.appendChild(buildReplyPanel(n));

    // right-click menu: reply (everyone but devs) + suggest-improvement (non-authors) + admin tools
    const canSuggest = !mine && !isDev() && n.status === "pending" && (isNoteTaker() || isAssetManager() || isAdmin());
    // Right-click menu — kept lean. (Chain lives on the Dev Board, Reply has its own 💬 button,
    // and Favorite is in Settings — so those are intentionally not here.)
    {
      card.addEventListener("contextmenu", function (e) {
        const items = [];
        // if this card is showing in the Notifications tab, ANYONE can right-click → Dismiss it (gone forever)
        if (card._notifKey) items.push({ label: "✕ Dismiss this notification", onClick: function () { dismissNotif(card._notifKey); } });
        // anyone can grab a direct link to this note to drop in Discord
        items.push({ label: "🔗 Copy link to this note", onClick: function () { copyLink(deepLinkFor({ noteId: n.id }), "opens this note"); } });
        if (isAdmin()) {
          // 🤔 Not sure yet — park a pending note you're undecided on (toggles back to Pending)
          if (n.status === "pending" && n.kind !== "image_gen") {
            items.push({ label: noteUnsure(n) ? "↩ Back to Pending Review" : "🤔 Not sure yet", onClick: function () { toggleUnsure(n); } });
          }
          if (n.status !== "approved" && n.kind !== "image_gen") items.push({ label: "✅ Minor approve (skips first-try)", onClick: function () { minorApprove(n); } });
          if (n.kind === "image_gen") items.push({ label: (imgFeedback(n) ? "📝 Edit admin feedback" : "📝 Leave admin feedback"), onClick: function () { openImgFeedback(n); } });
        }
        // manage an attached video example (the buttons are hidden once a video is on the note)
        if (!isDev() && noteVideo(n)) {
          items.push({ label: "🎥 Replace video example", onClick: function () { sendVideoExample(n); } });
          items.push({ label: "🗑 Remove video example", onClick: function () { delTomb("noteVideos", n.id); delete noteVideos()[n.id]; Store.save(DB); render(); } });
        }
        if (canSuggest) items.push({ label: "✍️ Suggest an improvement", onClick: function () { openImprovement(n); } });
        if (isAdmin()) items.push({ label: "🗑 Delete note (forever)", danger: true, onClick: function () { deleteNote(n); } });
        if (!items.length) return; // nothing to show — let the global right-click handler run
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, items);
      });
    }

    // drag to reorder within the tab (notes view only).
    // The card is draggable ONLY while the mouse is pressed on the ⠿ grip — before, the WHOLE card was
    // draggable, so trying to highlight/copy the note's text started a drag instead. Now text selects
    // normally anywhere on the card, and reordering happens by grabbing the ⠿.
    if (opts.draggable) {
      const grip = card.querySelector(".note-grip");
      if (grip) {
        grip.addEventListener("mousedown", function () { card.setAttribute("draggable", "true"); });
        card.addEventListener("mouseup", function () { card.removeAttribute("draggable"); });
      }
      card.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", n.id); e.dataTransfer.effectAllowed = "move"; card.classList.add("dragging"); });
      card.addEventListener("dragend", function () { card.removeAttribute("draggable"); card.classList.remove("dragging", "drop-before", "drop-after"); });
      card.addEventListener("dragover", function (e) {
        e.preventDefault();
        const rect = card.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        card.classList.toggle("drop-before", before);
        card.classList.toggle("drop-after", !before);
      });
      card.addEventListener("dragleave", function () { card.classList.remove("drop-before", "drop-after"); });
      card.addEventListener("drop", function (e) {
        e.preventDefault();
        const id = e.dataTransfer.getData("text/plain");
        const rect = card.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        card.classList.remove("drop-before", "drop-after");
        reorderNotes(id, n.id, before);
      });
    }
    return card;
  }

  // second oval next to "Needs Changes": admin picks a reason, everyone sees it
  // image-gen feedback is different (less/more colors, zoom, etc.) — usually "Other"
  function reasonsFor(n) {
    return n.kind === "image_gen"
      ? ["Less colors", "More colors", "More zoomed in", "Less zoomed", "More detail", "Wrong style", "Other"]
      : CHANGE_REASONS.concat(["Other"]);
  }
  function buildReasonEl(n) {
    if (isAdmin()) {
      const reasons = reasonsFor(n);
      const sel = el('<select class="reason-select"><option value="">Pick reason…</option></select>');
      let found = false;
      reasons.forEach(function (r) {
        const o = el("<option></option>"); o.value = r; o.textContent = r;
        if (n.changeReason === r) { o.selected = true; found = true; }
        sel.appendChild(o);
      });
      if (n.changeReason && !found) { // a custom "Other" message — show it selected
        const o = el("<option></option>"); o.value = "__custom"; o.textContent = n.changeReason; o.selected = true; sel.appendChild(o);
      }
      sel.onclick = function (e) { e.stopPropagation(); };
      sel.onchange = function () {
        const v = sel.value;
        if (v === "Other") {
          uiPrompt({ title: "Custom reason", label: "Type exactly what needs changing", placeholder: "e.g. less colors, more zoomed in...", multiline: true, okLabel: "Set reason" }, function (txt) {
            n.changeReason = (txt || "").trim() || "Other"; Store.save(DB); render();
          });
        } else if (v !== "__custom") { n.changeReason = v || null; Store.save(DB); render(); }
      };
      return sel;
    }
    if (!n.changeReason) return null;
    return el('<span class="status-badge reason-badge">' + esc(n.changeReason) + "</span>");
  }

  function editNote(n) {
    const tab = DB.tabs.find(function (t) { return t.id === n.tabId; });
    if (!tab) return;
    const body = $("#edit-body");
    body.innerHTML = "";
    body.appendChild(buildComposer(tab, {
      note: n,
      onSaved: function () { closeEditModal(); render(); },
      onCancel: closeEditModal
    }));
    $("#edit-modal").classList.remove("hidden");
  }
  function closeEditModal() { $("#edit-modal").classList.add("hidden"); $("#edit-body").innerHTML = ""; }
  function rejectNote(n) {
    uiPrompt({
      title: "Reject note",
      label: "Why is this rejected? This becomes a learning note for the game producer.",
      placeholder: "Explain what was wrong so they can improve next time...",
      value: n.rejectReason || "",
      multiline: true,
      okLabel: "Reject note",
      danger: true
    }, function (reason) {
      // resolve the LIVE note — typing the reason takes time, a background refresh may have swapped it
      n = DB.notes.find(function (x) { return x.id === n.id; }) || n;
      n.status = "rejected"; n.approvedAt = null; n.changeReason = null;
      n.rejectReason = (reason || "").trim();
      Store.save(DB); render();
    });
  }
  function deleteNote(n) {
    uiConfirm("Delete this note forever? This can’t be undone — it disappears for everyone.", function () {
      DB.notes = DB.notes.filter(function (x) { return x.id !== n.id; });
      // clean up the note's linked extras so nothing dangles in the settings blob
      [allReplies(), noteVideos(), noteVideoReqs(), videoFills(), noteReturns(), noteResubmits(), noteMinorMap(), noteUnsureMap(), noteChainMap()].forEach(function (m) { delete m[n.id]; });
      Store.save(DB); render();
    }, { title: "Delete note", okLabel: "Delete forever", danger: true });
  }
  function noteMinorMap() { DB.settings.noteMinor = DB.settings.noteMinor || {}; return DB.settings.noteMinor; }
  function noteMinor(n) { return !!noteMinorMap()[n.id]; }
  function minorApprove(n) { setStatus(n, "approved", { minor: true }); } // approve a tiny fix without padding their first-try stat
  // "Not sure yet" — admin parks a pending note they're undecided on (settings blob, no DB column)
  function noteUnsureMap() { DB.settings.noteUnsure = DB.settings.noteUnsure || {}; return DB.settings.noteUnsure; }
  // entries are { on: true/false, at: Date.now() } so the cross-device merge keeps the NEWEST decision —
  // plain `true` + delete used to get overwritten by any teammate's stale save ("not sure isn't sticking").
  // Old saves were a bare `true`; the reader accepts both shapes.
  function noteUnsure(n) { const v = noteUnsureMap()[n.id]; return v === true || !!(v && v.on); }
  function toggleUnsure(n) { noteUnsureMap()[n.id] = { on: !noteUnsure(n), at: Date.now() }; Store.save(DB); render(); }
  function setStatus(n, status, opts) {
    opts = opts || {};
    // ⚠️ act on the LIVE note. The button holding `n` may predate a background refresh that replaced
    // DB.notes — approving the orphaned copy looked done but saved nothing ("approve didn't stick").
    n = DB.notes.find(function (x) { return x.id === n.id; }) || n;
    n.status = status;
    delete noteResubmits()[n.id]; // the admin is acting on it now — clear the "resubmitted, re-review me" ping
    if (noteUnsure(n)) noteUnsureMap()[n.id] = { on: false, at: Date.now() }; // decision made — timestamped OFF beats any stale device's copy
    if (status === "approved") {
      n.approvedAt = Date.now(); if (!n.devStatus) n.devStatus = "pending"; ui.justApproved = n.id;
      if (opts.minor) noteMinorMap()[n.id] = true; else delete noteMinorMap()[n.id]; // normal approve = counts; minor = doesn't
      delete videoFills()[n.id]; // you approved it → you've seen any video you asked for; clear that notification
    } else { n.approvedAt = null; delete noteMinorMap()[n.id]; }
    if (status === "needs_changes") { n.everReturned = true; noteReturns()[n.id] = (noteReturns()[n.id] || 0) + 1; } // bounced (hurts first-try rate); bump the round count
    if (status !== "needs_changes") n.changeReason = null; // reason only applies to needs-changes
    if (status !== "rejected") n.rejectReason = null;
    const noteCtx = { entity: "note", entityId: n.id };
    if (status === "approved") { logActivity("note_approved", "Approved “" + noteSnippet(n) + "”", noteCtx); } // (one entry — no separate "sent to dev" line)
    else if (status === "needs_changes") logActivity("note_needs", "Marked “" + noteSnippet(n) + "” Needs Changes", noteCtx);
    else if (status === "rejected") logActivity("note_rejected", "Rejected “" + noteSnippet(n) + "”", noteCtx);
    Store.save(DB); render();
  }
  function noteSnippet(n) { const t = (n.text || "").trim(); return t ? (t.length > 36 ? t.slice(0, 36) + "…" : t) : (n.kind === "image_gen" ? "image post" : "note"); }
  // record when a task changes dev-board column — powers Command Center "stuck" / "finished today"
  // (lives in the settings blob so it needs no new DB column)
  function recordDevMove(n, colKey) {
    DB.settings.devActivity = DB.settings.devActivity || {};
    const prev = DB.settings.devActivity[n.id] || {};
    DB.settings.devActivity[n.id] = { status: colKey, at: Date.now(), by: me.name, byColor: me.color, seenLive: false, firstApprovedAt: prev.firstApprovedAt || n.approvedAt || Date.now() };
    const a = colKey === "in_progress" ? "dev_in_progress" : (colKey === "finished" ? "dev_finished" : "dev_pending");
    logActivity(a, (ACTIVITY_META[a].txt) + ": “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id });
  }
  function noteDevAct(n) { return (DB.settings.devActivity || {})[n.id] || null; }
  function devBlockedMap() { DB.settings.devBlocked = DB.settings.devBlocked || {}; return DB.settings.devBlocked; }
  // recently-approved notes get a 5s undo window before they sink to the bottom (admin view)
  function inGrace(n) { return n.status === "approved" && n.approvedAt && (Date.now() - n.approvedAt) < GRACE_MS; }
  function unapproveNote(n) {
    n.status = "pending"; n.approvedAt = null;
    logActivity("note_unapproved", "Un-approved “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id });
    Store.save(DB); render();
  }
  // improvements live in the settings blob (no new DB column needed)
  // admin feedback on an image post (shown on the card like prompt-feed feedback)
  function imgFeedback(n) { return (DB.settings.imgFeedback || {})[n.id]; }
  function openImgFeedback(n) {
    uiPrompt({ title: "Admin feedback", label: "What’s the problem with this image? Everyone sees it on the post.", value: (imgFeedback(n) || {}).text || "", placeholder: "e.g. too dark, wrong style, add the logo…", multiline: true, okLabel: "Save feedback" }, function (txt) {
      DB.settings.imgFeedback = DB.settings.imgFeedback || {};
      txt = (txt || "").trim();
      if (txt) DB.settings.imgFeedback[n.id] = { text: txt, by: me.name, at: Date.now() };
      else delete DB.settings.imgFeedback[n.id];
      Store.save(DB); render();
    });
  }
  function noteImprovement(n) { return (DB.settings.improvements || {})[n.id]; }
  function setNoteImprovement(id, val) { DB.settings.improvements = DB.settings.improvements || {}; if (val) DB.settings.improvements[id] = val; else delete DB.settings.improvements[id]; }
  function openImprovement(n) {
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Suggest an improvement</strong></div>'));
    card.appendChild(el('<p class="prompt-label">Reword it better. The admin can approve your version or the original — whoever’s gets approved gets the credit.</p>'));
    const ta = el('<textarea class="prompt-input prompt-area"></textarea>'); ta.value = n.text || ""; card.appendChild(ta); autoGrowTA(ta, 120);
    card.appendChild(el('<p class="prompt-label" style="margin-top:12px">Why the change?</p>'));
    const sel = el('<select class="ui-select"></select>');
    ["Reworded", "Better wording", "Clearer", "Fixed a typo", "Other"].forEach(function (r) { const o = el("<option></option>"); o.value = r; o.textContent = r; sel.appendChild(o); });
    card.appendChild(sel);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Submit improvement</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    ok.onclick = function () { const t = ta.value.trim(); if (!t) return; setNoteImprovement(n.id, { by: me.name, byColor: me.color, text: t, reason: sel.value, createdAt: Date.now() }); logActivity("improvement_suggested", "Suggested an improvement on “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id }); Store.save(DB); close(); render(); };
    setTimeout(function () { ta.focus(); }, 0);
  }
  function buildGraceBar(n) {
    const bar = el('<div class="approve-grace">✓ Approved — moving to bottom in <span class="grace-num"></span>s <button class="ghost-btn undo-btn" type="button">Undo</button></div>');
    const numEl = bar.querySelector(".grace-num");
    let iv;
    function tick() {
      const remain = GRACE_MS - (Date.now() - n.approvedAt);
      if (remain <= 0) { clearInterval(iv); render(); return; }
      numEl.textContent = Math.ceil(remain / 1000);
    }
    tick();
    iv = setInterval(tick, 250);
    graceIntervals.push(iv);
    bar.querySelector(".undo-btn").onclick = function () { clearInterval(iv); unapproveNote(n); };
    return bar;
  }

  /* =====================================================================
     RECENT — what's-new changelog (test account / admin), filterable by version
     ===================================================================== */
  function renderChangelog() {
    $("#view-title").textContent = "🆕 Patch Notes";
    ui._fromRecent = false; // you're back home now
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Everything we’ve shipped, newest first — nothing hidden, just scroll. Click any item to jump to it (or see a demo).</p>'));
    // show EVERY version stacked so nothing ever "goes missing" behind a tab
    CHANGELOG.forEach(function (v, i) {
    const label = i === 0 ? "Latest" : i + " back";
    const card = el('<div class="clog-card"></div>');
    card.appendChild(el('<div class="clog-h">' + esc(v.title) + ' <span class="clog-ver">' + esc(label) + '</span> <span class="clog-date">' + esc(v.date || "") + "</span></div>"));
    const ul = el('<div class="clog-items"></div>');
    v.items.forEach(function (it) {
      if (typeof it === "string") { ul.appendChild(el('<div class="clog-item">' + esc(it) + "</div>")); return; }
      const isDemo = it.where === "demo";
      const row = el('<button class="clog-item clog-item-btn" type="button"><b>' + esc(it.t) + "</b> <span class=\"clog-where\">" + (isDemo ? "👁 see a demo" : "→ " + esc(it.where)) + " ↗</span></button>");
      row.onclick = function () { clogGo(it); };
      ul.appendChild(row);
    });
    card.appendChild(ul);
    c.appendChild(card);
    });
  }
  // hop into the right role (test/admin only) so the destination is actually visible
  function clogSetRole(aud) {
    const trueRoles = (DB.profiles.find(function (p) { return p.id === me.id; }) || {}).roles || me.roles || [];
    const canSwitch = (me.name && me.name.toLowerCase() === "test") || trueRoles.indexOf("admin") >= 0;
    if (!canSwitch || !aud || aud === "any") return;
    const map = { admin: "admin", dev: "developer", producer: "note_taker", am: "asset_manager" };
    if (map[aud]) { me.roles = [map[aud]]; _roleOverride = true; }
  }
  function clogGo(it) {
    clogSetRole(it.aud);
    ui._fromRecent = true; // remember we came from Recent so we can jump back
    switch (it.go) {
      case "live": render(); demoLiveCard(false); return;
      case "retest": render(); demoLiveCard(true); return;
      case "recap": ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); render(); showProducerRecap("demo"); return;
      case "reviewqueue": ui.view = "command"; render(); openReviewQueue(); return;
      case "assets": ui.view = "assets"; ui.amTab = "ads"; render(); return;
      case "search": render(); openSearch(); return;
      case "notes": ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); render(); return;
      default: ui.view = it.go; render(); return;
    }
  }
  // an interactive made-up example of the "your note is LIVE" card
  function demoLiveCard(retest) {
    const card = el('<div class="modal-card prompt-card"></div>');
    const head = el('<div class="modal-head"><strong>👁 Example — a note going live</strong></div>');
    const xb = el('<button class="icon-btn" type="button">✕</button>'); head.appendChild(xb); card.appendChild(head);
    const lc = el('<div class="live-card' + (retest ? " retest" : "") + '"></div>');
    if (retest) lc.appendChild(el('<div class="live-retest">🔁 Zeno is asking you to re-test this</div>'));
    lc.appendChild(el('<div class="live-head">🎉 <b>Your note is live!</b> <span class="live-game">Dig &amp; Shoot</span></div>'));
    lc.appendChild(el('<div class="live-text">Coin VFX is missing when you buy the starter gun</div>'));
    lc.appendChild(el('<div class="live-meta">✅ Finished 25m ago by Zeno — may not be published in Roblox yet, give it a minute.</div>'));
    const btns = el('<div class="live-btns"></div>');
    const ok = el('<button class="live-ok" type="button">✅ Works — close</button>');
    const bad = el('<button class="live-bad" type="button">🔁 Still broken — re-report</button>');
    btns.appendChild(ok); btns.appendChild(bad); lc.appendChild(btns);
    card.appendChild(lc);
    card.appendChild(el('<p class="hint" style="margin-top:14px;margin-bottom:0">Demo only. The real one appears in your <b>Rejected</b> tab when a dev finishes your note.</p>'));
    const close = openModal(card);
    xb.onclick = close;
    ok.onclick = function () { close(); toast("(demo) marked working ✅"); };
    bad.onclick = function () { close(); toast("(demo) would re-report it as a new note"); };
  }

  /* =====================================================================
     COMMAND CENTER (admin home) — what needs attention, in one place
     ===================================================================== */
  function renderCommandCenter() {
    $("#view-title").textContent = "🧭 Command Center";
    const c = $("#view-container"); c.innerHTML = "";
    const now = Date.now();
    const d0 = new Date(); d0.setHours(0, 0, 0, 0); const dayStart = d0.getTime();
    const today = todayStr();
    const DAY = 86400000;
    const notes = DB.notes;
    const ads = (amData().ads) || [];
    const urgent = urgentData();
    const devAct = DB.settings.devActivity || {};
    const hi = (me.name ? me.name.split(" ")[0] : "there");
    c.appendChild(el('<p class="cc-hello">Hey ' + esc(hi) + ' 👋 — here’s what needs you right now. Click any row to jump straight there.</p>'));

    // who's online right now (browser open) — green = active, dimmed = idle 10min+
    const onlineSec = ccSection("🟢 Online now", "");
    onlineSec.body.id = "cc-online-body";
    fillOnline(onlineSec.body);
    c.appendChild(onlineSec.card);

    function jumpToNotes(arr) {
      return function () {
        const first = arr.slice().sort(function (a, b) { return a.createdAt - b.createdAt; })[0];
        if (first) ui.tabId = first.tabId;
        ui.view = "notes"; render();
      };
    }
    function go(view, before) { return function () { if (before) before(); ui.view = view; render(); }; }

    // ---------- 1) ACTION REQUIRED ----------
    const pendNew = notes.filter(function (n) { return n.status === "pending" && n.kind !== "image_gen" && !n.everReturned; });
    const pendResub = notes.filter(function (n) { return n.status === "pending" && n.kind !== "image_gen" && n.everReturned; });
    const pendImg = notes.filter(function (n) { return n.status === "pending" && n.kind === "image_gen"; });
    const adClaim = ads.filter(function (a) { return a.requestedBy && !a.by; });
    const adApprove = ads.filter(adNeedsDecision);
    const pendAccts = pendingProfiles();
    const actions = [
      { icon: "🙋", label: "New accounts to let in", n: pendAccts.length, on: go("settings") },
      { icon: "📝", label: "New notes to review", n: pendNew.length, on: function () { openReviewQueue(); } },
      { icon: "♻️", label: "Resubmitted fixes to re-check", n: pendResub.length, on: function () { openReviewQueue(); } },
      { icon: "🎨", label: "Image posts to review", n: pendImg.length, on: go("imagegen") },
      { icon: "🙋", label: "Ad requests to assign", n: adClaim.length, on: go("assets", function () { ui.amTab = "ads"; }) },
      { icon: "📌", label: "Ads awaiting a decision (submitted, not marked yet)", n: adApprove.length, on: go("assets", function () { ui.amTab = "ads"; }) }
    ].filter(function (a) { return a.n > 0; });

    const sec1 = ccSection("⚡ Action Required", actions.length ? "" : "🎉 You’re all caught up — nothing waiting on you.");
    actions.forEach(function (a) {
      const row = el('<button class="cc-row" type="button"><span class="cc-row-ic">' + a.icon + '</span><span class="cc-row-lbl">' + esc(a.label) + '</span><span class="cc-row-n">' + a.n + '</span><span class="cc-row-go">→</span></button>');
      row.onclick = a.on; sec1.body.appendChild(row);
    });
    c.appendChild(sec1.card);

    // ---------- messages from developers ----------
    const dmsgs = (DB.settings.devMessages || []).slice().sort(function (a, b) { return b.at - a.at; });
    const unreadDm = dmsgs.filter(function (m) { return !m.seen; });
    if (dmsgs.length) {
      const secd = ccSection("📨 Messages from devs" + (unreadDm.length ? " · " + unreadDm.length + " new" : ""), "");
      dmsgs.slice(0, 8).forEach(function (m) {
        const row = el('<div class="cc-dmsg' + (m.seen ? "" : " unread") + '"></div>');
        row.appendChild(el('<div class="cc-dmsg-head"><span class="user-dot" style="background:' + (m.byColor || "#5b8cff") + '"></span><b>' + esc(m.by) + '</b> <span class="cc-dmsg-time">· ' + ttTimeAgo(m.at) + "</span></div>"));
        const t = el('<div class="cc-dmsg-text"></div>'); t.textContent = m.text; row.appendChild(t);
        const actions = el('<div class="cc-dmsg-actions"></div>');
        if (m.noteId) { const g = el('<button class="cc-dmsg-go" type="button">Open note ↗</button>'); g.onclick = function () { const n = noteById(m.noteId); if (n) { ui.view = "notes"; ui.tabId = n.tabId; render(); } }; actions.appendChild(g); }
        const dz = el('<button class="cc-dmsg-go" type="button">Dismiss</button>'); dz.onclick = function () { delTomb("devMessages", m.id); DB.settings.devMessages = (DB.settings.devMessages || []).filter(function (x) { return x.id !== m.id; }); Store.save(DB); renderCommandCenter(); }; actions.appendChild(dz);
        row.appendChild(actions);
        secd.body.appendChild(row);
      });
      c.appendChild(secd.card);
      if (unreadDm.length) { unreadDm.forEach(function (m) { m.seen = true; }); Store.save(DB); updateNavBadges(); }
    }

    // ---------- 2) TEAM BLOCKERS ----------
    const stuckPending = notes.filter(function (n) { return n.status === "approved" && (n.devStatus || "pending") === "pending" && n.approvedAt && (now - n.approvedAt) > 3 * DAY; });
    const staleProgress = notes.filter(function (n) { return n.status === "approved" && n.devStatus === "in_progress" && devAct[n.id] && devAct[n.id].at && (now - devAct[n.id].at) > 2 * DAY; });
    const openUrgent = urgent.filter(function (t) { return !urgentDone(t); });
    const outstandingNeeds = notes.filter(function (n) { return n.status === "needs_changes"; });
    const sU = ui.filterUser, sG = ui.filterGame; ui.filterUser = ""; ui.filterGame = "";
    const userRows = computeUserRows();
    ui.filterUser = sU; ui.filterGame = sG;
    const heavyRejects = userRows.filter(function (r) { return r.rejected >= 3; });
    const postedToday = {}; notes.forEach(function (n) { if (n.createdAt >= dayStart) postedToday[n.authorName] = true; });
    const producers = DB.profiles.filter(function (p) { return (p.roles || []).indexOf("note_taker") >= 0; });
    const idleToday = producers.filter(function (p) { return !postedToday[p.name]; });

    const blockers = [
      { icon: "🐢", label: "Dev tasks stuck in Pending 3+ days", n: stuckPending.length, on: go("devboard") },
      { icon: "⏳", label: "In Progress, no movement in 48h", n: staleProgress.length, on: go("devboard") },
      { icon: "🚨", label: "Urgent tasks still open", n: openUrgent.length, on: go("urgent") },
      { icon: "✏️", label: "Notes sitting in Needs Changes", n: outstandingNeeds.length, on: jumpToNotes(outstandingNeeds) },
      { icon: "🙅", label: "Producers with 3+ rejected notes" + (heavyRejects.length ? " · " + heavyRejects.map(function (r) { return r.user; }).join(", ") : ""), n: heavyRejects.length, on: go("dashboard") },
      { icon: "💤", label: "Haven’t posted today" + (idleToday.length ? " · " + idleToday.map(function (p) { return p.name; }).join(", ") : ""), n: idleToday.length, on: go("dashboard") }
    ].filter(function (b) { return b.n > 0; });

    const sec2 = ccSection("🚧 Team Blockers", blockers.length ? "" : "✅ No blockers — the team’s flowing.");
    blockers.forEach(function (b) {
      const row = el('<button class="cc-row cc-row-warn" type="button"><span class="cc-row-ic">' + b.icon + '</span><span class="cc-row-lbl">' + esc(b.label) + '</span><span class="cc-row-n">' + b.n + '</span><span class="cc-row-go">→</span></button>');
      row.onclick = b.on; sec2.body.appendChild(row);
    });
    c.appendChild(sec2.card);

    // ---------- LIVE FEED — everything from the last 24h, newest first (older events auto-clear) ----------
    const feedCut = Date.now() - ACTIVITY_TTL;
    const feed = activityList().filter(function (e) { return (e.at || 0) >= feedCut; }).sort(function (a, b) { return b.at - a.at; });
    const sec25 = ccSection("🛰️ Live Feed", feed.length ? "" : "Nothing in the last 24 hours — activity shows up here as the team works, then clears after a day.");
    const refreshBtn = el('<button class="cc-refresh ghost-btn" type="button">↻ Refresh</button>');
    refreshBtn.onclick = function () { refreshBtn.textContent = "↻ Refreshing…"; reloadFromCloud(); };
    sec25.card.querySelector(".cc-h").appendChild(refreshBtn);
    if (feed.length) {
      const box = el('<div class="act-feed"></div>');
      feed.forEach(function (e) { box.appendChild(activityRow(e)); });
      sec25.body.appendChild(box);
      sec25.body.appendChild(el('<div class="cc-empty" style="margin-top:6px">Showing the latest ' + feed.length + ' events · all times PST · choose what’s logged in Settings.</div>'));
    }
    c.appendChild(sec25.card);

    // ---------- 3) TODAY'S STUDIO PULSE ----------
    const notesToday = notes.filter(function (n) { return n.createdAt >= dayStart && n.kind !== "image_gen"; }).length;
    const imgsToday = notes.filter(function (n) { return n.createdAt >= dayStart && n.kind === "image_gen"; }).length;
    const approvedToday = notes.filter(function (n) { return n.status === "approved" && n.approvedAt && n.approvedAt >= dayStart; }).length;
    const finishedToday = notes.filter(function (n) { return devAct[n.id] && devAct[n.id].status === "finished" && devAct[n.id].at >= dayStart; }).length;
    const minsToday = DB.timeEntries.filter(function (e) { return e.date === today; }).reduce(function (s, e) { return s + (e.minutes || 0); }, 0);
    const hoursToday = Math.round(minsToday / 6) / 10;
    const workers = {};
    notes.forEach(function (n) { if (n.createdAt >= dayStart) workers[n.authorName] = true; });
    DB.timeEntries.forEach(function (e) { if (e.date === today) workers[e.userName] = true; });
    const activeWorkers = Object.keys(workers).length;

    const pulse = [
      ["📝", notesToday, "Notes today"], ["✅", approvedToday, "Approved today"], ["🎨", imgsToday, "Images today"],
      ["🏁", finishedToday, "Dev finished today"], ["🕒", hoursToday, "Hours logged"], ["🧑‍💻", activeWorkers, "Active people"]
    ];
    const sec3 = ccSection("📈 Today’s Studio Pulse", "");
    const pulseGrid = el('<div class="cc-pulse"></div>');
    pulse.forEach(function (p) {
      pulseGrid.appendChild(el('<div class="cc-tile"><div class="cc-tile-ic">' + p[0] + '</div><div class="cc-tile-n">' + p[1] + '</div><div class="cc-tile-l">' + p[2] + '</div></div>'));
    });
    sec3.body.appendChild(pulseGrid);
    c.appendChild(sec3.card);

    // ---------- 4) GAME-BY-GAME STATUS ----------
    const weekStart = startOfWeek(new Date()).getTime();
    const reqs = assetReqData();
    const sec4 = ccSection("🎮 Game-by-Game", DB.games.length ? "" : "No games yet — add one below.");
    const gGrid = el('<div class="cc-games"></div>');
    DB.games.forEach(function (g) {
      const gn = notes.filter(function (n) { return tabGameId(n.tabId) === g.id; });
      const pending = gn.filter(function (n) { return n.status === "pending"; }).length;
      const approvedTasks = gn.filter(function (n) { return n.status === "approved" && (n.devStatus || "pending") === "pending"; }).length;
      const inProgress = gn.filter(function (n) { return n.status === "approved" && n.devStatus === "in_progress"; }).length;
      const finishedWeek = gn.filter(function (n) { return devAct[n.id] && devAct[n.id].status === "finished" && devAct[n.id].at >= weekStart; }).length;
      const openBugs = gn.filter(function (n) { return n.bug && (n.status === "pending" || (n.status === "approved" && n.devStatus !== "finished")); }).length;
      const assetReqs = reqs.filter(function (r) { return r.gameId === g.id && !r.done; }).length;
      const stuck = gn.filter(function (n) { return n.status === "approved" && (n.devStatus || "pending") === "pending" && n.approvedAt && (now - n.approvedAt) > 3 * DAY; }).length;
      const stale = gn.filter(function (n) { return n.status === "approved" && n.devStatus === "in_progress" && devAct[n.id] && devAct[n.id].at && (now - devAct[n.id].at) > 2 * DAY; }).length;
      const gBlock = stuck + stale;
      const devs = DB.profiles.filter(function (p) { return (p.roles || []).indexOf("developer") >= 0 && (p.gameIds || []).indexOf(g.id) >= 0; }).map(function (p) { return p.name; });
      let last = 0; gn.forEach(function (n) { last = Math.max(last, n.createdAt || 0, n.approvedAt || 0, (devAct[n.id] && devAct[n.id].at) || 0); });
      // next recommended action — simple priority heuristic
      let next = "All clear ✅";
      if (pending) next = "Review " + pending + " pending note" + (pending === 1 ? "" : "s");
      else if (openBugs) next = "Assign " + openBugs + " open bug" + (openBugs === 1 ? "" : "s");
      else if (stuck) next = "Unblock " + stuck + " stuck task" + (stuck === 1 ? "" : "s");
      else if (assetReqs) next = "Fill " + assetReqs + " asset request" + (assetReqs === 1 ? "" : "s");
      else if (!devs.length) next = "Assign a developer";

      const card = el('<button class="cc-game" type="button"></button>');
      card.appendChild(el('<div class="cc-game-name">' + esc(g.name) + (gBlock ? ' <span class="cc-game-flag">⚠ ' + gBlock + '</span>' : '') + '</div>'));
      card.appendChild(el('<div class="cc-game-stats">' +
        '<span>🕓 Pending <b>' + pending + '</b></span>' +
        '<span>📥 Approved <b>' + approvedTasks + '</b></span>' +
        '<span>🔧 In progress <b>' + inProgress + '</b></span>' +
        '<span>🏁 Done this week <b>' + finishedWeek + '</b></span>' +
        '<span>🐛 Open bugs <b>' + openBugs + '</b></span>' +
        '<span>🧩 Asset reqs <b>' + assetReqs + '</b></span>' +
        '</div>'));
      card.appendChild(el('<div class="cc-game-devs">👷 ' + (devs.length ? esc(devs.join(", ")) : "<span class=\"cc-game-muted\">No devs assigned</span>") + '</div>'));
      card.appendChild(el('<div class="cc-game-last">Last activity: ' + (last ? daysAgo(last) : "—") + (gBlock ? ' · <span class="cc-game-blk">' + gBlock + ' blocker' + (gBlock === 1 ? '' : 's') + '</span>' : '') + '</div>'));
      card.appendChild(el('<div class="cc-game-next">➡ ' + esc(next) + '</div>'));
      card.onclick = function () { ui.devGame = g.id; ui.view = "devboard"; render(); };
      gGrid.appendChild(card);
    });
    sec4.body.appendChild(gGrid);
    c.appendChild(sec4.card);

    // ---------- 5) QUICK ACTIONS ----------
    const sec5 = ccSection("⚡ Quick Actions", "");
    const qa = el('<div class="cc-quick"></div>');
    [
      ["🚨 Create Urgent Task", go("urgent")],
      ["⚡ Review Queue", function () { openReviewQueue(); }],
      ["🎮 Add Game", function () { addGame(); }],
      ["📌 Post an Ad", go("assets", function () { ui.amTab = "ads"; })],
      ["💰 Open Payments", go("worklog")],
      ["🗂 Open Dev Board", go("devboard")],
      ["📊 Open Dashboard", go("dashboard")]
    ].forEach(function (q) {
      const b = el('<button class="cc-qbtn" type="button">' + q[0] + '</button>');
      b.onclick = q[1]; qa.appendChild(b);
    });
    sec5.body.appendChild(qa);
    c.appendChild(sec5.card);
  }
  function ccSection(title, emptyMsg) {
    const card = el('<div class="cc-card"></div>');
    card.appendChild(el('<h3 class="cc-h">' + title + '</h3>'));
    const body = el('<div class="cc-body"></div>');
    if (emptyMsg) body.appendChild(el('<div class="cc-empty">' + emptyMsg + '</div>'));
    card.appendChild(body);
    return { card: card, body: body };
  }
  // ⚡ Review Queue — flip through pending notes fast, by game (A / N / R keys)
  function reviewQueueNotes(gameId) {
    return DB.notes.filter(function (n) { return n.status === "pending" && (gameId ? tabGameId(n.tabId) === gameId : true); }).sort(function (a, b) { return a.createdAt - b.createdAt; });
  }
  function openReviewQueue(gameId) {
    let game = gameId || "";
    let idx = 0;
    const card = el('<div class="modal-card rq-card"></div>');
    function act(n, status) {
      setStatus(n, status); // applies + logs + saves (re-renders the CC behind the modal)
      draw();               // the list shrinks; redraw the queue
    }
    function draw() {
      card.innerHTML = "";
      const head = el('<div class="modal-head"><strong>⚡ Review Queue</strong></div>');
      const x = el('<button class="icon-btn" type="button">✕</button>'); x.onclick = function () { close(); }; head.appendChild(x);
      card.appendChild(head);
      // game filter chips
      const filt = el('<div class="rq-games"></div>');
      const allCnt = reviewQueueNotes("").length;
      const allBtn = el('<button class="rq-gbtn' + (game === "" ? " on" : "") + '" type="button">All · ' + allCnt + "</button>");
      allBtn.onclick = function () { game = ""; idx = 0; draw(); };
      filt.appendChild(allBtn);
      DB.games.forEach(function (g) { const cnt = reviewQueueNotes(g.id).length; if (!cnt) return; const b = el('<button class="rq-gbtn' + (game === g.id ? " on" : "") + '" type="button">' + esc(g.name) + " · " + cnt + "</button>"); b.onclick = function () { game = g.id; idx = 0; draw(); }; filt.appendChild(b); });
      card.appendChild(filt);
      const list = reviewQueueNotes(game);
      if (!list.length) { card.appendChild(el('<div class="rq-done">🎉 Nothing left to review here.</div>')); return; }
      if (idx >= list.length) idx = list.length - 1;
      const n = list[idx];
      card.appendChild(el('<div class="rq-progress">' + (idx + 1) + " of " + list.length + "</div>"));
      const body = el('<div class="rq-body"></div>');
      body.appendChild(el('<div class="rq-game">🎮 ' + esc(gameName(tabGameId(n.tabId))) + " · 📄 " + esc(tabName(n.tabId)) + " · 👤 " + esc(n.authorName) + (n.bug ? " · 🐛 bug" : "") + (n.everReturned ? " · ♻️ resubmitted" : "") + "</div>"));
      if (n.text) { const t = el('<div class="rq-text"></div>'); t.textContent = n.text; body.appendChild(t); }
      (n.images || []).forEach(function (src) { const im = el('<img class="rq-img" src="' + src + '" />'); im.onclick = function () { openLightbox(src); }; body.appendChild(im); });
      card.appendChild(body);
      const acts = el('<div class="rq-actions"></div>');
      const ap = el('<button class="rq-approve" type="button">✅ Approve <kbd>A</kbd></button>'); ap.onclick = function () { act(n, "approved"); };
      const nc = el('<button class="rq-needs" type="button">🔄 Needs changes <kbd>N</kbd></button>'); nc.onclick = function () { act(n, "needs_changes"); };
      const rj = el('<button class="rq-reject" type="button">🚫 Reject <kbd>R</kbd></button>'); rj.onclick = function () { act(n, "rejected"); };
      acts.appendChild(ap); acts.appendChild(nc); acts.appendChild(rj);
      card.appendChild(acts);
      const nav = el('<div class="rq-nav"></div>');
      const prev = el('<button class="ghost-btn" type="button">← Prev</button>'); prev.onclick = function () { if (idx > 0) { idx--; draw(); } };
      const skip = el('<button class="ghost-btn" type="button">Skip →</button>'); skip.onclick = function () { if (idx < list.length - 1) { idx++; draw(); } };
      nav.appendChild(prev); nav.appendChild(skip);
      card.appendChild(nav);
    }
    function keyHandler(e) {
      if (!document.body.contains(card)) { document.removeEventListener("keydown", keyHandler); return; }
      if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      const list = reviewQueueNotes(game); if (!list.length) return;
      const n = list[Math.min(idx, list.length - 1)];
      const k = e.key.toLowerCase();
      if (k === "a") { e.preventDefault(); act(n, "approved"); }
      else if (k === "n") { e.preventDefault(); act(n, "needs_changes"); }
      else if (k === "r") { e.preventDefault(); act(n, "rejected"); }
      else if (e.key === "ArrowRight") { e.preventDefault(); if (idx < list.length - 1) { idx++; draw(); } }
      else if (e.key === "ArrowLeft") { e.preventDefault(); if (idx > 0) { idx--; draw(); } }
    }
    const close = openModal(card);
    document.addEventListener("keydown", keyHandler);
    draw();
  }

  /* =====================================================================
     DASHBOARD (admin only)
     ===================================================================== */
  // ranked game-producer scoreboard for a metric ("firstTry" or "editedApproved"); ignores UI filters
  function scoreboard(metric) {
    const savedU = ui.filterUser, savedG = ui.filterGame; ui.filterUser = ""; ui.filterGame = "";
    let rows = computeUserRows();
    ui.filterUser = savedU; ui.filterGame = savedG;
    // Game Producers only — admins stay OFF the leaderboard (deliberate; user reverted the admin change)
    rows = rows.filter(function (r) { const p = DB.profiles.find(function (x) { return x.name === r.user; }); if (!p) return true; const roles = p.roles || []; return roles.length === 0 || roles.indexOf("note_taker") >= 0; });
    rows.sort(function (a, b) { const av = a[metric] || 0, bv = b[metric] || 0; if (bv !== av) return bv - av; return (a.rejected || 0) - (b.rejected || 0); });
    return rows;
  }
  function myScoreRow() {
    const savedU = ui.filterUser, savedG = ui.filterGame; ui.filterUser = ""; ui.filterGame = "";
    const rows = computeUserRows();
    ui.filterUser = savedU; ui.filterGame = savedG;
    return rows.find(function (r) { return r.user === me.name; }) || null;
  }
  // days that required notes (an urgent task tagged "Notes needed" was posted that day)
  function urgentNotesNeededDays() {
    const set = {};
    (DB.settings.urgentTasks || []).forEach(function (t) { if (t.notesNeeded) set[dayKey(t.createdAt)] = true; });
    return set;
  }
  // current first-try streak, walking back from today; bypass days that didn't require notes
  function computeStreakDays(daysSatisfied, requiredDays) {
    let streak = 0;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (let i = 0; i < 400; i++) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime());
      if (daysSatisfied[k]) { streak++; continue; }
      if (!requiredDays[k]) continue;     // no notes were needed that day → doesn't break the streak
      if (i === 0) continue;              // today isn't over yet — don't break on it
      break;                             // a day that needed notes but got none ends the streak
    }
    return streak;
  }
  function computeBestStreakDays(daysSatisfied, requiredDays, firstMs) {
    let best = 0, cur = 0;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const start = new Date(firstMs || today.getTime()); start.setHours(0, 0, 0, 0);
    for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
      const k = dayKey(d.getTime());
      if (daysSatisfied[k]) { cur++; if (cur > best) best = cur; }
      else if (requiredDays[k]) cur = 0; // required but missed → reset; otherwise bypass keeps it
    }
    return best;
  }
  function computeUserRows() {
    let notes = DB.notes.slice();
    if (ui.filterUser) notes = notes.filter(function (n) { return n.authorName === ui.filterUser; });
    if (ui.filterGame) notes = notes.filter(function (n) { return tabGameId(n.tabId) === ui.filterGame; });

    // last 7 calendar days, for the consistency metric
    const last7 = {};
    for (let i = 0; i < 7; i++) { const d = new Date(); d.setDate(d.getDate() - i); last7[dayKey(d.getTime())] = true; }

    const map = {};
    notes.forEach(function (n) {
      const u = map[n.authorName] || (map[n.authorName] = {
        user: n.authorName, color: n.authorColor, total: 0, approved: 0, rejected: 0,
        firstTry: 0, returned: 0, editedApproved: 0, urgentDone: 0, last: n.createdAt, first: n.createdAt,
        days: {}, games: {}, ftDays: {}, pendDays: {}
      });
      u.total++;
      if (n.status === "approved") { u.approved++; if (!n.everReturned && !noteMinor(n)) { u.firstTry++; u.ftDays[dayKey(n.createdAt)] = true; } }
      if (n.status === "rejected") u.rejected++;
      if (n.status === "needs_changes") u.needsNow = (u.needsNow || 0) + 1; // currently sitting in needs-changes
      if (n.status === "pending") u.pendDays[dayKey(n.createdAt)] = true;   // submitted, awaiting review (benefit of the doubt for streak)
      if (n.everReturned) u.returned++; // was marked Needs Changes at some point
      u.last = Math.max(u.last, n.createdAt);
      u.first = Math.min(u.first, n.createdAt);
      u.days[dayKey(n.createdAt)] = true;
      const gid = tabGameId(n.tabId) || "__none";
      const g = u.games[gid] || (u.games[gid] = { total: 0, tabs: {} });
      g.total++;
      g.tabs[n.tabId] = (g.tabs[n.tabId] || 0) + 1;
    });
    // count work-log days as "active" too (they showed up and worked)
    DB.timeEntries.forEach(function (e) { const u = map[e.userName]; if (u && e.date) u.days[e.date] = true; });
    // how many urgent tasks each person marked finished
    (DB.settings.urgentTasks || []).forEach(function (t) { (t.completedBy || []).forEach(function (nm) { const u = map[nm]; if (u) u.urgentDone = (u.urgentDone || 0) + 1; }); });
    // "edited approved" credit: a note that was Needs-Changes then got approved → credit the fixer
    // (savedBy = someone else fixed it; otherwise the author fixed their own)
    DB.notes.forEach(function (n) {
      if (n.status === "approved" && n.everReturned) {
        const creditName = n.savedBy || n.authorName;
        const u = map[creditName]; if (u) u.editedApproved++;
      }
    });
    // first-try streak: each calendar DAY you land a first-try keeps it alive; days with no
    // "notes needed" assignment are skipped (can't keep a streak with nothing to write about)
    const reqDays = urgentNotesNeededDays();

    let rows = Object.keys(map).map(function (k) {
      const r = map[k];
      // first-try rate is measured over every DECIDED attempt (approved + rejected), not just
      // approvals — otherwise someone who got rejected a bunch still shows a perfect 1/1
      r.decided = r.approved + r.rejected;
      r.firstRate = r.decided ? Math.round((r.firstTry / r.decided) * 100) : null;
      const activeDays = Object.keys(r.days).length || 1;
      r.avg = r.total / activeDays;                                     // avg notes per active day
      r.consistency = Object.keys(r.days).filter(function (d) { return last7[d]; }).length; // active days in last 7
      const sat = {}; Object.keys(r.ftDays).forEach(function (d) { sat[d] = true; }); Object.keys(r.pendDays).forEach(function (d) { sat[d] = true; });
      r.streak = computeStreakDays(sat, reqDays);
      r.bestStreak = computeBestStreakDays(sat, reqDays, r.first);
      return r;
    });
    const dir = ui.sortDir;
    rows.sort(function (a, b) {
      let av, bv;
      switch (ui.sortKey) {
        case "user": av = a.user.toLowerCase(); bv = b.user.toLowerCase(); break;
        case "approved": av = a.approved; bv = b.approved; break;
        case "rejected": av = a.rejected; bv = b.rejected; break;
        case "returned": av = a.returned; bv = b.returned; break;
        case "avg": av = a.avg; bv = b.avg; break;
        case "consistency": av = a.consistency; bv = b.consistency; break;
        case "firsttry": av = (a.firstRate == null ? -1 : a.firstRate); bv = (b.firstRate == null ? -1 : b.firstRate); break;
        case "urgentDone": av = a.urgentDone || 0; bv = b.urgentDone || 0; break;
        case "editedApproved": av = a.editedApproved || 0; bv = b.editedApproved || 0; break;
        case "streak": av = a.streak || 0; bv = b.streak || 0; break;
        case "last": av = a.last; bv = b.last; break;
        default: av = a.total; bv = b.total;
      }
      if (av < bv) return -dir; if (av > bv) return dir; return 0;
    });
    return rows;
  }

  function buildNotesBreakdown(u) {
    const wrap = el('<div class="breakdown"></div>');
    const gids = Object.keys(u.games).sort(function (a, b) { return u.games[b].total - u.games[a].total; });
    gids.forEach(function (gid) {
      const g = u.games[gid];
      const label = gid === "__none" ? "Unassigned" : gameName(gid);
      wrap.appendChild(el('<div class="bd-game"><span>🎮 ' + esc(label) + '</span><span class="bd-count">' + g.total + " note" + (g.total !== 1 ? "s" : "") + "</span></div>"));
      const tids = Object.keys(g.tabs).sort(function (a, b) { return g.tabs[b] - g.tabs[a]; });
      tids.forEach(function (tid) {
        const key = u.user + "||" + tid;
        const open = !!ui.dashNoteOpen[key];
        const row = el('<div class="bd-tab clickable"><span>' + (open ? "▾ " : "▸ ") + "📄 " + esc(tabName(tid)) + '</span><span class="bd-count">' + g.tabs[tid] + "</span></div>");
        row.onclick = function () { ui.dashNoteOpen[key] = !open; render(); };
        wrap.appendChild(row);
        if (open) {
          const notes = DB.notes
            .filter(function (n) { return n.authorName === u.user && n.tabId === tid; })
            .sort(function (a, b) { return b.createdAt - a.createdAt; });
          const box = el('<div class="bd-notes"></div>');
          notes.forEach(function (n) { box.appendChild(buildNotePreview(n)); });
          wrap.appendChild(box);
        }
      });
    });
    return wrap;
  }
  // compact read-only note view for the dashboard ("how good are their notes")
  function buildNotePreview(n) {
    const st = STATUS[n.status] || STATUS.pending;
    const card = el('<div class="note-preview"></div>');
    card.style.borderLeftColor = n.authorColor || "#5b8cff";
    card.appendChild(el(
      '<div class="np-head">' +
        (catLabel(n.category) ? '<span class="cat-badge cat-' + esc(n.category) + '">' + esc(catLabel(n.category)) + "</span>" : "") +
        '<span class="status-badge ' + st.cls + '">' + st.label + "</span>" +
        '<span class="np-time">' + fmtDateTime(n.createdAt) + "</span>" +
      "</div>"
    ));
    if (n.text) { const t = el('<div class="np-text"></div>'); t.textContent = n.text; card.appendChild(t); }
    if ((n.images || []).length) {
      const imgs = el('<div class="np-imgs"></div>');
      n.images.forEach(function (src) { const img = el('<img src="' + src + '" />'); img.onclick = function () { openLightbox(src); }; imgs.appendChild(img); });
      card.appendChild(imgs);
    }
    return card;
  }

  function renderDashboard() {
    $("#view-title").textContent = "📊 Leader Dashboard";
    const c = $("#view-container");
    c.innerHTML = "";
    const rows = computeUserRows();
    const users = Array.from(new Set(DB.notes.map(function (n) { return n.authorName; }))).sort();

    const filters = el('<div class="dash-filters"></div>');
    const userSel = el('<select><option value="">All users</option></select>');
    users.forEach(function (u) { const o = el("<option>" + esc(u) + "</option>"); o.value = u; if (u === ui.filterUser) o.selected = true; userSel.appendChild(o); });
    userSel.onchange = function () { ui.filterUser = userSel.value; render(); };
    const gameSel = el('<select><option value="">All games</option></select>');
    DB.games.forEach(function (g) { const o = el("<option>" + esc(g.name) + "</option>"); o.value = g.id; if (g.id === ui.filterGame) o.selected = true; gameSel.appendChild(o); });
    gameSel.onchange = function () { ui.filterGame = gameSel.value; render(); };
    const clear = el('<button class="ghost-btn" type="button">Clear filters</button>');
    clear.onclick = function () { ui.filterUser = ""; ui.filterGame = ""; render(); };
    filters.appendChild(userSel); filters.appendChild(gameSel); filters.appendChild(clear);
    c.appendChild(filters);
    c.appendChild(el('<p class="hint" style="margin-top:0">Click a notes count for the game/tab breakdown. <b>Needs Changes</b> = notes sent back to fix. <b>First-try</b> = % approved with no edits. <b>Avg/day</b> = notes per day they actually worked. <b>Consistency</b> = days active in the last 7 (7 = every day, 3 = three times a week).</p>'));

    const cols = [["user", "User"], ["notes", "Notes"], ["approved", "Approved"], ["rejected", "Rejected"], ["returned", "Needs Changes"], ["firsttry", "First-try"], ["urgentDone", "Urgent ✓"], ["avg", "Avg/day"], ["consistency", "Consistency"], ["last", "Last active"]];
    const arrow = ui.sortDir < 0 ? " ▼" : " ▲";
    let thead = "<tr>";
    cols.forEach(function (col) {
      const isSort = ui.sortKey === col[0];
      thead += '<th data-key="' + col[0] + '">' + col[1] + (isSort ? '<span class="sort-arrow">' + arrow + "</span>" : "") + "</th>";
    });
    thead += "</tr>";

    const table = el('<table class="dash-table"><thead>' + thead + "</thead><tbody></tbody></table>");
    table.querySelectorAll("th").forEach(function (th) {
      th.onclick = function () {
        const k = th.dataset.key;
        if (ui.sortKey === k) ui.sortDir *= -1; else { ui.sortKey = k; ui.sortDir = -1; }
        render();
      };
    });
    const tbody = table.querySelector("tbody");
    if (!rows.length) tbody.appendChild(el('<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:30px">No notes match these filters.</td></tr>'));
    rows.forEach(function (r) {
      const open = !!ui.dashOpen[r.user];
      const ftColor = r.firstRate == null ? "var(--muted)" : (r.firstRate >= 70 ? "var(--green)" : (r.firstRate >= 40 ? "var(--yellow)" : "var(--red)"));
      const ftText = r.firstRate == null ? "—" : (r.firstRate + "%");
      const consColor = r.consistency >= 6 ? "var(--green)" : (r.consistency >= 3 ? "var(--yellow)" : "var(--red)");
      const tr = el(
        "<tr>" +
          '<td><span class="dash-user"><span class="user-dot" style="background:' + (r.color || "#5b8cff") + '"></span>' + esc(r.user) + (isFavoriteName(r.user) ? " ❤️" : "") + "</span></td>" +
          '<td><button class="num-pill clickable" type="button">' + (open ? "▾ " : "▸ ") + r.total + "</button></td>" +
          '<td style="color:var(--green);font-weight:700">' + r.approved + "</td>" +
          '<td style="color:var(--red);font-weight:700">' + r.rejected + "</td>" +
          '<td style="font-weight:600">' + r.returned + "</td>" +
          '<td style="font-weight:700;color:' + ftColor + '">' + ftText + ' <span class="muted-small" style="font-weight:500">' + (r.decided ? "(" + r.firstTry + "/" + r.decided + ")" : "") + "</span></td>" +
          '<td style="font-weight:700">' + (r.urgentDone || 0) + ' <span class="muted-small" style="font-weight:500">✓</span></td>' +
          '<td style="font-weight:700">' + (Math.round(r.avg * 10) / 10) + ' <span class="muted-small" style="font-weight:500">/day</span></td>' +
          '<td style="font-weight:700;color:' + consColor + '">' + r.consistency + '<span class="muted-small" style="font-weight:500">/7 days</span></td>' +
          '<td>' + fmtDate(r.last) + " " + fmtTime(r.last) + ' <span class="muted-small">· ' + daysAgo(r.last) + "</span></td>" +
        "</tr>"
      );
      tr.querySelector(".num-pill").onclick = function () { ui.dashOpen[r.user] = !open; render(); };
      tr.querySelector(".dash-user").oncontextmenu = function (e) {
        e.preventDefault();
        const p = DB.profiles.find(function (x) { return x.name === r.user; });
        if (!p) return;
        showContextMenu(e.clientX, e.clientY, [
          { label: "🔑 Reset password", onClick: function () { adminResetPassword(p.id, p.name); } }
        ]);
      };
      tbody.appendChild(tr);
      if (open) {
        const dtr = el('<tr class="breakdown-row"><td colspan="10"></td></tr>');
        dtr.querySelector("td").appendChild(buildNotesBreakdown(r));
        tbody.appendChild(dtr);
      }
    });
    c.appendChild(table);
  }

  /* =====================================================================
     DEVELOPER BOARD (developer + admin)
     ===================================================================== */
  // admin's game order for the board picker — the TOP game is the default on first open.
  function devGameOrder() {
    const saved = (DB.settings.devGameOrder || []).filter(function (id) { return DB.games.some(function (g) { return g.id === id; }); });
    DB.games.forEach(function (g) { if (saved.indexOf(g.id) < 0) saved.push(g.id); }); // new games go to the end
    return saved;
  }
  function firstDevGame() { const o = devGameOrder(); return o.length ? o[0] : null; }
  function reorderDevGames(draggedId, targetId) {
    if (!draggedId || draggedId === targetId) return;
    const ids = devGameOrder();
    const di = ids.indexOf(draggedId); if (di >= 0) ids.splice(di, 1);
    const ti = ids.indexOf(targetId);
    ids.splice(ti < 0 ? ids.length : ti, 0, draggedId);
    DB.settings.devGameOrder = ids; Store.save(DB); render();
  }
  function renderDevBoard() {
    const c = $("#view-container");
    c.innerHTML = "";

    // Admins always view ONE game (no "All games"). Default to the TOP of their game order on first open.
    if (isAdmin()) {
      if (!DB.games.length) { $("#view-title").textContent = "🗂 Developer Board"; c.appendChild(el('<div class="empty-state">No games yet — add one in Settings first.</div>')); return; }
      if (!ui.devGame || !DB.games.some(function (g) { return g.id === ui.devGame; })) ui.devGame = firstDevGame();
    }
    $("#view-title").textContent = ui.devGame ? ("🗂 " + gameName(ui.devGame)) : "🗂 Developer Board";

    // Developers pick the game from the sidebar; admins get a drag-to-order game picker here.
    if (isAdmin()) {
      const filters = el('<div class="board-filters"></div>');
      filters.appendChild(el('<span style="color:var(--muted);font-size:13px">Game:</span>'));

      const picker = el('<div class="dgame-picker"></div>');
      const cur = DB.games.find(function (g) { return g.id === ui.devGame; });
      const trigger = el('<button class="dgame-trigger" type="button">🎮 <span class="dgame-cur">' + esc(cur ? cur.name : "Pick a game") + '</span> <span class="dgame-caret">' + (ui.devPickerOpen ? "▴" : "▾") + "</span></button>");
      trigger.onclick = function (e) { e.stopPropagation(); ui.devPickerOpen = !ui.devPickerOpen; render(); };
      picker.appendChild(trigger);

      if (ui.devPickerOpen) {
        const panel = el('<div class="dgame-panel"></div>');
        panel.appendChild(el('<div class="dgame-hint">Drag to reorder · the top game opens by default</div>'));
        devGameOrder().forEach(function (id, idx) {
          const g = DB.games.find(function (x) { return x.id === id; }); if (!g) return;
          const row = el('<div class="dgame-row' + (id === ui.devGame ? " on" : "") + '" draggable="true"><span class="dgame-grip">⠿</span><span class="dgame-name">' + esc(g.name) + "</span>" + (idx === 0 ? '<span class="dgame-default">★ default</span>' : "") + "</div>");
          let dragging = false;
          row.onclick = function () { if (dragging) return; ui.devGame = id; ui.devPickerOpen = false; render(); };
          row.addEventListener("dragstart", function (e) { dragging = true; e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; row.classList.add("dgame-dragging"); });
          row.addEventListener("dragend", function () { dragging = false; row.classList.remove("dgame-dragging"); });
          row.addEventListener("dragover", function (e) { e.preventDefault(); row.classList.add("dgame-drop"); });
          row.addEventListener("dragleave", function () { row.classList.remove("dgame-drop"); });
          row.addEventListener("drop", function (e) { e.preventDefault(); row.classList.remove("dgame-drop"); reorderDevGames(e.dataTransfer.getData("text/plain"), id); });
          panel.appendChild(row);
        });
        picker.appendChild(panel);
        // click anywhere else closes the picker
        setTimeout(function () { document.addEventListener("click", function _c() { ui.devPickerOpen = false; document.removeEventListener("click", _c); if (ui.view === "devboard") render(); }, { once: true }); }, 0);
      }
      filters.appendChild(picker);

      // 🧩 asset-request notification — devs request assets, admin sees them here
      const openReqs = assetReqData().filter(function (r) { return (ui.devGame ? r.gameId === ui.devGame : true) && !r.done; });
      const reqBtn = el('<button class="devreq-btn ghost-btn" type="button">🧩 Asset Requests' + (openReqs.length ? ' <span class="devreq-noti">' + openReqs.length + "</span>" : "") + "</button>");
      reqBtn.onclick = function () { openAssetReqModal(ui.devGame || null); };
      filters.appendChild(reqBtn);
      c.appendChild(filters);
    }

    let tasks = DB.notes.filter(function (n) { return n.status === "approved" && n.kind !== "image_gen"; });
    if (ui.devGame) tasks = tasks.filter(function (n) { return tabGameId(n.tabId) === ui.devGame; });
    else if (isDev()) {
      // no game selected (none assigned): show only assigned games' tasks (likely none)
      const ids = (me && me.gameIds) || [];
      tasks = tasks.filter(function (n) { return ids.indexOf(tabGameId(n.tabId)) >= 0; });
      if (!ids.length) { c.appendChild(el('<div class="empty-state">No games assigned to you yet — ask your admin to give you access.</div>')); return; }
    }

    // two lanes: big feature tasks vs small bugs (fix-whenever)
    const mainTasks = tasks.filter(function (n) { return !n.bug; });
    const bugTasks = tasks.filter(function (n) { return n.bug; });

    c.appendChild(el('<div class="lane-head">📋 Main Tasks <span class="lane-count">' + mainTasks.length + '</span> <span class="muted-small" style="font-weight:500">· drag a card down to Small Bugs to reclassify it</span></div>'));
    c.appendChild(buildBoard(mainTasks, false));
    c.appendChild(el('<div class="lane-head" style="margin-top:26px">🐛 Small Bugs <span class="lane-count">' + bugTasks.length + '</span> <span class="muted-small" style="font-weight:500">· fix whenever · drag up to Main Tasks</span></div>'));
    c.appendChild(buildBoard(bugTasks, true));
  }

  function buildBoard(tasks, laneBug) {
    const board = el('<div class="board"></div>');
    DEV_COLUMNS.forEach(function (colKey) {
      const colTasks = tasks
        .filter(function (n) { return (n.devStatus || "pending") === colKey; })
        .sort(function (a, b) { return (b.approvedAt || 0) - (a.approvedAt || 0); });
      const col = el('<div class="board-col col-' + colKey + '"></div>');
      col.appendChild(el(
        '<div class="board-col-head"><span>' + DEV_STATUS[colKey].label + '</span><span class="col-count">' + colTasks.length + '</span></div>'
      ));
      if (!colTasks.length) col.appendChild(el('<div class="board-empty">Drop tasks here</div>'));
      const ordered = clusterChains(colTasks);
      let _ti = 0;
      while (_ti < ordered.length) {
        const cid = noteChainId(ordered[_ti]);
        if (cid && ordered[_ti + 1] && noteChainId(ordered[_ti + 1]) === cid) {
          const group = el('<div class="chain-group chain-group-task"></div>');
          while (_ti < ordered.length && noteChainId(ordered[_ti]) === cid) {
            group.appendChild(buildTaskCard(ordered[_ti]));
            if (_ti + 1 < ordered.length && noteChainId(ordered[_ti + 1]) === cid) group.appendChild(el('<div class="chain-link"><span>🔗</span></div>'));
            _ti++;
          }
          col.appendChild(group);
        } else { col.appendChild(buildTaskCard(ordered[_ti])); _ti++; }
      }

      // drag-and-drop target
      col.addEventListener("dragover", function (e) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.classList.add("drag-over"); });
      col.addEventListener("dragleave", function (e) { if (!col.contains(e.relatedTarget)) col.classList.remove("drag-over"); });
      col.addEventListener("drop", function (e) {
        e.preventDefault();
        col.classList.remove("drag-over");
        const id = e.dataTransfer.getData("text/plain");
        const note = noteById(id);
        if (note && note.status === "approved") {
          let changed = false;
          if (note.devStatus !== colKey) { note.devStatus = colKey; recordDevMove(note, colKey); changed = true; }
          // dropping into the other lane reclassifies Main Task <-> Small Bug
          if (typeof laneBug === "boolean" && !!note.bug !== laneBug) { note.bug = laneBug; changed = true; }
          if (changed) { Store.save(DB); render(); }
        }
      });
      board.appendChild(col);
    });
    return board;
  }

  function buildTaskCard(n) {
    const _chainId = noteChainId(n);
    const card = el('<div class="task-card' + (ui.chaining === n.id ? " chain-anchor" : "") + (ui.chainHL && _chainId === ui.chainHL ? " chain-hl" : "") + '" draggable="true"></div>');
    card.style.borderLeftColor = n.authorColor || "#2ec4b6";
    card.addEventListener("dragstart", function (e) {
      e.dataTransfer.setData("text/plain", n.id);
      e.dataTransfer.effectAllowed = "move";
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", function () { card.classList.remove("dragging"); });
    const unanswered = (n.comments || []).some(function (cm) { return cm.role === "developer"; });
    const dev = isDev();
    // developers get a clean card: just the note, image, and date — no author/tab/game/category
    if (!dev) {
      card.appendChild(el(
        '<div class="task-project">🎮 ' + esc(gameName(tabGameId(n.tabId))) +
        (catLabel(n.category) ? ' <span class="cat-badge cat-' + esc(n.category) + '">' + esc(catLabel(n.category)) + "</span>" : "") +
        "</div>"
      ));
    }
    if (n.text) { const d = el('<div class="task-desc"></div>'); d.textContent = n.text.length > 140 ? n.text.slice(0, 140) + "…" : n.text; card.appendChild(d); }
    const imgs = n.images || []; // ⚠️ keep this variable — the 🖼 count in the footer below uses it (removing it broke the whole board once)
    // show EVERY picture, whole (no cropping) — cut-off single thumbnails were confusing the devs.
    imgs.forEach(function (src) {
      const im = el('<img class="task-thumb" src="' + src + '" />');
      im.onclick = function (e) { e.stopPropagation(); openLightbox(src, { onDraw: adminDrawOn(n, src) }); };
      card.appendChild(im);
    });
    // video example (Google Drive) attached during review — devs can watch it
    const _taskVid = noteVideo(n);
    if (_taskVid) card.appendChild(buildVideoExample(_taskVid, null, videoRemover(n)));
    card.appendChild(el(
      '<div class="task-meta">' +
      (dev ? "" : "📄 " + esc(tabName(n.tabId)) + " · 👤 " + esc(n.authorName) + " · ") +
      "✅ " + (n.approvedAt ? fmtDateTime(n.approvedAt) : "—") +
      (imgs.length > 1 ? ' · 🖼 ' + imgs.length : "") +
      ((n.comments && n.comments.length) ? ' · 💬 ' + n.comments.length : "") + "</div>"
    ));
    if (unanswered) card.appendChild(el('<div class="task-flag">⚑ has comments</div>'));
    if (isBlocked(n)) card.appendChild(el('<div class="task-flag task-flag-blocked">🚧 waiting on an asset</div>'));
    if (!noteVideo(n) && noteVideoReq(n)) card.appendChild(el('<div class="task-flag task-flag-vid">🎬 video requested — paste a link to finish</div>'));
    // replies ride along with the task — a full thread you can add to or delete from (right-click → Reply)
    const _reps = noteReplies(n.id);
    if (_reps.length || (ui.replyOpen && ui.replyOpen[n.id])) {
      card.appendChild(buildReplyPanel(n, { header: "📎 Note from the team" }));
    }
    // right-click to move it between lanes (anyone, incl. devs) or delete it — even once Finished
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      // CHAIN MODE: a 2nd right-click on another task links them instantly (devs + admins can chain here)
      if (ui.chaining && ui.chaining !== n.id) {
        chainNotes(ui.chaining, n.id); ui.chaining = null; toast("🔗 Chained!"); render(); return;
      }
      const items = [];
      // chain related tasks together
      if (ui.chaining === n.id) items.push({ label: "✖ Cancel chaining", onClick: function () { ui.chaining = null; toast("Chaining cancelled"); render(); } });
      else items.push({ label: "🔗 Chain with another task", onClick: function () { ui.chaining = n.id; toast("🔗 Now right-click another task to chain it"); render(); } });
      if (_chainId) items.push({ label: "⛓ Remove from chain", onClick: function () { unchainNote(n); } });
      // leave a reply / note right on the task (rides along with it)
      items.push({ label: "💬 Reply / leave a note", onClick: function () { ui.replyOpen = ui.replyOpen || {}; ui.replyOpen[n.id] = true; ui.replyFocusId = n.id; render(); } });
      // 🎬 video example — request one, or just paste the link to fulfill it (devs drop the link in and it's done)
      if (noteVideo(n)) {
        items.push({ label: "🎥 Replace video (paste link)", onClick: function () { sendVideoExample(n); } });
        if (isAdmin()) items.push({ label: "🗑 Remove video", onClick: function () { delTomb("noteVideos", n.id); delete noteVideos()[n.id]; Store.save(DB); render(); } });
      } else {
        items.push({ label: "🎥 Add a video (paste the link)", onClick: function () { sendVideoExample(n); } });
        if (noteVideoReq(n)) items.push({ label: "✓ Video requested — cancel", onClick: function () { delete noteVideoReqs()[n.id]; Store.save(DB); toast("Request cancelled"); render(); } });
        else items.push({ label: "🎬 Request a video", onClick: function () { requestVideo(n); } });
      }
      // when a task is Finished, the dev can explicitly ask the author to re-test it
      if (n.devStatus === "finished" && (isDev() || isAdmin())) {
        items.push({ label: "🔁 Ask author to re-test", onClick: function () {
          DB.settings.devActivity = DB.settings.devActivity || {};
          const da = DB.settings.devActivity[n.id] || { status: "finished", at: Date.now() };
          da.retestRequested = true; da.retestBy = me.name; da.retestAt = Date.now();
          DB.settings.devActivity[n.id] = da;
          if (DB.settings.liveOk) delete DB.settings.liveOk[n.id]; // re-surface even if they'd closed it
          // re-light the author's notification badge
          const author = DB.profiles.find(function (p) { return p.name === n.authorName; });
          if (author && DB.settings.rejSeen && DB.settings.rejSeen[author.id]) delete DB.settings.rejSeen[author.id]["live-" + n.id];
          logActivity("dev_finished", "Asked " + (n.authorName || "the author") + " to re-test “" + noteSnippet(n) + "”", { entity: "note", entityId: n.id });
          Store.save(DB); toast("Asked " + (n.authorName || "the author") + " to re-test"); render();
        } });
      }
      // need an asset to finish → pings admin + pauses this task's clock
      if (n.devStatus !== "finished" && (isDev() || isAdmin())) {
        const blockedNow = isBlocked(n);
        items.push({ label: blockedNow ? "▶ Got the asset — resume" : "🚧 Need more asset (ping admin + pause)", onClick: function () { toggleBlocked(n); } });
      }
      items.push({ label: n.bug ? "📋 Move to Main Tasks" : "🐛 Move to Small Bugs", onClick: function () { n.bug = !n.bug; Store.save(DB); render(); } });
      items.push({ label: "🗑 Delete task", danger: true, onClick: function () {
        uiConfirm("Delete this task? It removes the note for everyone.", function () {
          DB.notes = DB.notes.filter(function (x) { return x.id !== n.id; }); Store.save(DB); render();
        }, { title: "Delete task", okLabel: "Delete", danger: true });
      } });
      showContextMenu(e.clientX, e.clientY, items);
    });
    card.onclick = function () { openDetail(n.id); };
    return card;
  }

  /* =====================================================================
     TASK / NOTE DETAIL MODAL (status changes + comments)
     ===================================================================== */
  function renderComment(cm) {
    const c = el('<div class="comment"></div>');
    c.appendChild(el('<div class="comment-head"><span class="c-role">' + esc(cm.role.replace("_", " ")) + '</span> · ' + esc(cm.author) + ' · ' + fmtDateTime(cm.at) + "</div>"));
    const body = el('<div class="comment-body"></div>'); body.textContent = cm.text; c.appendChild(body);
    return c;
  }

  function openDetail(noteId) {
    ui.openNoteId = noteId;
    const n = noteById(noteId);
    if (!n) return;
    $("#detail-title").textContent = tabName(n.tabId) + " — task";
    const body = $("#detail-body");
    body.innerHTML = "";

    const gameRow = el('<div class="detail-game">🎮 ' + esc(gameName(tabGameId(n.tabId))) + " · 📄 " + esc(tabName(n.tabId)) + "</div>");
    const histBtn = el('<button class="ghost-btn" type="button" style="margin-left:8px;padding:3px 10px;font-size:12px">🕓 History</button>');
    histBtn.onclick = function () { openHistory(n.id, "“" + noteSnippet(n) + "”"); };
    gameRow.appendChild(histBtn);
    body.appendChild(gameRow);
    if (!isDev() && catLabel(n.category)) {
      body.appendChild(el('<div style="margin-bottom:4px"><span class="cat-badge cat-' + esc(n.category) + '">' + esc(catLabel(n.category)) + "</span></div>"));
    }

    if (n.text) {
      const sec = el('<div class="detail-section" style="margin-top:0"><h4>Description</h4></div>');
      const t = el('<div class="note-text"></div>'); t.textContent = n.text; sec.appendChild(t); body.appendChild(sec);
    }

    (n.images || []).forEach(function (src) {
      const img = el('<img class="detail-img" src="' + src + '" />');
      img.onclick = function () { openLightbox(src, { onDraw: adminDrawOn(n, src) }); };
      body.appendChild(img);
    });

    // replies attached from the review stage (the team's note to the developer)
    const _detReps = noteReplies(n.id);
    if (_detReps.length) {
      const rsec = el('<div class="detail-section"><h4>📎 Note from the team</h4></div>');
      _detReps.forEach(function (r) {
        const row = el('<div class="comment"></div>');
        // devs don't need the internal author name; admins/others still see it
        row.appendChild(el('<div class="comment-head">' + (isDev() ? "" : '<span class="user-dot" style="background:' + (r.byColor || "#5b8cff") + '"></span> ' + esc(r.by) + " · ") + fmtDateTime(r.at) + "</div>"));
        const tx = el('<div class="comment-body"></div>'); tx.textContent = r.text; row.appendChild(tx);
        rsec.appendChild(row);
      });
      body.appendChild(rsec);
    }

    // status controls (developer + admin can move tasks)
    if (isDev() || isAdmin()) {
      const ssec = el('<div class="detail-section"><h4>Status</h4></div>');
      const row = el('<div class="status-row"></div>');
      DEV_COLUMNS.forEach(function (k) {
        const active = (n.devStatus || "pending") === k ? " active s-" + k : "";
        const btn = el('<button class="ghost-btn status-pick' + active + '" type="button">' + DEV_STATUS[k].label + "</button>");
        btn.onclick = function () { const live = DB.notes.find(function (x) { return x.id === n.id; }) || n; live.devStatus = k; recordDevMove(live, k); Store.save(DB); openDetail(noteId); render(); };
        row.appendChild(btn);
      });
      ssec.appendChild(row);
      // need an asset → ping admin + pause this task's clock
      if (n.devStatus !== "finished") {
        const blockedNow = isBlocked(n);
        const blk = el('<button class="ghost-btn" type="button" style="margin-top:10px">' + (blockedNow ? "▶ Got the asset — resume" : "🚧 Need more asset (ping admin · pause timer)") + "</button>");
        blk.onclick = function () { toggleBlocked(n); closeDetail(); };
        ssec.appendChild(blk);
      }
      body.appendChild(ssec);
    }

    // discussion thread — ONE shared thread for dev ↔ admin ↔ note author. Everyone in it gets notified
    // (admins are always in it), and each new reply re-pings. Replaces the old admin-only comment box.
    if (isDev() || isAdmin() || n.authorName === me.name) {
      // any legacy "Comments / questions" from before are shown read-only so nothing is lost
      if (n.comments && n.comments.length) {
        const oldSec = el('<div class="detail-section"><h4>💬 Earlier comments</h4></div>');
        const list = el('<div class="comment-list"></div>');
        n.comments.forEach(function (cm) { list.appendChild(renderComment(cm)); });
        oldSec.appendChild(list); body.appendChild(oldSec);
      }
      const dsec = el('<div class="detail-section"><h4>💬 Questions &amp; replies</h4><p class="hint" style="margin-top:0">Ask the admin or the note-taker here. Everyone in the thread gets a notification — and again each time someone replies.</p></div>');
      dsec.appendChild(buildReplyPanel(n, { onReply: function () { openDetail(noteId); } }));
      body.appendChild(dsec);
    }

    $("#detail-modal").classList.remove("hidden");
  }
  function closeDetail() { $("#detail-modal").classList.add("hidden"); ui.openNoteId = null; }

  /* =====================================================================
     WORK LOG (note taker logs their own time)
     ===================================================================== */
  function addTimeEntry(entry) {
    DB.timeEntries.push(entry);
    logActivity("time_logged", "Logged " + fmtMinutes(entry.minutes || 0) + (entry.gameId ? " on " + gameName(entry.gameId) : "") + (entry.activity ? " · " + entry.activity : ""), { entity: "time", entityId: entry.id, who: entry.userName, whoColor: entry.userColor });
    Store.save(DB);
  }
  function deleteTimeEntry(id) {
    uiConfirm("Delete this time entry?", function () {
      DB.timeEntries = DB.timeEntries.filter(function (e) { return e.id !== id; });
      Store.save(DB); render();
    }, { title: "Delete entry", okLabel: "Delete", danger: true });
  }

  /* ----- Weekly availability — "when are you usually on?" (settings blob, no DB column) ----- */
  const AVAIL_DAYS = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]];
  // the two timezones the team works in — labels + flag + IANA zone (Intl handles DST automatically)
  const AVAIL_TZS = [["America/Los_Angeles", "🇺🇸 USA (PT)", "🇺🇸"], ["Asia/Manila", "🇵🇭 Philippines", "🇵🇭"]];
  function tzDefault() { return "America/Los_Angeles"; }
  function tzMeta(tz) { return AVAIL_TZS.find(function (z) { return z[0] === tz; }) || AVAIL_TZS[0]; }
  function tzFlag(tz) { return tzMeta(tz)[2]; }
  function tzNow(tz) { try { return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date()); } catch (e) { return ""; } }
  // whole-hour difference between two timezones right now (handles DST). add this to a fromTz hour to get the toTz hour.
  function tzShiftHours(toTz, fromTz) {
    if (toTz === fromTz) return 0;
    try {
      const now = new Date();
      const off = function (tz) { return (new Date(now.toLocaleString("en-US", { timeZone: tz })) - new Date(now.toLocaleString("en-US", { timeZone: "UTC" }))) / 3600000; };
      return Math.round(off(toTz) - off(fromTz));
    } catch (e) { return 0; }
  }
  // every shift someone set for one day. OLD saves are a single {on,off} (kept as-is — nobody's data is
  // touched); NEW saves can add extra open shifts in .more[] (e.g. Monday 2–5 AM AND 6–8 PM). Old devices
  // simply show the first shift and carry .more along untouched.
  function dayShifts(v) {
    if (!v || v === "off") return [];
    const out = [];
    if (v.on != null || v.off != null) out.push({ on: v.on == null ? null : v.on, off: v.off == null ? null : v.off });
    (v.more || []).forEach(function (r) { if (r && (r.on != null || r.off != null)) out.push({ on: r.on == null ? null : r.on, off: r.off == null ? null : r.off }); });
    return out;
  }
  // a person's saved range(s) relabeled into the admin's chosen view timezone
  function availRangeLabelTz(v, personTz, viewTz) {
    if (v === "off") return "🚫 Off";
    const shifts = dayShifts(v);
    if (!shifts.length) return "—";
    const sh = tzShiftHours(viewTz, personTz || tzDefault());
    const cv = function (h) { return (h == null) ? "?" : hourLabel(((h + sh) % 24 + 24) % 24); };
    return shifts.map(function (r) { return cv(r.on) + "–" + cv(r.off); }).join(" · ");
  }
  // current weekday-key + hour + minute in a timezone (to draw the "now" line)
  function tzNowParts(tz) {
    try {
      const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
      const get = function (t) { const x = p.find(function (q) { return q.type === t; }); return x ? x.value : ""; };
      let hour = parseInt(get("hour"), 10); if (hour === 24) hour = 0;
      return { wd: get("weekday").toLowerCase().slice(0, 3), hour: hour, minute: parseInt(get("minute"), 10) || 0 };
    } catch (e) { return null; }
  }
  // a tiny instant tooltip for the coverage cells (who's on at this hour)
  let _availTip = null;
  function showAvailTip(x, y, html) {
    if (!_availTip) { _availTip = el('<div class="avail-tip"></div>'); document.body.appendChild(_availTip); }
    _availTip.innerHTML = html; _availTip.style.display = "block";
    _availTip.style.left = Math.min(x + 12, window.innerWidth - 230) + "px";
    _availTip.style.top = (y + 16) + "px";
  }
  function hideAvailTip() { if (_availTip) _availTip.style.display = "none"; }
  let _availAdminTimer = null;
  // for one weekday, how many people are on at each of the 24 hours (in the view tz) + who
  function dayCoverage(dayKey, viewTz, people, all) {
    const counts = new Array(24).fill(0), namesAt = [];
    for (let i = 0; i < 24; i++) namesAt.push([]);
    people.forEach(function (p) {
      const av = all[p.id] || {};
      const sh = tzShiftHours(viewTz, av.tz || tzDefault());
      dayShifts(av[dayKey]).forEach(function (v) {
        if (v.on == null || v.off == null) return; // need a full range to place it on the clock
        let on = ((v.on + sh) % 24 + 24) % 24, off = ((v.off + sh) % 24 + 24) % 24;
        if (on === off) return;
        let h = on, guard = 0;
        while (h !== off && guard < 24) {
          if (namesAt[h].indexOf(p.name) < 0) { counts[h]++; namesAt[h].push(p.name); } // overlapping shifts count once
          h = (h + 1) % 24; guard++;
        }
      });
    });
    return { counts: counts, namesAt: namesAt };
  }
  let _availClockTimer = null;
  function hourLabel(h) { const ap = h < 12 ? "AM" : "PM"; let hh = h % 12; if (hh === 0) hh = 12; return hh + " " + ap; }
  function availabilityAll() { DB.settings.availability = DB.settings.availability || {}; return DB.settings.availability; }
  // total hours someone says they're available across the whole week (timezone-independent — it's a span)
  function personWeeklyHours(pid, all) {
    const av = all[pid] || {};
    let total = 0;
    AVAIL_DAYS.forEach(function (d) {
      dayShifts(av[d[0]]).forEach(function (v) {
        if (v.on == null || v.off == null) return;
        total += ((v.off - v.on) % 24 + 24) % 24; // wraps past midnight
      });
    });
    return total;
  }
  function availRangeLabel(v) {
    if (v === "off") return "🚫 Off";
    const shifts = dayShifts(v);
    if (!shifts.length) return "—";
    return shifts.map(function (r) { return (r.on == null ? "?" : hourLabel(r.on)) + "–" + (r.off == null ? "?" : hourLabel(r.off)); }).join(" · ");
  }
  // the questionnaire shown on the right of $ubmit Time
  function buildAvailabilityPanel(host) {
    const all = availabilityAll();
    const av = all[me.id] = all[me.id] || {};
    av.tz = av.tz || tzDefault();
    const panel = el('<div class="avail-panel"></div>');
    panel.appendChild(el('<h3 class="avail-h">🗓 When are you usually on?</h3>'));
    panel.appendChild(el('<p class="hint" style="margin-top:0">Pick your timezone, then set your usual hours so the team can see when we’re covered. Saves instantly.</p>'));
    // ---- timezone picker + live "right now it's…" clock (so USA / Philippines times don't get confused) ----
    const tzRow = el('<div class="avail-tz"></div>');
    AVAIL_TZS.forEach(function (z) {
      const b = el('<button type="button" class="avail-tz-btn' + (av.tz === z[0] ? " on" : "") + '">' + z[1] + "</button>");
      b.onclick = function () { av.tz = z[0]; av._t = Date.now(); Store.save(DB); host.innerHTML = ""; buildAvailabilityPanel(host); };
      tzRow.appendChild(b);
    });
    panel.appendChild(tzRow);
    const clock = el('<div class="avail-clock"></div>');
    function paintClock() { clock.innerHTML = "🕐 Right now in " + esc(tzMeta(av.tz)[1]) + ": <b>" + esc(tzNow(av.tz)) + "</b>"; }
    paintClock();
    panel.appendChild(clock);
    if (_availClockTimer) clearInterval(_availClockTimer);
    _availClockTimer = setInterval(function () {
      if (!document.body.contains(clock)) { clearInterval(_availClockTimer); _availClockTimer = null; return; }
      paintClock();
    }, 15000);
    panel.appendChild(el('<div class="avail-tz-note">Your hours below are in <b>' + esc(tzMeta(av.tz)[1]) + "</b> time.</div>"));
    const listEl = el('<div class="avail-list"></div>');
    panel.appendChild(listEl);
    function timeSelect(val, ph) {
      const s = el('<select class="avail-time ui-select"></select>');
      s.appendChild(el('<option value="">' + ph + "</option>"));
      for (let h = 0; h < 24; h++) { const o = el('<option value="' + h + '">' + hourLabel(h) + "</option>"); if (val === h) o.selected = true; s.appendChild(o); }
      return s;
    }
    // MULTIPLE OPEN SHIFTS per day (e.g. Monday 2–5 AM and 6–8 PM). Storage stays back-compatible:
    // the FIRST shift is the classic {on, off} (old saves untouched — nobody's data is migrated or lost),
    // extra shifts live in .more[]. setShifts rebuilds a day from the visible rows.
    const _blankRows = {}; // dk → how many empty "add another shift" rows are showing (UI-only until a time is picked)
    function shiftsOf(dk) { const cur = av[dk]; return (cur && cur !== "off") ? dayShifts(cur) : []; }
    function setShifts(dk, shifts) {
      const clean = (shifts || []).filter(function (r) { return r && (r.on != null || r.off != null); });
      if (!clean.length) delete av[dk];
      else {
        const rec = { on: clean[0].on == null ? null : clean[0].on, off: clean[0].off == null ? null : clean[0].off };
        if (clean.length > 1) rec.more = clean.slice(1).map(function (r) { return { on: r.on == null ? null : r.on, off: r.off == null ? null : r.off }; });
        av[dk] = rec;
      }
      av._t = Date.now(); Store.save(DB); renderList();
    }
    function dayRow(dk, dlabel) {
      const cur = av[dk], off = cur === "off";
      const row = el('<div class="avail-row' + (off ? " avail-rowoff" : "") + '"></div>');
      // top line: day name + the "Won't be on" toggle on the right (own line — never overlaps the times)
      const head = el('<div class="avail-head"></div>');
      head.appendChild(el('<span class="avail-day">' + esc(dlabel) + "</span>"));
      const tgl = el('<button class="avail-na' + (off ? " on" : "") + '" type="button">' + (off ? "↩ I’ll be on" : "Won’t be on") + "</button>");
      tgl.onclick = function () { _blankRows[dk] = 0; if (off) delete av[dk]; else av[dk] = "off"; av._t = Date.now(); Store.save(DB); renderList(); };
      head.appendChild(tgl);
      row.appendChild(head);
      if (off) { row.appendChild(el('<div class="avail-offnote">🚫 Not on this day</div>')); return row; }
      // one On → Off line per shift (+ blank rows being filled in)
      const drawRows = shiftsOf(dk);
      for (let b = 0; b < (_blankRows[dk] || 0); b++) drawRows.push({ on: null, off: null, _blank: true });
      if (!drawRows.length) drawRows.push({ on: null, off: null, _blank: true }); // always show at least one line
      drawRows.forEach(function (shf, idx) {
        const ctrl = el('<div class="avail-ctrl"></div>');
        const onSel = timeSelect(typeof shf.on === "number" ? shf.on : null, "On…");
        const offSel = timeSelect(typeof shf.off === "number" ? shf.off : null, "Off…");
        function commit(field, valStr) {
          const val = valStr === "" ? null : parseInt(valStr, 10);
          const arr = shiftsOf(dk);
          if (idx < arr.length) arr[idx][field] = val;
          else { // a blank row just got its first time → becomes a real shift
            arr.push(field === "on" ? { on: val, off: null } : { on: null, off: val });
            if (_blankRows[dk]) _blankRows[dk]--;
          }
          setShifts(dk, arr);
        }
        onSel.onchange = function () { commit("on", onSel.value); };
        offSel.onchange = function () { commit("off", offSel.value); };
        ctrl.appendChild(el('<span class="avail-cap">On</span>')); ctrl.appendChild(onSel);
        ctrl.appendChild(el('<span class="avail-to">→</span>'));
        ctrl.appendChild(el('<span class="avail-cap">Off</span>')); ctrl.appendChild(offSel);
        if (drawRows.length > 1) {
          const rm = el('<button class="avail-shift-rm" type="button" title="Remove this shift">✕</button>');
          rm.onclick = function () {
            if (shf._blank) { _blankRows[dk] = Math.max(0, (_blankRows[dk] || 0) - 1); renderList(); return; }
            const arr = shiftsOf(dk); arr.splice(idx, 1); setShifts(dk, arr);
          };
          ctrl.appendChild(rm);
        }
        row.appendChild(ctrl);
      });
      // open shifts: not locked to one block — add as many On→Off ranges as the day needs
      const addBtn = el('<button class="avail-addshift" type="button">＋ Add another shift</button>');
      addBtn.onclick = function () { _blankRows[dk] = (_blankRows[dk] || 0) + 1; renderList(); };
      row.appendChild(addBtn);
      return row;
    }
    function renderList() { listEl.innerHTML = ""; AVAIL_DAYS.forEach(function (d) { listEl.appendChild(dayRow(d[0], d[1])); }); }
    renderList();
    host.appendChild(panel);
  }
  // who actually uses the app — total active time per person, ranked (idle after 7 min doesn't count)
  function buildAppUsageCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"></div>');
    card.appendChild(el("<h3>⏱ Time on the app</h3>"));
    card.appendChild(el('<p class="hint" style="margin-top:0">Total <b>active</b> time each person has spent in the app (idle &gt; 7 min doesn’t count). Low number = they hop on, poke around and leave; high = they actually live in it.</p>'));
    const rows = DB.profiles.filter(isProfileApproved)
      .map(function (p) { return { name: p.name, color: p.color, total: appTimeTotal(p.id) }; })
      .sort(function (a, b) { return b.total - a.total; });
    if (!rows.length) { card.appendChild(el('<p class="hint">No data yet.</p>')); return card; }
    const list = el('<div class="appusage-list"></div>');
    rows.forEach(function (r, i) {
      const medal = i === 0 ? "🥇" : (i === 1 ? "🥈" : (i === 2 ? "🥉" : (i + 1)));
      list.appendChild(el('<div class="appusage-row"><span class="appusage-rank">' + medal + '</span><span class="user-dot" style="background:' + (r.color || "#5b8cff") + '"></span><b class="appusage-name">' + esc(r.name) + '</b><span class="appusage-time' + (r.total ? "" : " zero") + '">' + (r.total ? esc(fmtAppTime(r.total)) : "—") + "</span></div>"));
    });
    card.appendChild(list);
    return card;
  }
  // admin overview (top of $ubmit Time) — everyone's hours, converted to one timezone, with coverage timelines + weekly-hours ranking
  function buildAvailabilityCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"></div>');
    card.appendChild(el("<h3>🗓 Team availability</h3>"));
    const all = availabilityAll();
    const people = DB.profiles.filter(isProfileApproved).filter(function (p) {
      const roles = p.roles || [];
      return roles.indexOf("note_taker") >= 0 || roles.indexOf("asset_manager") >= 0 || roles.indexOf("admin") >= 0 || all[p.id];
    }).sort(function (a, b) { return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1; });
    ui.availViewTz = ui.availViewTz || tzDefault();
    const viewTz = ui.availViewTz;
    card.appendChild(el('<p class="hint" style="margin-top:0">Everyone’s hours, all converted to one timezone so you can compare. Hover the bars to see exactly who’s on each hour. Red = nobody’s covering it.</p>'));
    // ---- timezone toggle: show all times in USA or Philippines time ----
    const tzRow = el('<div class="avail-vtz"></div>');
    tzRow.appendChild(el('<span class="avail-vtz-lbl">Show all times in:</span>'));
    AVAIL_TZS.forEach(function (z) {
      const b = el('<button type="button" class="avail-vtz-btn' + (viewTz === z[0] ? " on" : "") + '">' + z[1] + "</button>");
      b.onclick = function () { ui.availViewTz = z[0]; render(); };
      tzRow.appendChild(b);
    });
    card.appendChild(tzRow);
    if (!people.length) { card.appendChild(el('<p class="hint">No availability set yet.</p>')); return card; }

    // live "right now" clock for the chosen timezone
    const clk = el('<div class="avail-now-clock"></div>');
    function paintAdminClock() { clk.innerHTML = "🕐 Right now in " + esc(tzMeta(viewTz)[1]) + ": <b>" + esc(tzNow(viewTz)) + "</b> <span class=\"anc-hint\">(orange line on today’s row)</span>"; }
    paintAdminClock();
    card.appendChild(clk);

    // ---- coverage timelines: one 24h bar per day, green where someone's on, with peak headcount ----
    card.appendChild(el('<div class="avail-axis"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>11p</span></div>'));
    const tl = el('<div class="avail-timelines"></div>');
    const np = tzNowParts(viewTz);
    AVAIL_DAYS.forEach(function (d) {
      const cov = dayCoverage(d[0], viewTz, people, all);
      let peak = 0; for (let h = 0; h < 24; h++) peak = Math.max(peak, cov.counts[h]);
      const isToday = np && d[0] === np.wd;
      const row = el('<div class="avail-tlrow' + (isToday ? " today" : "") + '"></div>');
      row.appendChild(el('<div class="avail-tlday">' + esc(d[1].slice(0, 3)) + (isToday ? ' <span class="avail-tlnow">now</span>' : "") + "</div>"));
      const bar = el('<div class="avail-tlbar"></div>');
      for (let h = 0; h < 24; h++) {
        const n = cov.counts[h];
        const cell = el('<div class="avail-tlcell ' + (n > 0 ? "on" : "off") + '"></div>');
        if (n > 0) cell.style.background = "rgba(94,192,127," + Math.min(1, 0.35 + n * 0.22).toFixed(2) + ")";
        const tip = "<b>" + esc(hourLabel(h)) + "</b><br>" + (n ? esc(cov.namesAt[h].join(", ")) + " <span style='opacity:.7'>(" + n + ")</span>" : "<span style='opacity:.7'>nobody on</span>");
        cell.onmouseenter = function (ev) { showAvailTip(ev.clientX, ev.clientY, tip); };
        cell.onmousemove = function (ev) { showAvailTip(ev.clientX, ev.clientY, tip); };
        cell.onmouseleave = hideAvailTip;
        bar.appendChild(cell);
      }
      // the "now" line on today's row
      if (isToday) { const pos = ((np.hour + np.minute / 60) / 24) * 100; bar.appendChild(el('<div class="avail-nowline" style="left:' + pos.toFixed(2) + '%"></div>')); }
      row.appendChild(bar);
      row.appendChild(el('<div class="avail-tlpeak' + (peak ? "" : " gap") + '">' + (peak ? "👥 " + peak : "GAP") + "</div>"));
      tl.appendChild(row);
    });
    card.appendChild(tl);
    // keep the clock + now-line live
    if (_availAdminTimer) clearInterval(_availAdminTimer);
    _availAdminTimer = setInterval(function () {
      if (!document.body.contains(clk)) { clearInterval(_availAdminTimer); _availAdminTimer = null; return; }
      paintAdminClock();
      const p2 = tzNowParts(viewTz);
      if (p2) { const left = (((p2.hour + p2.minute / 60) / 24) * 100).toFixed(2) + "%"; tl.querySelectorAll(".avail-nowline").forEach(function (nl) { nl.style.left = left; }); }
    }, 60000);

    // ---- the per-person table, times converted into the chosen timezone ----
    // ranked by who says they're available the MOST hours per week (top = most available)
    const ranked = people.slice().sort(function (a, b) {
      const ha = personWeeklyHours(a.id, all), hb = personWeeklyHours(b.id, all);
      if (hb !== ha) return hb - ha;
      return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1;
    });
    card.appendChild(el('<div class="avail-rank-note">🏅 Ranked by most available time per week — most at the top.</div>'));
    const table = el('<table class="avail-table"></table>');
    let head = "<thead><tr><th>#</th><th>Person</th>";
    AVAIL_DAYS.forEach(function (d) { head += "<th>" + esc(d[1].slice(0, 3)) + "</th>"; });
    head += '<th class="avail-total-h">Total / wk</th></tr></thead>';
    table.appendChild(el(head));
    const tbody = el("<tbody></tbody>");
    ranked.forEach(function (p, i) {
      const ptz = (all[p.id] || {}).tz || tzDefault();
      const hrs = personWeeklyHours(p.id, all);
      const medal = i === 0 ? "🥇" : (i === 1 ? "🥈" : (i === 2 ? "🥉" : (i + 1)));
      let tr = '<tr><td class="avail-rank">' + medal + '</td><td class="avail-person"><span class="user-dot" style="background:' + (p.color || "#5b8cff") + '"></span>' + esc(p.name) + ' <span class="avail-tzflag" title="their timezone: ' + esc(tzMeta(ptz)[1]) + '">' + tzFlag(ptz) + "</span></td>";
      AVAIL_DAYS.forEach(function (d) { const v = (all[p.id] || {})[d[0]]; const cls = v === "off" ? " avoff" : (dayShifts(v).length ? " avon" : ""); tr += '<td class="avail-cell' + cls + '">' + esc(availRangeLabelTz(v, ptz, viewTz)) + "</td>"; });
      tr += '<td class="avail-total' + (hrs ? "" : " zero") + '">' + (hrs ? hrs + "h" : "—") + "</td></tr>";
      tbody.appendChild(el(tr));
    });
    table.appendChild(tbody);
    const wrap = el('<div class="avail-table-wrap"></div>'); wrap.appendChild(table); card.appendChild(wrap);
    return card;
  }
  function renderWorkLog() {
    $("#view-title").textContent = "🕒 My Work Log";
    const c = $("#view-container");
    c.innerHTML = "";

    // two columns: left = log your time, right = weekly availability questionnaire
    const layout = el('<div class="wl-layout"></div>');
    const left = el('<div class="wl-main"></div>');
    const side = el('<div class="wl-side"></div>');
    layout.appendChild(left); layout.appendChild(side);
    c.appendChild(layout);
    buildAvailabilityPanel(side);

    // entry form — presets depend on your role(s); you can hold several
    const WL_TYPES = [];
    if (isAssetManager()) WL_TYPES.push("Submit Asset Ad", "Finding Talent");
    if (isNoteTaker()) WL_TYPES.push("Writing notes", "Testing / bug hunting", "Watching training video", "AI work");
    if (!WL_TYPES.length) WL_TYPES.push("Writing notes", "Testing / bug hunting", "Watching training video", "AI work"); // admin / fallback
    WL_TYPES.push("Other");
    const form = el(
      '<div class="worklog-form">' +
        '<div class="wl-section-label">What did you do?</div>' +
        '<div class="wl-types"></div>' +
        '<div class="wl-other-wrap"></div>' +
        '<div class="wl-row" style="margin-top:14px">' +
          '<div class="wl-field"><label>Game</label><select class="wl-game"></select></div>' +
        "</div>" +
        '<div class="wl-section-label" style="margin-top:16px">How long?</div>' +
        '<div class="wl-chips wl-mins"></div>' +
        '<div style="margin-top:18px"><button class="primary-btn wl-add" type="button">Add time</button></div>' +
      "</div>"
    );

    const gameSel = form.querySelector(".wl-game");
    DB.games.forEach(function (g) { const o = el("<option>" + esc(g.name) + "</option>"); o.value = g.id; gameSel.appendChild(o); });
    gameSel.appendChild(el('<option value="">Other</option>'));

    const typesWrap = form.querySelector(".wl-types");
    const otherWrap = form.querySelector(".wl-other-wrap");
    const minsWrap = form.querySelector(".wl-mins");
    let selectedType = WL_TYPES[0];
    const selectedDate = todayStr();   // always logs to today — no "when" step needed
    let selectedMin = null;

    function renderTypes() {
      typesWrap.innerHTML = "";
      WL_TYPES.forEach(function (label) {
        const b = el('<button type="button" class="wl-type-btn' + (selectedType === label ? " active" : "") + '">' + esc(label) + "</button>");
        b.onclick = function () { selectedType = label; renderTypes(); renderOther(); };
        typesWrap.appendChild(b);
      });
    }
    function renderOther() {
      otherWrap.innerHTML = "";
      if (selectedType === "Other") {
        const inp = el('<input class="wl-other-input text-input" type="text" placeholder="Type what you did..." />');
        otherWrap.appendChild(inp);
        setTimeout(function () { inp.focus(); }, 0);
      }
    }
    // quick length buttons + a custom box for odd amounts
    const MIN_PRESETS = [{ m: 15, l: "15m" }, { m: 30, l: "30m" }, { m: 45, l: "45m" }, { m: 60, l: "1h" }, { m: 90, l: "1h 30" }, { m: 120, l: "2h" }, { m: 180, l: "3h" }];
    function renderMins() {
      minsWrap.innerHTML = "";
      MIN_PRESETS.forEach(function (p) {
        const b = el('<button type="button" class="wl-type-btn' + (selectedMin === p.m ? " active" : "") + '">' + esc(p.l) + "</button>");
        b.onclick = function () { selectedMin = p.m; renderMins(); };
        minsWrap.appendChild(b);
      });
      const isPreset = MIN_PRESETS.some(function (p) { return p.m === selectedMin; });
      const custom = el('<label class="wl-custom' + (!isPreset && selectedMin ? " active" : "") + '"><input type="number" class="wl-min-input" min="1" step="1" placeholder="custom" value="' + (!isPreset && selectedMin ? selectedMin : "") + '" /> min</label>');
      const mi = custom.querySelector(".wl-min-input");
      mi.oninput = function () {
        const v = parseInt(mi.value, 10);
        selectedMin = (v && v > 0) ? v : null;
        const stillPreset = MIN_PRESETS.some(function (p) { return p.m === selectedMin; });
        minsWrap.querySelectorAll(".wl-type-btn").forEach(function (btn, i) { btn.classList.toggle("active", MIN_PRESETS[i].m === selectedMin); });
        custom.classList.toggle("active", !!(selectedMin && !stillPreset));
      };
      mi.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
      minsWrap.appendChild(custom);
    }
    renderTypes(); renderOther(); renderMins();

    function submit() {
      let activity = selectedType;
      if (selectedType === "Other") {
        const o = otherWrap.querySelector(".wl-other-input");
        activity = o ? o.value.trim() : "";
        if (!activity) return uiAlert("Type what you did, or pick a work type.");
      }
      if (!selectedMin || selectedMin < 1) return uiAlert("Pick how long it took (or type custom minutes).");
      addTimeEntry({
        id: uid(), userId: me.id, userName: me.name, userColor: me.color,
        gameId: gameSel.value || null, activity: activity, minutes: selectedMin,
        date: selectedDate || todayStr(), createdAt: Date.now()
      });
      toast("✅ Logged " + fmtMinutes(selectedMin));
      render();
    }
    form.querySelector(".wl-add").onclick = submit;
    left.appendChild(form);

    // my entries
    const mine = DB.timeEntries
      .filter(function (e) { return e.userName === me.name; })
      .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : b.createdAt - a.createdAt); });

    const weekMin = mine.filter(function (e) { return inCurrentWeek(e.date); }).reduce(function (s, e) { return s + e.minutes; }, 0);
    const allMin = mine.reduce(function (s, e) { return s + e.minutes; }, 0);

    left.appendChild(el(
      '<div class="totals-bar">' +
        '<div class="total-box accent"><div class="t-label">This week</div><div class="t-value">' + fmtMinutes(weekMin) + "</div></div>" +
        '<div class="total-box"><div class="t-label">All time logged</div><div class="t-value">' + fmtMinutes(allMin) + "</div></div>" +
      "</div>"
    ));

    if (!mine.length) { left.appendChild(el('<div class="empty-state">No time logged yet. Add your first entry above.</div>')); return; }

    // group by date
    const byDate = {};
    mine.forEach(function (e) { (byDate[e.date] = byDate[e.date] || []).push(e); });
    Object.keys(byDate).sort().reverse().forEach(function (date) {
      const entries = byDate[date];
      const total = entries.reduce(function (s, e) { return s + e.minutes; }, 0);
      const group = el('<div class="day-group"></div>');
      group.appendChild(el('<div class="day-head"><span>' + esc(dateLabel(date)) + '</span><span class="day-total">' + fmtMinutes(total) + "</span></div>"));
      entries.forEach(function (e) {
        const row = el(
          '<div class="wl-entry">' +
            '<span class="wl-act">' + esc(e.activity) + (e.gameId ? ' <span class="wl-proj">· ' + esc(gameName(e.gameId)) + "</span>" : (e.projectId ? ' <span class="wl-proj">· ' + esc(tabName(e.projectId)) + "</span>" : "")) + "</span>" +
            '<span class="wl-min">' + fmtMinutes(e.minutes) + "</span>" +
            '<button class="wl-del" title="Delete">🗑</button>' +
          "</div>"
        );
        row.querySelector(".wl-del").onclick = function () { deleteTimeEntry(e.id); };
        group.appendChild(row);
      });
      left.appendChild(group);
    });
  }

  /* =====================================================================
     PAYMENTS (admin tally for paying workers)
     ===================================================================== */
  function renderPayments() {
    $("#view-title").textContent = "🕒 $ubmit Time · Payments";
    const c = $("#view-container");
    c.innerHTML = "";

    // order: 1) Team availability  2) Time on the app  3) the payout table (so payouts are easy to track)
    c.appendChild(buildAvailabilityCard());
    c.appendChild(buildAppUsageCard());

    const weekStart = startOfWeek(new Date());
    const hasCustom = !!(ui.payFrom || ui.payTo);
    const inRange = function (e) {
      if (hasCustom) {
        if (ui.payFrom && e.date < ui.payFrom) return false;   // "YYYY-MM-DD" strings compare correctly
        if (ui.payTo && e.date > ui.payTo) return false;
        return true;
      }
      return ui.payRange === "all" ? true : inCurrentWeek(e.date);
    };
    const rangeText = hasCustom
      ? ((ui.payFrom ? dateLabel(ui.payFrom) : "start") + " → " + (ui.payTo ? dateLabel(ui.payTo) : "now"))
      : (ui.payRange === "all" ? "All time" : ("Week of " + weekStart.toLocaleDateString([], { month: "numeric", day: "numeric" })));

    // range: quick presets OR a custom day-to-day range
    const filters = el('<div class="dash-filters"></div>');
    filters.appendChild(el('<span class="pay-flabel">Range:</span>'));
    const sel = el('<select><option value="week">This week</option><option value="all">All time</option></select>');
    sel.value = ui.payRange;
    sel.onchange = function () { ui.payRange = sel.value; ui.payFrom = ""; ui.payTo = ""; render(); };
    filters.appendChild(sel);
    filters.appendChild(el('<span class="pay-flabel">From</span>'));
    const fromI = el('<input type="date" class="pay-date" />'); fromI.value = ui.payFrom || "";
    fromI.onchange = function () { ui.payFrom = fromI.value; render(); };
    filters.appendChild(fromI);
    filters.appendChild(el('<span class="pay-flabel">to</span>'));
    const toI = el('<input type="date" class="pay-date" />'); toI.value = ui.payTo || "";
    toI.onchange = function () { ui.payTo = toI.value; render(); };
    filters.appendChild(toI);
    if (hasCustom) { const clr = el('<button class="ghost-btn pay-clear" type="button">Clear</button>'); clr.onclick = function () { ui.payFrom = ""; ui.payTo = ""; render(); }; filters.appendChild(clr); }
    filters.appendChild(el('<span class="pay-rangetext">' + esc(rangeText) + "</span>"));
    c.appendChild(filters);

    // aggregate per worker (+ time-by-activity)
    const entries = DB.timeEntries.filter(inRange);
    const map = {};
    entries.forEach(function (e) {
      const u = map[e.userName] || (map[e.userName] = { user: e.userName, color: e.userColor, minutes: 0, count: 0, acts: {} });
      u.minutes += e.minutes; u.count++;
      u.acts[e.activity] = (u.acts[e.activity] || 0) + e.minutes;
    });
    const rows = Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.minutes - a.minutes; });

    let grand = 0;
    const table = el(
      '<table class="dash-table"><thead><tr>' +
        "<th>Worker</th><th>Entries</th><th>Total time</th><th>Rate ($/hr)</th><th>Pay</th>" +
      "</tr></thead><tbody></tbody></table>"
    );
    const tbody = table.querySelector("tbody");
    if (!rows.length) tbody.appendChild(el('<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:30px">No time logged in this range.</td></tr>'));
    rows.forEach(function (r) {
      const rate = Number(DB.settings.rates[r.user] || 0);
      const pay = (r.minutes / 60) * rate;
      grand += pay;
      const open = !!ui.payOpen[r.user];
      const tr = el(
        "<tr>" +
          '<td><button class="link-cell" type="button"><span class="user-dot" style="background:' + (r.color || "#5b8cff") + '"></span>' + (open ? "▾ " : "▸ ") + esc(r.user) + "</button></td>" +
          '<td><span class="num-pill">' + r.count + "</span></td>" +
          "<td>" + fmtMinutes(r.minutes) + "</td>" +
          '<td><input class="rate-input" type="number" min="0" step="0.5" value="' + rate + '" /></td>' +
          '<td class="pay-cell">' + money(pay) + "</td>" +
        "</tr>"
      );
      const input = tr.querySelector(".rate-input");
      input.onclick = function (e) { e.stopPropagation(); };
      input.onchange = function () { DB.settings.rates[r.user] = Number(input.value) || 0; Store.save(DB); render(); };
      tr.querySelector(".link-cell").onclick = function () { ui.payOpen[r.user] = !open; render(); };
      tbody.appendChild(tr);
      if (open) {
        const dtr = el('<tr class="breakdown-row"><td colspan="5"></td></tr>');
        dtr.querySelector("td").appendChild(buildActivityBreakdown(r));
        tbody.appendChild(dtr);
      }
    });
    c.appendChild(table);

    c.appendChild(el(
      '<div style="max-width:100%;margin-top:14px;text-align:right" class="grand-total">' +
        'Total to pay (' + esc(rangeText) + '): <span class="pay-cell">' + money(grand) + "</span></div>"
    ));
    c.appendChild(el('<p class="hint" style="margin-top:8px">Click a worker to see their time breakdown. Set hourly rate in the table (saves automatically). Pay = logged hours × rate.</p>'));

    // your own availability questionnaire lives at the very bottom (so you can add yourself to coverage)
    const myAvail = el('<div class="settings-card" style="margin-top:18px"></div>');
    buildAvailabilityPanel(myAvail);
    c.appendChild(myAvail);
  }

  function buildActivityBreakdown(r) {
    const container = el('<div class="pay-detail"></div>');
    const wrap = el('<div class="pie-wrap"></div>');
    const acts = Object.keys(r.acts).map(function (k) { return { label: k, minutes: r.acts[k] }; }).sort(function (a, b) { return b.minutes - a.minutes; });
    const total = acts.reduce(function (s, a) { return s + a.minutes; }, 0) || 1;

    // SVG pie with each slice's minutes labeled inside it
    function pt(deg) { const a = (deg - 90) * Math.PI / 180; return [50 + 50 * Math.cos(a), 50 + 50 * Math.sin(a)]; }
    let svg = '<svg class="pie-svg" viewBox="0 0 100 100">';
    if (acts.length === 1) {
      svg += '<circle cx="50" cy="50" r="50" fill="' + ACTIVITY_COLORS[0] + '"/>';
      svg += '<text x="50" y="50" class="pie-slice-label">' + acts[0].minutes + "m</text>";
    } else {
      let ang = 0;
      acts.forEach(function (act, i) {
        const color = ACTIVITY_COLORS[i % ACTIVITY_COLORS.length];
        const frac = act.minutes / total;
        const start = ang, end = ang + frac * 360; ang = end;
        const p0 = pt(start), p1 = pt(end);
        const large = (end - start) > 180 ? 1 : 0;
        svg += '<path d="M50,50 L' + p0[0].toFixed(2) + "," + p0[1].toFixed(2) + " A50,50 0 " + large + ",1 " + p1[0].toFixed(2) + "," + p1[1].toFixed(2) + ' Z" fill="' + color + '"/>';
        if (frac >= 0.06) {
          const mid = (start + end) / 2, rad = (mid - 90) * Math.PI / 180;
          const lx = 50 + 30 * Math.cos(rad), ly = 50 + 30 * Math.sin(rad);
          svg += '<text x="' + lx.toFixed(2) + '" y="' + ly.toFixed(2) + '" class="pie-slice-label">' + act.minutes + "m</text>";
        }
      });
    }
    svg += "</svg>";
    wrap.appendChild(el(svg));

    const right = el('<div class="pie-side"></div>');
    const legend = el('<div class="pie-legend"></div>');
    acts.forEach(function (a, i) {
      const color = ACTIVITY_COLORS[i % ACTIVITY_COLORS.length];
      const pct = Math.round((a.minutes / total) * 100);
      legend.appendChild(el('<div class="legend-row"><span class="legend-dot" style="background:' + color + '"></span><span class="legend-label">' + esc(a.label) + '</span><span class="legend-val"><b>' + pct + "%</b> · " + fmtMinutes(a.minutes) + "</span></div>"));
    });
    right.appendChild(legend);
    const top = acts[0];
    if (top && /watch/i.test(top.label) && (top.minutes / total) > 0.5) {
      right.appendChild(el('<div class="pie-warn">⚠ Over half their logged time is “' + esc(top.label) + '” — lots of watching, low output.</div>'));
    }
    wrap.appendChild(right);
    container.appendChild(wrap);

    // what they actually produced (so you can judge the time vs. the output)
    const myNotes = DB.notes.filter(function (n) { return n.authorName === r.user; }).sort(function (a, b) { return b.createdAt - a.createdAt; });
    const imgCount = myNotes.reduce(function (s, n) { return s + ((n.images || []).length); }, 0);
    const out = el('<div class="pay-output"></div>');
    out.appendChild(el('<div class="pay-stats">📝 Notes: <b>' + myNotes.length + "</b> &nbsp;·&nbsp; 🖼 Images generated: <b>" + imgCount + "</b></div>"));
    // which note tabs they actually contributed to — click a chip to open that tab
    const byTab = {};
    myNotes.forEach(function (n) { const g = byTab[n.tabId] || (byTab[n.tabId] = { count: 0, last: 0 }); g.count++; if ((n.createdAt || 0) > g.last) g.last = n.createdAt || 0; });
    const tabIds = Object.keys(byTab).sort(function (a, b) { return byTab[b].last - byTab[a].last; });
    if (tabIds.length) {
      const tabsRow = el('<div class="pay-tabs"><span class="pay-tabs-lbl">📂 Tabs they wrote in:</span></div>');
      tabIds.forEach(function (id) {
        const chip = el('<button type="button" class="pay-tab-chip" title="Open this tab">' + esc(tabName(id)) + " <b>" + byTab[id].count + "</b></button>");
        chip.onclick = function () { ui.view = "notes"; ui.tabId = id; render(); };
        tabsRow.appendChild(chip);
      });
      out.appendChild(tabsRow);
    }
    if (!myNotes.length) out.appendChild(el('<p class="hint">No notes from this person yet.</p>'));
    const notesBox = el('<div class="bd-notes" style="margin-left:0"></div>');
    myNotes.forEach(function (n) { notesBox.appendChild(buildNotePreview(n)); });
    out.appendChild(notesBox);
    container.appendChild(out);
    return container;
  }

  /* =====================================================================
     SETTINGS (admin only) — Team + Games + Data, all in one tab
     ===================================================================== */
  const ALL_ROLES = [["note_taker", "Game Producer"], ["developer", "Developer"], ["asset_manager", "Asset Manager"], ["admin", "Admin"]];

  function buildTeamCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"></div>');
    card.appendChild(el("<h3>Team &amp; Roles</h3>"));
    card.appendChild(el('<p class="hint" style="margin-top:0">People are grouped by their role. <b>Right-click</b> anyone (or tap <b>⋯</b>) to add/remove roles, view their account, reset their password, or remove them.</p>'));
    if (!DB.profiles.length) { card.appendChild(el('<p class="hint">No accounts yet.</p>')); return card; }
    ui.teamGamesOpen = ui.teamGamesOpen || {};
    const byName = function (a, b) { return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1; };
    function primaryRole(p) {
      const r = p.roles || [];
      if (r.indexOf("admin") >= 0) return "admin";
      if (r.indexOf("note_taker") >= 0) return "note_taker";
      if (r.indexOf("developer") >= 0) return "developer";
      if (r.indexOf("asset_manager") >= 0) return "asset_manager";
      return r[0] || "note_taker";
    }
    // right-click / ⋯ menu: roles + actions
    function personMenu(p, x, y) {
      const items = [];
      if (p.id !== (me && me.id) && isProfileApproved(p)) items.push({ label: "👁 View account (read-only)", onClick: function () { enterViewAs(p); } });
      ALL_ROLES.forEach(function (rr) {
        const on = (p.roles || []).indexOf(rr[0]) >= 0;
        items.push({ label: (on ? "✓ " : "＋ ") + rr[1] + (on ? "  — remove" : "  — add"), onClick: function () { toggleUserRole(p, rr[0]); } });
      });
      items.push({ label: (p.favorite ? "❤️ Remove favorite" : "🤍 Mark favorite"), onClick: function () { setUserFavorite(p.id, !p.favorite); } });
      items.push({ label: "🔑 Reset password", onClick: function () { adminResetPassword(p.id, p.name); } });
      if (p.id !== (me && me.id)) {
        if (isBanned(p)) items.push({ label: "♻️ Unban — let them back in", onClick: function () { unbanUser(p); } });
        else items.push({ label: "🚫 Ban & erase their content", danger: true, onClick: function () { confirmBanAndWipe(p); } });
        items.push({ label: "✕ Remove from team", danger: true, onClick: function () { removeUser(p); } });
      }
      showContextMenu(x, y, items);
    }
    // small tags for the person's OTHER roles (their group already shows the main one)
    function secondaryTags(p) {
      const prim = primaryRole(p);
      return (p.roles || []).filter(function (rk) { return rk !== prim; })
        .map(function (rk) { return '<span class="trole-tag">' + esc(roleLabel(rk)) + "</span>"; }).join("");
    }
    function devGamesPanel(p) {
      const games = el('<div class="dev-games"></div>');
      if (!DB.games.length) games.appendChild(el('<span class="hint">Add a game below first, then assign it.</span>'));
      DB.games.forEach(function (g) {
        const assigned = (p.gameIds || []).indexOf(g.id) >= 0;
        const chip = el('<label class="game-check"><input type="checkbox"' + (assigned ? " checked" : "") + ' /> ' + esc(g.name) + "</label>");
        chip.querySelector("input").onchange = function (ev) {
          let ids = (p.gameIds || []).slice();
          if (ev.target.checked) { if (ids.indexOf(g.id) < 0) ids.push(g.id); }
          else { ids = ids.filter(function (x) { return x !== g.id; }); }
          setUserGames(p.id, ids);
        };
        games.appendChild(chip);
      });
      return games;
    }
    function personBlock(p, pending) {
      const block = el('<div class="tperson' + (pending ? " tperson-pending" : "") + '"></div>');
      const row = el('<div class="trow"></div>');
      const main = el('<div class="trow-main"></div>');
      main.appendChild(el('<span class="user-dot" style="background:' + (p.color || "#5b8cff") + '"></span>'));
      main.appendChild(el('<span class="trow-name">' + esc(p.name || "(no name)") + (p.id === (me && me.id) ? ' <span class="muted-small">(you)</span>' : "") + (p.favorite ? ' <span class="trow-fav">❤️</span>' : "") + (isBanned(p) ? ' <span class="trow-banned">🚫 Banned</span>' : "") + "</span>"));
      const tags = secondaryTags(p);
      if (tags) main.appendChild(el('<span class="trow-tags">' + tags + "</span>"));
      if (!pending) { const _tt = appTimeTotal(p.id); main.appendChild(el('<span class="trow-apptime" title="Total active time on the app — low numbers = hardly uses it">⏱ ' + esc(fmtAppTime(_tt)) + "</span>")); }
      row.appendChild(main);
      const ctrls = el('<div class="trow-ctrls"></div>');
      if (pending) {
        const ap = el('<button class="ghost-btn approve-btn" type="button" title="Let them into the app">✓ Let in</button>');
        ap.onclick = function () { approveUser(p); };
        const dn = el('<button class="ghost-btn btn-reject" type="button" title="Deny &amp; remove">✕ Deny</button>');
        dn.onclick = function () { denyUser(p); };
        ctrls.appendChild(ap); ctrls.appendChild(dn);
      } else if ((p.roles || []).indexOf("developer") >= 0) {
        const open = !!ui.teamGamesOpen[p.id];
        // count only games that still EXIST (ignore leftover IDs from deleted games, so it's not stuck at e.g. 2/3)
        const assignedCount = (p.gameIds || []).filter(function (id) { return DB.games.some(function (gg) { return gg.id === id; }); }).length;
        const toggle = el('<button class="dev-games-toggle" type="button">🎮 <span class="dev-games-n">' + assignedCount + "/" + DB.games.length + "</span> <span class=\"dev-games-caret\">" + (open ? "▾" : "▸") + "</span></button>");
        toggle.onclick = function (e) { e.stopPropagation(); ui.teamGamesOpen[p.id] = !open; renderSettings(); };
        ctrls.appendChild(toggle);
      }
      const menuBtn = el('<button class="trow-menu" type="button" title="Options — roles, view account, remove…">⋯</button>');
      menuBtn.onclick = function (e) { e.stopPropagation(); const r = menuBtn.getBoundingClientRect(); personMenu(p, r.left, r.bottom + 4); };
      ctrls.appendChild(menuBtn);
      row.appendChild(ctrls);
      row.oncontextmenu = function (e) { e.preventDefault(); personMenu(p, e.clientX, e.clientY); };
      block.appendChild(row);
      if (!pending && (p.roles || []).indexOf("developer") >= 0 && ui.teamGamesOpen[p.id]) block.appendChild(devGamesPanel(p));
      return block;
    }
    function group(label, ppl, extraClass) {
      if (!ppl.length) return;
      card.appendChild(el('<div class="tgroup-h ' + (extraClass || "") + '">' + esc(label) + ' <span class="tgroup-n">' + ppl.length + "</span></div>"));
      const wrap = el('<div class="tgroup-list"></div>');
      ppl.forEach(function (p) { wrap.appendChild(personBlock(p, extraClass === "tgroup-new")); });
      card.appendChild(wrap);
    }
    // ⏳ new people waiting to be let in (no role yet) at the top
    group("⏳ New — waiting to be let in", pendingProfiles().slice().sort(byName), "tgroup-new");
    // everyone approved, grouped by their main role
    const approved = DB.profiles.filter(isProfileApproved);
    [["admin", "Admins"], ["note_taker", "Game Producers"], ["developer", "Developers"], ["asset_manager", "Asset Managers"]].forEach(function (g) {
      group(g[1], approved.filter(function (p) { return primaryRole(p) === g[0]; }).sort(byName));
    });
    // 🚫 banned people last — right-click to unban
    group("🚫 Banned — can’t log in", bannedProfiles().slice().sort(byName));
    return card;
  }

  function buildGamesCard() {
    const card = el(
      '<div class="settings-card" style="margin-bottom:18px">' +
        "<h3>Games</h3>" +
        '<p class="hint" style="margin-top:0">Games organize the whole pipeline. Game producers pick a game when creating a tab; developers are assigned games above.</p>' +
        '<div class="games-list"></div>' +
        '<div class="save-row"><button class="add-game-btn primary-btn" type="button" style="margin-top:0">＋ Add game</button></div>' +
      "</div>"
    );
    const glist = card.querySelector(".games-list");
    if (!DB.games.length) glist.appendChild(el('<p class="hint">No games yet — add one.</p>'));
    DB.games.forEach(function (g) {
      const row = el(
        '<div class="game-row"><span class="game-row-name">🎮 ' + esc(g.name) + "</span>" +
        '<span class="game-row-actions"><button class="ghost-btn rn" type="button">Rename</button><button class="ghost-btn btn-reject del" type="button">Delete</button></span></div>'
      );
      row.querySelector(".rn").onclick = function () { renameGame(g); };
      row.querySelector(".del").onclick = function () { deleteGame(g); };
      glist.appendChild(row);
    });
    card.querySelector(".add-game-btn").onclick = addGame;
    return card;
  }

  function buildDataCard() {
    const card = el(
      '<div class="settings-card">' +
        "<h3>Data</h3>" +
        '<p class="hint" style="margin-top:0">Back up everything to a file you can keep.</p>' +
        '<div class="save-row"><button class="export-json ghost-btn" type="button">Export all data (JSON)</button></div>' +
      "</div>"
    );
    card.querySelector(".export-json").onclick = function () {
      const blob = new Blob([JSON.stringify(DB, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "team-notes-export.json"; a.click();
    };
    return card;
  }

  function renderSettings() {
    $("#view-title").textContent = "⚙️ Settings";
    const c = $("#view-container");
    c.innerHTML = "";
    c.appendChild(buildTeamCard());
    c.appendChild(buildAccessCard());
    c.appendChild(buildBadgeCard());
    // c.appendChild(buildInfoCard()); // Training videos (Info links) hidden for now — re-enable to bring it back
    c.appendChild(buildActivityCard());
    c.appendChild(buildApprovedListCard());
    c.appendChild(buildTestNotifCard());
    c.appendChild(buildGamesCard());
    c.appendChild(buildDataCard());
  }
  // fire a fake rejection at every teammate so they can see the 🔴 notification
  function buildTestNotifCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Test notifications</h3><p class="hint" style="margin-top:0">Send a fake rejection to every account so each person sees the 🔴 number light up on their <b>Rejected</b> tab. Clear them when you’re done.</p></div>');
    DB.settings.testNoteIds = DB.settings.testNoteIds || [];
    const send = el('<button class="primary-btn" type="button" style="margin-top:0">🔔 Send a test rejection to everyone</button>');
    send.onclick = function () {
      const tid = firstTabId(); const now = Date.now();
      DB.profiles.forEach(function (p) {
        const id = uid();
        DB.notes.push({ id: id, tabId: tid, authorId: p.id, authorName: p.name, authorColor: p.color || "#5b8cff", text: "🔔 Test notification — pretend this note was rejected. It’s just a test so you can see how notifications look. Delete anytime.", images: [], category: null, status: "rejected", devStatus: "pending", kind: "note", createdAt: now, updatedAt: now, approvedAt: null, comments: [], mentions: [], rejectReason: "Test rejection — admin sent this to show the notification.", everReturned: false });
        DB.settings.testNoteIds.push(id);
      });
      Store.save(DB); render(); toast("Sent a test rejection to " + DB.profiles.length + " account" + (DB.profiles.length === 1 ? "" : "s"));
    };
    const clear = el('<button class="ghost-btn btn-reject" type="button">Clear test notifications</button>');
    clear.onclick = function () {
      const ids = DB.settings.testNoteIds || [];
      DB.notes = DB.notes.filter(function (n) { return ids.indexOf(n.id) < 0; });
      DB.settings.testNoteIds = []; Store.save(DB); render(); toast("Cleared test notifications");
    };
    const rowEl = el('<div class="save-row"></div>'); rowEl.appendChild(send); rowEl.appendChild(clear); card.appendChild(rowEl);
    return card;
  }
  // admin marks a tab "New" or "Beta" so the team knows it's fresh / not perfect yet
  function buildBadgeCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Tab badges</h3><p class="hint" style="margin-top:0">Tag a tab as <b>🆕 New</b> or <b>🧪 Beta</b> so people know. (Urgent Task &amp; Team Testing also show a live count automatically.)</p></div>');
    DB.settings.tabBadges = DB.settings.tabBadges || {};
    const tabs = [
      ["nav-notes", "📝 Notes"], ["nav-urgent", "🚨 Urgent Task"], ["nav-devboard", "🗂 Developer Board"], ["nav-imagegen", "🎨 Image Generation"],
      ["nav-whiteboard", "🖼️ Whiteboard"], ["nav-promptfeed", "🧵 Prompt Feed"], ["nav-assets", "🗃️ Asset Manager"], ["nav-acquire", "🎯 Acquire Game"],
      ["nav-testing", "🎮 Team Testing"], ["nav-assetreq", "🧩 Asset Requests"], ["nav-rejections", "🔔 Notifications"], ["nav-leaderboard", "🏆 Leaderboard"]
    ];
    tabs.forEach(function (t) {
      const rowEl = el('<div class="info-row"></div>');
      rowEl.appendChild(el('<label class="info-row-label">' + esc(t[1]) + "</label>"));
      const sel = el('<select class="ui-select"></select>');
      [["", "No badge"], ["new", "🆕 New"], ["beta", "🧪 Beta"]].forEach(function (o) { const op = el("<option></option>"); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
      sel.value = DB.settings.tabBadges[t[0]] || "";
      sel.onchange = function () { if (sel.value) DB.settings.tabBadges[t[0]] = sel.value; else delete DB.settings.tabBadges[t[0]]; Store.save(DB); render(); };
      rowEl.appendChild(sel);
      card.appendChild(rowEl);
    });
    return card;
  }
  // choose which kinds of events show in the Command Center live feed
  function buildActivityCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Live Feed — what gets reported</h3><p class="hint" style="margin-top:0">Uncheck anything that shouldn’t show in the Command Center feed (e.g. small edits). Times are shown in PST.</p></div>');
    DB.settings.activityHide = DB.settings.activityHide || {};
    const grid = el('<div class="act-toggles"></div>');
    Object.keys(ACTIVITY_META).forEach(function (key) {
      const meta = ACTIVITY_META[key];
      const on = !DB.settings.activityHide[key];
      const row = el('<label class="act-toggle"><input type="checkbox"' + (on ? " checked" : "") + ' /> <span>' + meta.ic + " " + esc(meta.txt) + "</span></label>");
      row.querySelector("input").onchange = function (e) {
        if (e.target.checked) delete DB.settings.activityHide[key]; else DB.settings.activityHide[key] = true;
        Store.save(DB);
      };
      grid.appendChild(row);
    });
    card.appendChild(grid);
    return card;
  }
  // every approved note across all games — review the format, or copy for an AI
  function buildApprovedListCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Approved notes — master list</h3><p class="hint" style="margin-top:0">Every approved note across all games in one place. Open it to see exactly what you approve, or copy it to paste into an AI so it learns how you brief coders.</p></div>');
    const btn = el('<button class="primary-btn" type="button" style="margin-top:0">📋 Open approved list</button>');
    btn.onclick = openApprovedList;
    card.appendChild(btn);
    return card;
  }
  function approvedRows() { return DB.notes.filter(function (n) { return n.status === "approved"; }).sort(function (a, b) { return (a.approvedAt || 0) - (b.approvedAt || 0); }); }
  function approvedNotesText() {
    return approvedRows().map(function (n) {
      return "[" + gameName(tabGameId(n.tabId)) + " · " + tabName(n.tabId) + "] " + (n.bug ? "(bug) " : "") + (n.text || "(image only)");
    }).join("\n");
  }
  function openApprovedList() {
    const rows = approvedRows();
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>📋 Approved notes (' + rows.length + ')</strong></div>'));
    const box = el('<div class="approved-list"></div>');
    if (!rows.length) box.appendChild(el('<div class="cc-empty">No approved notes yet.</div>'));
    const byGame = {};
    rows.forEach(function (n) { const g = gameName(tabGameId(n.tabId)); (byGame[g] = byGame[g] || []).push(n); });
    Object.keys(byGame).forEach(function (g) {
      box.appendChild(el('<h4 class="approved-game">🎮 ' + esc(g) + " <span class=\"muted-small\">(" + byGame[g].length + ")</span></h4>"));
      byGame[g].forEach(function (n) {
        const row = el('<div class="approved-row"></div>');
        row.appendChild(el('<span class="approved-tab">' + esc(tabName(n.tabId)) + "</span>"));
        const t = el('<span class="approved-text"></span>'); t.textContent = (n.bug ? "🐛 " : "") + (n.text || "(image only)"); row.appendChild(t);
        box.appendChild(row);
      });
    });
    card.appendChild(box);
    const actions = el('<div class="modal-actions"></div>');
    const copy = el('<button class="ghost-btn" type="button">📋 Copy all (for AI)</button>');
    copy.onclick = function () { try { navigator.clipboard.writeText(approvedNotesText()); toast("Copied " + rows.length + " approved notes"); } catch (e) { toast("Copy failed"); } };
    const close = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
    actions.appendChild(copy); actions.appendChild(close); card.appendChild(actions);
    const c = openModal(card); close.onclick = c;
  }

  // who can see which tab — one role at a time (clearer than a grid)
  function buildAccessCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Tab access</h3><p class="hint" style="margin-top:0">Pick a role to see and edit exactly which tabs it shows. <b>Admin (you)</b> is in the list too — hide any tabs you don’t need from your own sidebar. (Command Center, Dashboard &amp; Settings always stay.)</p></div>');
    DB.settings.tabAccess = DB.settings.tabAccess || {};
    const rows = el('<div class="access-roles"></div>');
    ACCESS_ROLES.forEach(function (r) {
      const tabs = accessTabsFor(r[0]);
      const visible = tabs.filter(function (t) { return accessAllows(r[0], t[0]); }).length;
      const row = el('<div class="access-role-row"></div>');
      row.appendChild(el('<div><b>' + esc(r[1]) + '</b> <span class="muted-small">sees ' + visible + " of " + tabs.length + " tabs</span></div>"));
      const btn = el('<button class="ghost-btn" type="button">✎ Edit what they see</button>');
      btn.onclick = function () { openRoleAccessDialog(r[0], r[1]); };
      row.appendChild(btn);
      rows.appendChild(row);
    });
    card.appendChild(rows);
    return card;
  }
  function openRoleAccessDialog(roleKey, roleLabelTxt) {
    DB.settings.tabAccess = DB.settings.tabAccess || {};
    DB.settings.roleNavOrder = DB.settings.roleNavOrder || {};
    const card = el('<div class="modal-card prompt-card ra-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>What ' + esc(roleLabelTxt) + " sees</strong></div>"));
    card.appendChild(el('<p class="prompt-label">Drag the <b>shown</b> tabs to set their order on the sidebar. Move anything you don’t want into <b>Hidden</b>.</p>'));
    // scrollable middle so the Hidden list + Save button never run off the bottom of the screen
    const scroll = el('<div class="ra-scroll"></div>');
    const shownH = el('<div class="ra-h">Shown — drag to order</div>');
    const shownList = el('<div class="ra-list ra-shown"></div>');
    const hiddenH = el('<div class="ra-h" style="margin-top:14px">Hidden</div>');
    const hiddenList = el('<div class="ra-list ra-hidden"></div>');
    scroll.appendChild(shownH); scroll.appendChild(shownList); scroll.appendChild(hiddenH); scroll.appendChild(hiddenList);
    card.appendChild(scroll);

    function orderedVisible() {
      const order = DB.settings.roleNavOrder[roleKey] || [];
      const vis = accessTabsFor(roleKey).filter(function (t) { return accessAllows(roleKey, t[0]); });
      vis.sort(function (a, b) { const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); });
      return vis;
    }
    function setVisible(navId, vis) {
      DB.settings.tabAccess[roleKey] = DB.settings.tabAccess[roleKey] || {};
      DB.settings.tabAccess[roleKey][navId] = vis;
      const ord = DB.settings.roleNavOrder[roleKey] || [];
      if (vis && ord.indexOf(navId) < 0) ord.push(navId);
      DB.settings.roleNavOrder[roleKey] = ord;
      touchCfg("tabAccess"); touchCfg("roleNavOrder"); // mark this as the newest change so a stale tab can't revert it
      Store.save(DB); applyRoleUI(); applyNavOrder(); rebuild();
    }
    function reorderRole(dragId, targetId) {
      if (dragId === targetId) return;
      let ord = orderedVisible().map(function (t) { return t[0]; });
      const di = ord.indexOf(dragId); if (di >= 0) ord.splice(di, 1);
      const ti = ord.indexOf(targetId); ord.splice(ti < 0 ? ord.length : ti, 0, dragId);
      DB.settings.roleNavOrder[roleKey] = ord; touchCfg("roleNavOrder"); Store.save(DB); applyNavOrder(); rebuild();
    }
    const canDrag = true; // every role (admin included) can drag to reorder right here
    function row(t, vis) {
      const dr = vis && canDrag;
      const r = el('<div class="ra-row' + (vis ? "" : " off") + '"' + (dr ? ' draggable="true"' : "") + "></div>");
      if (dr) r.appendChild(el('<span class="ra-grip">⠿</span>'));
      r.appendChild(el('<span class="ra-name">' + esc(t[1]) + "</span>"));
      const btn = el('<button class="ghost-btn ra-toggle" type="button">' + (vis ? "✕ Hide" : "＋ Show") + "</button>");
      btn.onclick = function () { setVisible(t[0], !vis); };
      r.appendChild(btn);
      if (dr) {
        r.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", t[0]); r.classList.add("dragging"); });
        r.addEventListener("dragend", function () { r.classList.remove("dragging"); });
        r.addEventListener("dragover", function (e) { e.preventDefault(); r.classList.add("ra-drop"); });
        r.addEventListener("dragleave", function () { r.classList.remove("ra-drop"); });
        r.addEventListener("drop", function (e) { e.preventDefault(); r.classList.remove("ra-drop"); reorderRole(e.dataTransfer.getData("text/plain"), t[0]); });
      }
      return r;
    }
    function rebuild() {
      shownList.innerHTML = ""; hiddenList.innerHTML = "";
      const vis = orderedVisible();
      if (!vis.length) shownList.appendChild(el('<div class="ra-empty">Nothing shown yet — add tabs from Hidden below.</div>'));
      vis.forEach(function (t) { shownList.appendChild(row(t, true)); });
      const hid = accessTabsFor(roleKey).filter(function (t) { return !accessAllows(roleKey, t[0]); });
      if (!hid.length) hiddenList.appendChild(el('<div class="ra-empty">Nothing hidden.</div>'));
      hid.forEach(function (t) { hiddenList.appendChild(row(t, false)); });
    }
    rebuild();
    const actions = el('<div class="modal-actions ra-actions"></div>');
    actions.appendChild(el('<span class="ra-saved">✓ Changes save automatically</span>'));
    const done = el('<button class="primary-btn" type="button" style="margin-top:0">✓ Save &amp; close</button>');
    actions.appendChild(done); card.appendChild(actions);
    const close = openModal(card);
    done.onclick = function () { touchCfg("tabAccess"); touchCfg("roleNavOrder"); Store.save(DB); close(); renderSettings(); };
  }

  // a training-video (Google Drive) link per tab — shows as an "Info" button at the top of that tab
  function buildInfoCard() {
    const card = el('<div class="settings-card" style="margin-bottom:18px"><h3>Training videos (Info links)</h3><p class="hint" style="margin-top:0">Add one or more Google Drive links per tab. An <b>ℹ️ Info</b> button appears at the top of that tab — with multiple, people pick Part 1 / Part 2 / … (We link the video, not host it — saves data.)</p></div>');
    DB.settings.infoLinks = DB.settings.infoLinks || {};
    const map = { "nav-notes": "notes", "nav-devboard": "devboard", "nav-worklog": "worklog", "nav-imagegen": "imagegen", "nav-whiteboard": "whiteboard", "nav-promptfeed": "promptfeed", "nav-assets": "assets", "nav-acquire": "acquire", "nav-rejections": "rejections", "nav-leaderboard": "leaderboard" };
    // raw parts (keeps empty rows while editing — the menu/button use infoLinksFor, which hides empties)
    function rawParts(key) {
      const raw = DB.settings.infoLinks[key];
      if (!raw) return [];
      if (typeof raw === "string") return raw.trim() ? [{ label: "Part 1", url: raw.trim() }] : [];
      return Array.isArray(raw) ? raw.slice() : [];
    }
    ACCESS_TABS.forEach(function (t) {
      const key = map[t[0]]; if (!key) return;
      const block = el('<div class="info-block"></div>');
      block.appendChild(el('<label class="info-row-label">' + esc(t[1]) + "</label>"));
      const parts = rawParts(key);
      parts.forEach(function (p, idx) {
        const row = el('<div class="info-part"></div>');
        const lbl = el('<input class="text-input info-part-lbl" type="text" placeholder="Part ' + (idx + 1) + '" />'); lbl.value = p.label || "";
        const url = el('<input class="text-input info-part-url" type="text" placeholder="https://drive.google.com/..." />'); url.value = p.url || "";
        function save() { const arr = rawParts(key); arr[idx] = { label: lbl.value.trim() || ("Part " + (idx + 1)), url: url.value.trim() }; DB.settings.infoLinks[key] = arr; Store.save(DB); }
        lbl.onchange = save; url.onchange = save;
        const rm = el('<button class="icon-btn" type="button" title="Remove">✕</button>');
        rm.onclick = function () { const arr = rawParts(key); arr.splice(idx, 1); setInfoLinks(key, arr); Store.save(DB); renderSettings(); };
        row.appendChild(lbl); row.appendChild(url); row.appendChild(rm);
        block.appendChild(row);
      });
      const add = el('<button class="ghost-btn" type="button" style="margin-top:6px">➕ Add part</button>');
      add.onclick = function () { const arr = rawParts(key); arr.push({ label: "Part " + (arr.length + 1), url: "" }); DB.settings.infoLinks[key] = arr; Store.save(DB); renderSettings(); };
      block.appendChild(add);
      card.appendChild(block);
    });
    return card;
  }

  /* =====================================================================
     ASSET MANAGER (admin) — portfolio linking + recruitment ads
     ===================================================================== */
  // tombstones: ids of ads/talent that were deleted. They survive forever and are UNION-merged on every
  // cloud load, so a stale tab/device can NEVER resurrect a deleted item (the old bug where deletes came back).
  function amDeleted() { DB.settings.amDeleted = DB.settings.amDeleted || { ads: [], talent: [] }; const d = DB.settings.amDeleted; d.ads = d.ads || []; d.talent = d.talent || []; return d; }
  function amTombstone(kind, id) { const d = amDeleted(); if (d[kind].indexOf(id) < 0) d[kind].push(id); }
  // admin-global config keys (who-sees-what, sidebar order, custom tab names). Each is protected by a
  // timestamp in DB.settings._cfgT so the NEWEST change wins and a stale tab can't revert it.
  const CFG_KEYS = ["tabAccess", "roleNavOrder", "navOrder", "navLabels", "navFx"];
  function touchCfg(key) { DB.settings._cfgT = DB.settings._cfgT || {}; DB.settings._cfgT[key] = Date.now(); }
  // Merge the parts of the LIVE cloud settings that must never be lost/resurrected into our in-memory
  // copy, right before we overwrite the shared row. Makes saving safe against a stale tab:
  //  • tombstones — union (append-only, can never shrink → a delete can never be forgotten)
  //  • ads + talent — union by id (a concurrent add on another device isn't wiped; our edits win)
  //  • availability — keep whoever's copy is newest (by _t), so saved hours survive
  //  • admin config — newest change wins (so hidden tabs stay hidden)
  function mergeSharedSettings(cloud) {
    if (!cloud) return;
    const s = DB.settings;
    // NEVER wipe a section this device doesn't know or hasn't loaded. If the live cloud has a top-level
    // key we don't have in memory (a NEW feature's data, or something added while our memory was stale),
    // carry it through instead of erasing it. Without this, a device on older code would silently delete
    // any newer feature's data every time it saved (that's how the Personal tab kept vanishing).
    Object.keys(cloud).forEach(function (k) { if (s[k] === undefined) s[k] = cloud[k]; });
    s.amDeleted = s.amDeleted || { ads: [], talent: [] };
    const cd = cloud.amDeleted || { ads: [], talent: [] };
    ["ads", "talent"].forEach(function (k) {
      s.amDeleted[k] = s.amDeleted[k] || [];
      (cd[k] || []).forEach(function (id) { if (s.amDeleted[k].indexOf(id) < 0) s.amDeleted[k].push(id); });
    });
    if (cloud.assetManager) {
      s.assetManager = s.assetManager || {};
      ["ads", "talent"].forEach(function (k) {
        const local = s.assetManager[k] || [], remote = cloud.assetManager[k] || [];
        // pick the NEWEST copy of each item by its _t stamp, so a stale tab can't revert a rating/status
        const best = {};
        local.forEach(function (x) { if (x && x.id) best[x.id] = x; });
        remote.forEach(function (x) { if (x && x.id) { const cur = best[x.id]; if (!cur || (x._t || 0) > (cur._t || 0)) best[x.id] = x; } });
        // keep local order first, then any cloud-only items appended
        const seen = {}, out = [];
        local.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        remote.forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; out.push(best[x.id]); } });
        s.assetManager[k] = out;
      });
    }
    if (cloud.availability) {
      s.availability = s.availability || {};
      Object.keys(cloud.availability).forEach(function (pid) {
        const remote = cloud.availability[pid], localR = s.availability[pid];
        const rt = (remote && remote._t) || 0, lt = (localR && localR._t) || 0;
        if (!localR || rt > lt) s.availability[pid] = remote;
      });
    }
    if (cloud.appTime) { // total time only grows — keep the MAX per person so no one's time is lost
      s.appTime = s.appTime || {};
      Object.keys(cloud.appTime).forEach(function (id) {
        const c = cloud.appTime[id] || {}, l = s.appTime[id] || {};
        s.appTime[id] = { name: l.name || c.name || "", total: Math.max(l.total || 0, c.total || 0) };
      });
    }
    // admin config (who-sees-what tab access, sidebar order, tab names): NEWEST change wins, so a stale
    // tab can never revert what the admin just set. Each key carries a timestamp in _cfgT.
    s._cfgT = s._cfgT || {}; const cct = cloud._cfgT || {};
    CFG_KEYS.forEach(function (key) {
      const lt = s._cfgT[key] || 0, ct = cct[key] || 0;
      if (ct > lt) { if (cloud[key] !== undefined) s[key] = cloud[key]; s._cfgT[key] = ct; } // cloud's is newer → take it
    });
    // NOTE COMMENTS/REPLIES: union per note by reply id, so one device's save can never erase a comment
    // another device just added (this was the "my comment vanishes on refresh" bug — noteReplies had no
    // merge rule, so whole-section last-write-wins wiped fresh comments whenever a teammate's device saved).
    // Deleted replies are tombstoned in noteRepliesDel so a merge can't resurrect them.
    const _rdel = {};
    (s.noteRepliesDel || []).concat(cloud.noteRepliesDel || []).forEach(function (id) { _rdel[id] = 1; });
    s.noteRepliesDel = Object.keys(_rdel).slice(-800); // keep the union, capped so it can't grow forever
    if (cloud.noteReplies) {
      s.noteReplies = s.noteReplies || {};
      Object.keys(cloud.noteReplies).forEach(function (nid) {
        const local = s.noteReplies[nid] || [], remote = cloud.noteReplies[nid] || [];
        const seen = {}, out = [];
        local.concat(remote).forEach(function (r) {
          if (r && r.id && !seen[r.id] && !_rdel[r.id]) { seen[r.id] = 1; out.push(r); }
        });
        out.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
        s.noteReplies[nid] = out;
      });
    }
    if (s.noteReplies && s.noteRepliesDel.length) { // also prune tombstoned replies from local-only threads
      Object.keys(s.noteReplies).forEach(function (nid) {
        s.noteReplies[nid] = (s.noteReplies[nid] || []).filter(function (r) { return r && !_rdel[r.id]; });
      });
    }
    // ── APP-WIDE two-people-at-once protection ──────────────────────────────────────────────────────────
    // Every remaining shared section gets a real merge so one person's save can never wipe what another
    // person just added (whiteboard pictures, urgent tasks, prompt chains, etc.). Two shapes:
    //  • unionList — arrays of items with ids: keep BOTH sides' items; same id → local wins unless the
    //    cloud copy has a newer _t. Deleted ids live in the shared _del tombstones so they stay dead.
    //  • unionMap — key→value maps: keep both sides' keys; same key → whichever has the newer stamp.
    s._del = s._del || {};
    const _cdel = cloud._del || {};
    Object.keys(_cdel).forEach(function (sec) {
      const cur = s._del[sec] = s._del[sec] || [];
      (_cdel[sec] || []).forEach(function (id) { if (cur.indexOf(id) < 0) cur.push(id); });
      if (cur.length > 500) s._del[sec] = cur.slice(-500);
    });
    function deadSet(sec) { const m = {}; ((s._del || {})[sec] || []).forEach(function (id) { m[id] = 1; }); return m; }
    function unionList(localArr, remoteArr, dead) {
      const best = {}, order = [];
      (localArr || []).forEach(function (x) { if (x && x.id && !dead[x.id] && !best[x.id]) { best[x.id] = x; order.push(x.id); } });
      (remoteArr || []).forEach(function (x) {
        if (!x || !x.id || dead[x.id]) return;
        const cur = best[x.id];
        if (!cur) { best[x.id] = x; order.push(x.id); }
        else if ((x._t || 0) > (cur._t || 0)) best[x.id] = x; // cloud copy is strictly newer → take it
      });
      return order.map(function (id) { return best[id]; });
    }
    function unionMap(localMap, remoteMap, dead) {
      const out = {};
      Object.keys(remoteMap || {}).forEach(function (k) { if (!dead[k]) out[k] = remoteMap[k]; });
      Object.keys(localMap || {}).forEach(function (k) {
        if (dead[k]) return;
        const lv = localMap[k], rv = out[k];
        if (rv == null) { out[k] = lv; return; }
        const lt = (lv && (lv._t || lv.at)) || 0, rt = (rv && (rv._t || rv.at)) || 0;
        if (lt >= rt) out[k] = lv; // ties → the saver's copy
      });
      return out;
    }
    // plain item lists
    ["urgentTasks", "acquire", "assetReqs", "devMessages"].forEach(function (key) {
      if (!cloud[key] && !s[key]) return;
      s[key] = unionList(s[key], cloud[key], deadSet(key));
    });
    // 📊 spreadsheet project tabs (asset manager): union by id so two people adding tabs at once both
    // keep theirs; renames win by newest _t; deleted tabs stay dead via the "amSheet" tombstones.
    if ((cloud.assetManager && cloud.assetManager.sheets) || (s.assetManager && s.assetManager.sheets)) {
      s.assetManager = s.assetManager || {};
      s.assetManager.sheets = unionList((s.assetManager || {}).sheets, (cloud.assetManager || {}).sheets, deadSet("amSheet"));
    }
    // prompt feed: union chains by id, and union the STEPS inside a chain that lives on both sides
    if (cloud.promptFeed || s.promptFeed) {
      const stepDead = deadSet("pfStep"), chainDead = deadSet("promptFeed");
      const remoteById = {};
      (cloud.promptFeed || []).forEach(function (ch) { if (ch && ch.id) remoteById[ch.id] = ch; });
      s.promptFeed = unionList(s.promptFeed, cloud.promptFeed, chainDead);
      s.promptFeed.forEach(function (ch) {
        const rc = remoteById[ch.id];
        ch.steps = unionList(ch.steps, rc && rc.steps, stepDead);
      });
    }
    // whiteboards: per board, union the pictures/labels by id so two people drawing at once both keep theirs
    if (cloud.whiteboards || s.whiteboards) {
      const wbDead = deadSet("wb");
      s.whiteboards = s.whiteboards || {};
      const rwb = cloud.whiteboards || {};
      const boardKeys = {};
      Object.keys(s.whiteboards).forEach(function (k) { boardKeys[k] = 1; });
      Object.keys(rwb).forEach(function (k) { boardKeys[k] = 1; });
      Object.keys(boardKeys).forEach(function (k) {
        const lb = s.whiteboards[k], rb = rwb[k];
        if (!lb) { s.whiteboards[k] = rb; }
        const b = s.whiteboards[k];
        if (b) b.items = unionList((lb || {}).items, (rb || {}).items, wbDead);
      });
    }
    // personal reminders: per-person records; union each person's items by id (deletes tombstoned)
    if (cloud.personal || s.personal) {
      s.personal = s.personal || {};
      const rpers = cloud.personal || {}, deadP = deadSet("personal");
      const pids = {};
      Object.keys(s.personal).forEach(function (k) { pids[k] = 1; });
      Object.keys(rpers).forEach(function (k) { pids[k] = 1; });
      Object.keys(pids).forEach(function (uid2) {
        const lp = s.personal[uid2], cp = rpers[uid2];
        if (!lp) s.personal[uid2] = cp;
        const rec = s.personal[uid2];
        if (rec) rec.items = unionList((lp || {}).items, (cp || {}).items, deadP);
      });
    }
    // testing posts (a { posts: [...], roblox: {...} } wrapper)
    if (cloud.testing || s.testing) {
      const rt = cloud.testing || {};
      if (!s.testing) s.testing = rt;
      s.testing.posts = unionList(s.testing.posts, rt.posts, deadSet("testing"));
      if (!s.testing.roblox && rt.roblox) s.testing.roblox = rt.roblox;
    }
    // key→value maps (dev-board side records, attached videos, recaps, etc.)
    ["noteVideos", "videoFills", "noteResubmits", "devActivity", "tabRecaps", "tabCreators", "liveOk", "noteUnsure"].forEach(function (key) {
      if (!cloud[key] && !s[key]) return;
      s[key] = unionMap(s[key], cloud[key], deadSet(key));
    });
    // live feed: union by entry id, newest-last order, then re-apply the TTL + cap
    if (cloud.activity || s.activity) {
      const cut = Date.now() - ACTIVITY_TTL;
      let acts = unionList(s.activity, cloud.activity, deadSet("activity"));
      acts = acts.filter(function (e) { return (e.at || 0) >= cut; }).sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
      if (acts.length > 800) acts = acts.slice(-800);
      s.activity = acts;
    }
    // dismissed notifications are per-person and only ever ADDED (never un-dismissed), so UNION the keys.
    // This keeps a dismissal from bouncing back after a refresh — including when an admin clears a teammate's.
    if (cloud.notifDismiss) {
      s.notifDismiss = s.notifDismiss || {};
      Object.keys(cloud.notifDismiss).forEach(function (uid) {
        s.notifDismiss[uid] = s.notifDismiss[uid] || {};
        const cm = cloud.notifDismiss[uid] || {};
        Object.keys(cm).forEach(function (k) { if (cm[k]) s.notifDismiss[uid][k] = true; });
      });
    }
  }
  // Persist ONLY the settings blob right now (read-merge-write) — allowed even in read-only view-as mode.
  // Used when an admin dismisses notifications on a teammate's behalf so it actually sticks after a refresh.
  async function flushSettings() {
    if (!me) return;
    if (_saving || _loading) { _savePending = true; return; }
    _saving = true;
    try {
      const live = await sb.from("app_settings").select("data").eq("id", 1).maybeSingle();
      if (live && live.data && live.data.data) mergeSharedSettings(live.data.data);
      pruneAM();
      const r = await sb.from("app_settings").upsert({ id: 1, data: DB.settings });
      if (!r.error) _settingsSnap = JSON.stringify(DB.settings);
    } catch (e) { console.warn("flushSettings failed", e); }
    _saving = false;
    if (_savePending) { _savePending = false; if (_viewAs) flushSettings(); else cloudSave(); }
  }
  // remember a deletion in the shared tombstone list, so the app-wide merges can never resurrect it.
  // section = which feature ("wb", "urgentTasks", "promptFeed", "pfStep", "noteVideos", …), id = the dead thing.
  function delTomb(section, id) {
    if (!id) return;
    const d = DB.settings._del = DB.settings._del || {};
    const arr = d[section] = d[section] || [];
    if (arr.indexOf(id) < 0) arr.push(id);
    if (arr.length > 500) d[section] = arr.slice(-500);
  }
  function pruneAM() {
    const s = DB.settings; if (!s.assetManager) return;
    const d = amDeleted();
    if (s.assetManager.ads && d.ads.length) s.assetManager.ads = s.assetManager.ads.filter(function (a) { return d.ads.indexOf(a.id) < 0; });
    if (s.assetManager.talent && d.talent.length) s.assetManager.talent = s.assetManager.talent.filter(function (t) { return d.talent.indexOf(t.id) < 0; });
    // deleted spreadsheet tabs stay dead (their tombstones live in the shared _del list, section "amSheet")
    const shDead = ((s._del || {}).amSheet) || [];
    if (s.assetManager.sheets && shDead.length) s.assetManager.sheets = s.assetManager.sheets.filter(function (x) { return x && shDead.indexOf(x.id) < 0; });
  }
  function amData() {
    const s = DB.settings;
    s.assetManager = s.assetManager || {};
    if (!s.assetManager.ads) s.assetManager.ads = [];
    if (!s.assetManager.talent) s.assetManager.talent = [];
    if (!s.assetManager.sheets) s.assetManager.sheets = []; // 📊 spreadsheet project tabs
    pruneAM(); // drop anything that's been deleted, even if a stale sync brought it back
    return s.assetManager;
  }
  // delete = remove it AND remember it's dead, so it can't come back.
  // We write the deletion into its OWN table (am_deletions) — outside the shared settings blob — so no
  // stale/old device can ever erase it. Plus we keep the in-blob tombstone as a fast local cache.
  function recordDeletion(kind, id) {
    if (_amDeletionRows) { if (!_amDeletionRows.some(function (r) { return r.id === id; })) _amDeletionRows.push({ id: id, kind: kind }); }
    else _amDeletionRows = [{ id: id, kind: kind }];
    try {
      const p = sb.from("am_deletions").upsert({ id: id, kind: kind, deleted_by: (me && me.name) || null });
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("am_deletions write failed (run supabase-schema-am-deletions.sql):", r.error.message); });
    } catch (e) { console.warn("am_deletions write threw", e); }
  }
  // (both re-resolve the LIVE asset manager — the `am` a card captured at render time may be an orphan)
  function deleteAd(am, id) { am = amData(); am.ads = am.ads.filter(function (x) { return x.id !== id; }); amTombstone("ads", id); recordDeletion("ads", id); amDeleteRow(id); persistAM(am); }
  function deleteTalentItem(am, id) { am = amData(); am.talent = am.talent.filter(function (x) { return x.id !== id; }); amTombstone("talent", id); recordDeletion("talent", id); amDeleteRow(id); persistAM(am); }
  // delete a 📊 spreadsheet tab: the tab dies forever (tombstoned), but the PEOPLE on it are untouched —
  // they stay in Talent/⭐ Saved, just no longer assigned to any tab.
  function deleteSheet(am, id) {
    am = amData(); // live object — never trust a render-time capture
    am.sheets = (am.sheets || []).filter(function (x) { return x.id !== id; });
    delTomb("amSheet", id); amDeleteRow(id);
    (am.talent || []).forEach(function (t) { if (t && t.sheet === id) { t.sheet = null; t._t = Date.now(); } });
    if (ui.amSheetId === id) ui.amSheetId = null;
    persistAM(am);
  }
  // Mirror every ad/talent into its OWN durable table (am_items) as well as the shared blob. Because old/stale
  // code doesn't know this table exists, it can never wipe it — so adds and ratings survive a bad device. No-ops
  // (with a console note) until the one-time SQL is run, so nothing breaks before then.
  function mirrorAMItems(am) {
    try {
      const rows = [];
      (am.ads || []).forEach(function (a) { if (a && a.id) rows.push({ id: a.id, kind: "ads", data: a }); });
      (am.talent || []).forEach(function (t) { if (t && t.id) rows.push({ id: t.id, kind: "talent", data: t }); });
      (am.sheets || []).forEach(function (sh) { if (sh && sh.id) rows.push({ id: sh.id, kind: "sheet", data: sh }); });
      if (!rows.length) return;
      const p = sb.from("am_items").upsert(rows);
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("am_items mirror failed (run supabase-schema-am-items.sql):", r.error.message); });
    } catch (e) { console.warn("am_items mirror threw", e); }
  }
  function amDeleteRow(id) {
    try {
      const p = sb.from("am_items").delete().eq("id", id);
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("am_items delete failed:", r.error.message); });
    } catch (e) { console.warn("am_items delete threw", e); }
  }
  function persistAM(am) { DB.settings.assetManager = am; mirrorAMItems(am); Store.save(DB); } // optimistic: caller already rendered
  // a colorful-but-light pastel of the poster's chosen color (always light enough for dark ink)
  function amTint(hex) {
    hex = String(hex || "#e8b04b").replace("#", "");
    if (hex.length === 3) hex = hex.split("").map(function (ch) { return ch + ch; }).join("");
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return "#ffe7a0";
    function L(x) { return Math.round(x + (255 - x) * 0.60); } // lighten toward white ~60%
    return "rgb(" + L(r) + "," + L(g) + "," + L(b) + ")";
  }
  function discordSvg() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.25.5a14 14 0 0 1 4.1 2.1 13 13 0 0 0-10.5 0A14 14 0 0 1 12.85 3.5L12.6 3a19.8 19.8 0 0 0-4.9 1.4A20.6 20.6 0 0 0 4.2 18.2a19.9 19.9 0 0 0 6 3 14.5 14.5 0 0 0 1.3-2.1 13 13 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12 0l.5.4a13 13 0 0 1-2 1 14.5 14.5 0 0 0 1.3 2.1 19.9 19.9 0 0 0 6-3 20.6 20.6 0 0 0-3.3-13.8zM9.3 15.1c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm5.4 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z"/></svg>';
  }
  function pickImage(cb) {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*";
    inp.onchange = function () { const f = inp.files && inp.files[0]; if (f && f.type.indexOf("image") === 0) { const r = new FileReader(); r.onload = function (ev) { cb(ev.target.result); }; r.readAsDataURL(f); } };
    inp.click();
  }
  function imageFromDrop(e, cb) {
    const files = (e.dataTransfer || {}).files || [];
    for (let i = 0; i < files.length; i++) { if (files[i].type.indexOf("image") === 0) { const r = new FileReader(); r.onload = function (ev) { cb(ev.target.result); }; r.readAsDataURL(files[i]); return; } }
  }
  async function uploadAMImage(dataURL) {
    const blob = dataURLtoBlob(dataURL);
    const ext = blob.type.indexOf("png") >= 0 ? "png" : "jpg";
    const up = await sb.storage.from("note-images").upload("assets/" + uid() + "." + ext, blob, { contentType: blob.type || "image/png", upsert: true });
    if (up.error) throw up.error;
    return sb.storage.from("note-images").getPublicUrl(up.data.path).data.publicUrl;
  }
  // ── SETTINGS JANITOR — the "saves stopped working" fix ────────────────────────────────────────────────
  // Pasted screenshots (whiteboard, asset manager, ad approvals, asset requests…) go into the shared blob
  // as RAW BASE64 TEXT first, and are swapped for a small Storage URL only if the upload succeeds. Every
  // upload that ever failed left a 0.5–3 MB wall of text in the blob FOREVER. The blob eventually hit
  // ~10 MB — too big for the database to write ("statement timeout") — which broke EVERY save in the app.
  // This janitor runs once after login: finds every stuck base64 image anywhere in the blob, moves it to
  // Storage (or hard-shrinks it in place if Storage refuses again), then re-saves the now-small blob.
  let _janitorRan = false;
  async function settingsJanitor() {
    if (_janitorRan || !me || _viewAs) return;
    _janitorRan = true;
    try {
      const totalKb = Math.round(JSON.stringify(DB.settings).length / 1024);
      // per-section size report → console (F12), so we can always see what's heavy
      const sizes = [];
      Object.keys(DB.settings).forEach(function (k) {
        try { const kb = Math.round(JSON.stringify(DB.settings[k]).length / 1024); if (kb >= 1) sizes.push([k, kb]); } catch (e) {}
      });
      sizes.sort(function (a, b) { return b[1] - a[1]; });
      console.log("[Team Notes] settings blob " + totalKb + "kb — " + sizes.map(function (s) { return s[0] + ":" + s[1] + "kb"; }).join(" · "));
      // find every stuck base64 image, any key, any depth (arrays included)
      const refs = [];
      (function walk(o) {
        if (!o || typeof o !== "object") return;
        Object.keys(o).forEach(function (k) {
          const v = o[k];
          if (typeof v === "string" && v.indexOf("data:image") === 0 && v.length > 4000) refs.push({ o: o, k: k });
          else if (v && typeof v === "object") walk(v);
        });
      })(DB.settings);
      if (!refs.length) return;
      console.warn("[Team Notes] Janitor: " + refs.length + " pasted image(s) stuck as raw text in the shared data — moving to Storage…");
      let fixed = 0, shrunk = 0;
      for (const r of refs) {
        const src = r.o[r.k];
        try { r.o[r.k] = await uploadAMImage(src); fixed++; }
        catch (e1) {
          // Storage said no (that's how these got stuck in the first place) — at least shrink it hard
          try {
            const small = await new Promise(function (res) { downscaleImage(src, 900, res); });
            if (small && typeof small === "string" && small.length < src.length) { r.o[r.k] = small; shrunk++; }
          } catch (e2) {}
        }
      }
      if (fixed || shrunk) {
        try { if (DB.settings.assetManager) mirrorAMItems(DB.settings.assetManager); } catch (e) {} // durable table gets the small copies too
        _settingsDirty = true;
        Store.save(DB);
        const nowKb = Math.round(JSON.stringify(DB.settings).length / 1024);
        console.warn("[Team Notes] Janitor done: " + fixed + " moved to Storage, " + shrunk + " shrunk in place — blob " + totalKb + "kb → " + nowKb + "kb");
        toast("🧹 Cleaned " + (fixed + shrunk) + " stuck image(s) out of the shared data — saves should work again");
        if (me && !$("#app").classList.contains("hidden") && !isTypingInCompose() && !_dragActive) render();
      }
    } catch (e) { console.warn("settingsJanitor failed", e); }
  }
  // find the LIVE copy of an ad/talent by id — a background refresh may have replaced the object
  // a click handler captured at render time (the stale-object trap, again)
  function amLiveItem(id, fallback) {
    const am2 = amData();
    return (am2.talent || []).find(function (x) { return x && x.id === id; })
        || (am2.ads || []).find(function (x) { return x && x.id === id; })
        || fallback;
  }
  // after a pasted picture finishes uploading to Storage, swap the big base64 copy for the small URL
  // on the LIVE item (never a captured one), stamp _t, and re-save
  function swapAMImageURL(id, src, url) {
    const live = amLiveItem(id, null);
    if (!live) return;
    const j = (live.images || []).indexOf(src);
    if (j < 0) return; // picture was removed (or already swapped) in the meantime
    live.images[j] = url;
    live._t = Date.now();
    persistAM(amData());
    if (ui.view === "assets") renderAssetManager();
  }
  function addObjImage(am, obj, dataURL) {
    const live = amLiveItem(obj.id, obj);
    live.images = live.images || [];
    live.images.push(dataURL);
    live._t = Date.now(); // stamp it — no merge/refresh may prefer the cloud copy that lacks this picture
    // ⚠️ save the pasted copy NOW. Before, the picture was only saved after the Storage upload succeeded —
    // a failed/slow upload (or a refresh landing in that window) meant it was never saved AT ALL, which is
    // exactly the "I paste a picture, it vanishes, I paste it again" bug. The janitor cleans up any base64
    // copy whose upload never finishes.
    persistAM(amData());
    renderAssetManager();
    uploadAMImage(dataURL).then(function (url) { swapAMImageURL(obj.id, dataURL, url); })
      .catch(function (e) { console.error("AM image upload failed — pasted copy is saved with the card; the janitor will move it to Storage later", e); });
  }
  function buildImageStrip(am, obj) {
    obj.images = obj.images || [];
    const row = el('<div class="am-card-imgs"></div>');
    obj.images.forEach(function (src, idx) {
      const wrap = el('<div class="am-img"></div>');
      const im = el('<img src="' + esc(src) + '" alt="img" />'); im.onclick = function () { openLightbox(src); };
      wrap.appendChild(im);
      const rm = el('<button class="am-img-rm" type="button" title="Remove">✕</button>');
      rm.onclick = function (e) { e.stopPropagation(); obj.images.splice(idx, 1); persistAM(am); renderAssetManager(); };
      wrap.appendChild(rm); row.appendChild(wrap);
    });
    const add = el('<button class="am-img-add" type="button" title="Add image">＋</button>');
    add.onclick = function () { pickImage(function (d) { addObjImage(am, obj, d); }); };
    row.appendChild(add);
    return row;
  }
  // when an ad's "Talent replies" panel is open, route pasted images into that reply form
  const _amReplySinks = {};
  // a big labeled drop/click zone ("Example work", "Proof", etc.) with large thumbnails
  function buildExampleZone(am, obj, label) {
    obj.images = obj.images || [];
    const zone = el('<div class="am-zone"></div>');
    zone.appendChild(el('<div class="am-zone-label">' + esc(label) + "</div>"));
    // same layout as Acquire Game: image thumbs in a row + a dashed click/paste tile
    const shots = el('<div class="acq-shots"></div>');
    obj.images.forEach(function (src, idx) {
      const w = el('<div class="am-zone-img"></div>');
      const im = el('<img src="' + esc(src) + '" alt="img" />'); im.onclick = function (e) { e.stopPropagation(); openLightbox(src); };
      w.appendChild(im);
      const rm = el('<button class="am-img-rm" type="button" title="Remove">✕</button>');
      rm.onclick = function (e) {
        e.stopPropagation();
        // live lookup + remove by VALUE + _t stamp — so the removal sticks through any refresh
        const live = amLiveItem(obj.id, obj);
        const j = (live.images || []).indexOf(src);
        if (j >= 0) live.images.splice(j, 1);
        live._t = Date.now();
        persistAM(amData()); renderAssetManager();
      };
      w.appendChild(rm); shots.appendChild(w);
    });
    // AFTER a card is posted, no more giant "click or paste" tile eating the screen — just a small ＋
    // (you can also still paste an image straight onto the card). The big tray lives in the compose form only.
    const add = el('<button class="am-img-add am-zone-add" type="button" title="Add a screenshot — click here, or just paste onto the card">＋</button>');
    add.onclick = function (e) { e.stopPropagation(); pickImage(function (d) { addObjImage(am, obj, d); }); };
    shots.appendChild(add);
    zone.appendChild(shots);
    return zone;
  }
  // click a card then Ctrl+V to paste, or drag images onto it
  function enableCardImages(card, am, obj) {
    card.setAttribute("tabindex", "0");
    card.addEventListener("paste", function (e) {
      const items = (e.clipboardData || {}).items || [];
      for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { addObjImage(am, obj, ev.target.result); }; r.readAsDataURL(items[i].getAsFile()); return; } }
    });
    card.addEventListener("dragover", function (e) { e.preventDefault(); card.classList.add("am-card-drag"); });
    card.addEventListener("dragleave", function (e) { if (!card.contains(e.relatedTarget)) card.classList.remove("am-card-drag"); });
    card.addEventListener("drop", function (e) { e.preventDefault(); card.classList.remove("am-card-drag"); imageFromDrop(e, function (d) { addObjImage(am, obj, d); }); });
  }
  function composeThumbs(getImgs) {
    const holder = el('<div class="am-card-imgs"></div>');
    function draw() {
      holder.innerHTML = "";
      getImgs().forEach(function (src, idx) {
        const wrap = el('<div class="am-img"></div>'); wrap.appendChild(el('<img src="' + esc(src) + '" />'));
        const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { getImgs().splice(idx, 1); draw(); };
        wrap.appendChild(rm); holder.appendChild(wrap);
      });
      const add = el('<button class="am-img-add" type="button">＋</button>'); add.onclick = function () { pickImage(function (d) { getImgs().push(d); draw(); }); };
      holder.appendChild(add);
    }
    draw();
    return { el: holder, redraw: draw };
  }

  function editAdText(am, a, card, txt) {
    const inp = el('<textarea class="am-card-edit"></textarea>'); inp.value = a.text;
    card.replaceChild(inp, txt); inp.focus(); inp.select();
    let committed = false;
    function commit() { if (committed) return; committed = true; const live = amLiveItem(a.id, a); live.text = inp.value.trim() || live.text; live._t = Date.now(); persistAM(amData()); renderAssetManager(); }
    inp.addEventListener("blur", commit);
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); inp.blur(); } });
  }
  // edit one talent reply's own username / price / portfolio
  function editReply(am, resp) {
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>Edit reply</strong></div>'));
    card.appendChild(el('<p class="prompt-label">Username</p>'));
    const u = el('<input class="prompt-input" type="text" />'); u.value = resp.username || ""; card.appendChild(u);
    card.appendChild(el('<p class="prompt-label" style="margin-top:12px">Price</p>'));
    const p = el('<input class="prompt-input" type="text" />'); p.value = resp.price || ""; card.appendChild(p);
    card.appendChild(el('<p class="prompt-label" style="margin-top:12px">Portfolio link</p>'));
    const link = el('<input class="prompt-input" type="text" />'); link.value = resp.url || ""; card.appendChild(link);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Save</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    ok.onclick = function () { resp.username = u.value.trim(); resp.price = p.value.trim(); resp.url = link.value.trim(); persistAM(am); close(); renderAssetManager(); };
    setTimeout(function () { u.focus(); u.select(); }, 0);
  }
  function saveReplyAsContact(am, resp) {
    am.talent = am.talent || [];
    // a reply already auto-creates a linked talent entry — just approve that one (no duplicate)
    const existing = am.talent.find(function (t) { return t.fromReply === resp.id; });
    if (existing) { existing.status = "approved"; }
    else {
      am.talent.unshift({
        id: uid(), name: resp.username || "(no name)", url: resp.url || "", price: resp.price || "",
        images: (resp.images || []).slice(), status: "approved", createdAt: Date.now(), _t: Date.now(), by: me.name, byColor: me.color, fromReply: resp.id
      });
    }
    persistAM(am); renderAssetManager();
    toast("⭐ Moved to Saved");
  }
  // turn whatever was typed in a "portfolio" field into something safely clickable:
  //  • full URL → as-is   • "site.com/xyz" (no https://) → https:// prepended
  //  • plain words like "discord chat" → NOT a link (the browser would 404 on our own site)
  function portfolioHref(u) {
    u = String(u || "").trim();
    if (!u) return null;
    if (/^https?:\/\//i.test(u)) return u;
    if (!/\s/.test(u) && /\./.test(u)) return "https://" + u;
    return null;
  }
  // clickable "Portfolio ↗" when it's a real link, otherwise the text shown as-typed
  function portfolioEl(u) {
    const href = portfolioHref(u);
    if (href) return el('<a class="am-talent-link" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">Portfolio ↗</a>');
    const s = el('<span class="am-talent-link am-link-plain" title="Not a web link — nothing to open, it’s a note"></span>');
    s.textContent = "💬 Check " + u;
    return s;
  }
  function buildAdResponses(am, a) {
    a.responses = a.responses || [];
    const box = el('<div class="am-responses"></div>');
    a.responses.forEach(function (resp) {
      const r = el('<div class="am-response"></div>');
      r.appendChild(el('<div class="am-resp-head"><b>' + esc(resp.username || "(no name)") + "</b>" + (resp.price ? ' <span class="am-talent-price" style="margin:0">💲 ' + esc(resp.price) + "</span>" : "") + "</div>"));
      if (resp.url) r.appendChild(portfolioEl(resp.url));
      // images: clicking opens their portfolio (if given), else the lightbox
      resp.images = resp.images || [];
      const imgsRow = el('<div class="am-card-imgs"></div>');
      resp.images.forEach(function (src, idx) {
        const w = el('<div class="am-img"></div>');
        const im = el('<img src="' + esc(src) + '" alt="img" />');
        im.title = resp.url ? "Open portfolio" : "View";
        if (resp.url) im.style.cursor = "alias";
        im.onclick = function () { if (resp.url) window.open(resp.url, "_blank", "noopener"); else openLightbox(src); };
        w.appendChild(im);
        const rmb = el('<button class="am-img-rm" type="button" title="Remove">✕</button>');
        rmb.onclick = function (e) { e.stopPropagation(); resp.images.splice(idx, 1); persistAM(am); renderAssetManager(); };
        w.appendChild(rmb); imgsRow.appendChild(w);
      });
      r.appendChild(imgsRow);
      const del = el('<button class="am-resp-del" type="button" title="Remove">✕</button>');
      del.onclick = function () { a.responses = a.responses.filter(function (x) { return x.id !== resp.id; }); persistAM(am); renderAssetManager(); };
      r.appendChild(del);
      // right-click a reply → its OWN menu (stop it bubbling to the ad card's menu)
      r.appendChild(el('<div class="am-resp-hint">Right-click → edit / send to Saved</div>'));
      r.addEventListener("contextmenu", function (e) {
        e.preventDefault(); e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: "✎ Edit this reply", onClick: function () { editReply(am, resp); } },
          { label: "⭐ Send to Saved", onClick: function () { saveReplyAsContact(am, resp); } },
          { label: "🗑 Remove reply", danger: true, onClick: function () { a.responses = a.responses.filter(function (x) { return x.id !== resp.id; }); persistAM(am); renderAssetManager(); } }
        ]);
      });
      box.appendChild(r);
    });
    const form = el('<div class="am-resp-form"></div>');
    const userI = el('<input class="text-input" type="text" placeholder="Username" />');
    const priceI = el('<input class="text-input" type="text" placeholder="Price" />');
    const urlI = el('<input class="text-input" type="text" placeholder="Portfolio link (their picture opens it)" />');
    let imgs = [];
    // an obvious click-or-paste upload tile, so people know where the picture goes
    const zone = el('<div class="am-upzone"></div>');
    function drawZone() {
      zone.innerHTML = "";
      imgs.forEach(function (src, idx) {
        const w = el('<div class="am-img"></div>'); w.appendChild(el('<img src="' + src + '" />'));
        const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { imgs.splice(idx, 1); drawZone(); };
        w.appendChild(rm); zone.appendChild(w);
      });
      const add = el('<button class="am-upadd" type="button"><span class="am-upadd-plus">＋</span><span class="am-upadd-label">Click to add — or paste (Ctrl+V)</span></button>');
      add.onclick = function () { pickImage(function (d) { imgs.push(d); drawZone(); }); };
      zone.appendChild(add);
    }
    drawZone();
    _amReplySinks[a.id] = function (d) { imgs.push(d); drawZone(); }; // card-level paste lands here while replies are open
    // keep the pasted picture in THIS reply — don't let it bubble to the ad's main images
    form.addEventListener("paste", function (e) {
      const items = (e.clipboardData || {}).items || [];
      let handled = false;
      for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { handled = true; const rr = new FileReader(); rr.onload = function (ev) { imgs.push(ev.target.result); drawZone(); }; rr.readAsDataURL(items[i].getAsFile()); } }
      if (handled) e.stopPropagation();
    });
    const add = el('<button class="primary-btn" type="button" style="margin-top:0">Add reply</button>');
    add.onclick = function () {
      const u = userI.value.trim(); if (!u && !imgs.length) return;
      const resp = { id: uid(), username: u, price: priceI.value.trim(), url: urlI.value.trim(), images: imgs.slice() };
      // live lookups + _t stamps all the way — a captured ad/am object may be an orphan after a refresh
      const am2 = amData();
      const liveAd = (am2.ads || []).find(function (x) { return x.id === a.id; }) || a;
      liveAd.responses = liveAd.responses || [];
      liveAd.responses.unshift(resp);
      liveAd._t = Date.now();
      // a reply IS a talent submission — also drop it into the Talent tab. It lands as "pending" for review.
      const nt = { id: uid(), name: resp.username || "(no name)", url: resp.url, price: resp.price,
        images: (resp.images || []).slice(), status: "pending", createdAt: Date.now(), _t: Date.now(), by: me.name, byColor: me.color,
        fromAd: a.id, fromReply: resp.id };
      am2.talent = am2.talent || [];
      am2.talent.unshift(nt);
      persistAM(am2); renderAssetManager();
      resp.images.forEach(function (src) {
        if (src.indexOf("data:") !== 0) return;
        uploadAMImage(src).then(function (url) {
          swapAMImageURL(nt.id, src, url); // the talent copy
          const ad2 = amLiveItem(a.id, null); // …and the reply on the (live) ad
          if (ad2) {
            const r2 = (ad2.responses || []).find(function (x) { return x.id === resp.id; });
            if (r2) { const j = (r2.images || []).indexOf(src); if (j >= 0) { r2.images[j] = url; ad2._t = Date.now(); persistAM(amData()); } }
          }
          if (ui.view === "assets") renderAssetManager();
        });
      });
    };
    form.appendChild(el('<div class="hint" style="margin:0 0 6px">Paste their screenshot, then fill in username · price · portfolio. <b>They’ll also appear in the Talent tab</b> for review.</div>'));
    form.appendChild(userI); form.appendChild(priceI); form.appendChild(urlI); form.appendChild(zone);
    const rrow = el('<div class="am-compose-row"></div>'); rrow.appendChild(add); form.appendChild(rrow);
    box.appendChild(form);
    return box;
  }
  // unified reply feed on an ad: text replies + status events + the approval confirmation
  function addAdFeed(am, a, entry) {
    a.feed = a.feed || [];
    a.feed.push(Object.assign({ id: uid(), by: me.name, byColor: me.color, at: Date.now() }, entry));
  }
  function buildAdFeed(am, a) {
    a.feed = a.feed || [];
    const box = el('<div class="am-feed"></div>');
    box.appendChild(el('<div class="am-feed-h">💬 Replies</div>'));
    if (!a.feed.length) box.appendChild(el('<div class="am-feed-empty">No replies yet — say “submitted”, post the approval, etc.</div>'));
    a.feed.slice().sort(function (x, y) { return x.at - y.at; }).forEach(function (e) {
      const row = el('<div class="am-feed-row am-feed-' + (e.kind || "reply") + '"></div>');
      const head = el('<div class="am-feed-head"><span class="user-dot" style="background:' + (e.byColor || "#5b8cff") + '"></span><b>' + esc(e.by || "?") + '</b> <span class="am-feed-time">· ' + ttTimeAgo(e.at) + "</span></div>");
      if (isAdmin() || e.by === me.name) { const rm = el('<button class="am-feed-del" type="button" title="Remove">✕</button>'); rm.onclick = function () { a.feed = a.feed.filter(function (x) { return x.id !== e.id; }); persistAM(am); renderAssetManager(); }; head.appendChild(rm); }
      row.appendChild(head);
      if (e.text) { const t = el('<div class="am-feed-text"></div>'); t.textContent = e.text; row.appendChild(t); }
      if (e.image) { const w = el('<div class="am-zone-img" style="max-width:220px;margin-top:6px"></div>'); const im = el('<img src="' + esc(e.image) + '" />'); im.onclick = function () { openLightbox(e.image); }; w.appendChild(im); row.appendChild(w); }
      box.appendChild(row);
    });
    // text-only composer (no images here — references go up top, approval email comes from the Approve box)
    const form = el('<div class="am-feed-form"></div>');
    const inp = el('<input class="text-input" type="text" placeholder="Reply… e.g. Submitted, working on it" />');
    const send = el('<button class="primary-btn" type="button" style="margin-top:0">Reply</button>');
    function doSend() {
      const t = inp.value.trim(); if (!t) return;
      addAdFeed(am, a, { kind: "reply", text: t });
      logActivity("ad_reply", "Replied to an ad" + (t ? ": " + (t.length > 30 ? t.slice(0, 30) + "…" : t) : ""), { entity: "ad", entityId: a.id });
      persistAM(am); renderAssetManager();
    }
    send.onclick = doSend;
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doSend(); } });
    form.appendChild(inp); form.appendChild(send);
    box.appendChild(form);
    return box;
  }
  // checking "Approved" opens this — post the approval confirmation (acceptance email) into the feed
  function openApprovalConfirm(am, a, pkey) {
    const plabel = adPlatformLabel(pkey);
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>📨 ' + esc(plabel) + ' approved — post the confirmation</strong></div>'));
    card.appendChild(el('<p class="prompt-label">It’s approved on ' + esc(plabel) + '! Post the confirmation message (the acceptance email) so it’s on record.</p>'));
    const ta = el('<textarea class="prompt-input prompt-area" placeholder="Paste the confirmation message / acceptance email text…"></textarea>');
    card.appendChild(ta);
    let img = null;
    const shots = el('<div class="acq-shots"></div>');
    function draw() {
      shots.innerHTML = "";
      if (img) { const w = el('<div class="am-zone-img"></div>'); w.appendChild(el('<img src="' + img + '" />')); const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { img = null; draw(); }; w.appendChild(rm); shots.appendChild(w); }
      const add = el('<button class="am-upadd" type="button"><span class="am-upadd-plus">📨</span><span class="am-upadd-label">Acceptance email screenshot — click or paste</span></button>');
      add.onclick = function () { pickImage(function (d) { img = d; draw(); }); };
      shots.appendChild(add);
    }
    draw(); card.appendChild(shots);
    card.setAttribute("tabindex", "0");
    card.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { img = ev.target.result; draw(); }; r.readAsDataURL(items[i].getAsFile()); return; } } });
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Approve &amp; post</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = function () { close(); };
    ok.onclick = function () {
      const t = adTracks(a)[pkey]; t.approved = true; t.denied = false;
      addAdFeed(am, a, { kind: "approval", text: plabel + " ✅ " + (ta.value.trim() || "Approved — confirmation sent"), image: img });
      const last = a.feed[a.feed.length - 1];
      logActivity("ad_approved", "Approved an ad on " + plabel, { entity: "ad", entityId: a.id });
      persistAM(am); close(); renderAssetManager();
      if (last && last.image) uploadAMImage(last.image).then(function (u) { last.image = u; persistAM(am); if (ui.view === "assets") renderAssetManager(); });
    };
  }
  // checking "Denied" opens this — post the denial confirmation so the team learns why
  function openDenialConfirm(am, a, pkey) {
    const plabel = adPlatformLabel(pkey);
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>🚫 ' + esc(plabel) + ' denied — post the reason</strong></div>'));
    card.appendChild(el('<p class="prompt-label">Say why ' + esc(plabel) + ' denied it and drop the screenshot — so the team learns what to avoid.</p>'));
    const ta = el('<textarea class="prompt-input prompt-area" placeholder="Why was it denied? (e.g. wrong size, off-brand, broke the rules…)"></textarea>');
    card.appendChild(ta);
    let img = null;
    const shots = el('<div class="acq-shots"></div>');
    function draw() {
      shots.innerHTML = "";
      if (img) { const w = el('<div class="am-zone-img"></div>'); w.appendChild(el('<img src="' + img + '" />')); const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { img = null; draw(); }; w.appendChild(rm); shots.appendChild(w); }
      const add = el('<button class="am-upadd" type="button"><span class="am-upadd-plus">🚫</span><span class="am-upadd-label">Denial screenshot — click or paste</span></button>');
      add.onclick = function () { pickImage(function (d) { img = d; draw(); }); };
      shots.appendChild(add);
    }
    draw(); card.appendChild(shots);
    card.setAttribute("tabindex", "0");
    card.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { img = ev.target.result; draw(); }; r.readAsDataURL(items[i].getAsFile()); return; } } });
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn danger-btn" type="button" style="margin-top:0">Deny &amp; post</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = function () { close(); };
    ok.onclick = function () {
      const t = adTracks(a)[pkey]; t.denied = true; t.approved = false;
      addAdFeed(am, a, { kind: "denial", text: "🚫 " + plabel + " denied: " + (ta.value.trim() || "(no reason given)"), image: img });
      const last = a.feed[a.feed.length - 1];
      logActivity("ad_denied", "Denied an ad on " + plabel, { entity: "ad", entityId: a.id });
      persistAM(am); close(); renderAssetManager();
      if (last && last.image) uploadAMImage(last.image).then(function (u) { last.image = u; persistAM(am); if (ui.view === "assets") renderAssetManager(); });
    };
  }
  // Ads get submitted to TWO platforms; each tracks its own Submitted → Approved/Denied. Anyone can tick.
  const AD_PLATFORMS = [["hiddendevs", "HiddenDevs"], ["rodevs", "RoDevs"]];
  function adPlatformLabel(pkey) { const p = AD_PLATFORMS.find(function (x) { return x[0] === pkey; }); return p ? p[1] : pkey; }
  function adTracks(a) {
    if (!a.tracks) {
      // migrate any old single-track ad into the HiddenDevs slot so nothing is lost
      a.tracks = { hiddendevs: { submittedBy: (a.submittedBy || []).slice(), approved: !!a.approved, denied: !!a.denied } };
    }
    AD_PLATFORMS.forEach(function (p) { const t = a.tracks[p[0]] = a.tracks[p[0]] || { submittedBy: [], approved: false, denied: false }; t.submittedBy = t.submittedBy || []; });
    return a.tracks;
  }
  function adApproved(a) { const t = adTracks(a); return AD_PLATFORMS.some(function (p) { return t[p[0]].approved; }); }
  function adDenied(a) { const t = adTracks(a); return !adApproved(a) && AD_PLATFORMS.some(function (p) { return t[p[0]].denied; }); }
  function adNeedsDecision(a) { const t = adTracks(a); return AD_PLATFORMS.some(function (p) { return t[p[0]].submittedBy.length && !t[p[0]].approved && !t[p[0]].denied; }); }
  function buildAdCard(am, a) {
    a.responses = a.responses || [];
    const card = el('<div class="am-card' + (adDenied(a) ? " am-ad-denied" : "") + (a.requestedBy && !a.by ? " am-ad-request" : "") + '"></div>');
    if (!adDenied(a)) card.style.background = amTint(a.by ? a.byColor : a.requestedByColor);
    if (adApproved(a) && a.responses.length) card.appendChild(el('<div class="am-badge">' + a.responses.length + "</div>"));
    if (a.requestedBy) {
      const reqBadge = el('<div class="am-req-badge">🙋 Requested by ' + esc(a.requestedBy) + (a.by ? " · posted by " + esc(a.by) : " · needs an asset manager") + "</div>");
      card.appendChild(reqBadge);
    }
    const txt = el('<div class="am-card-text"></div>'); txt.textContent = a.text || "(untitled)";
    txt.ondblclick = function () { editAdText(am, a, card, txt); };
    card.appendChild(txt);
    card.appendChild(buildExampleZone(am, a, "📎 Reference"));
    // paste/drop on the ad card → ad image, UNLESS the Talent replies panel is open (then it's a reply pic)
    function adImageSink(d) {
      if (ui.amAdOpen && ui.amAdOpen[a.id] && _amReplySinks[a.id]) _amReplySinks[a.id](d);
      else addObjImage(am, a, d);
    }
    card.setAttribute("tabindex", "0");
    card.addEventListener("paste", function (e) {
      const items = (e.clipboardData || {}).items || [];
      for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { adImageSink(ev.target.result); }; r.readAsDataURL(items[i].getAsFile()); return; } }
    });
    card.addEventListener("dragover", function (e) { e.preventDefault(); card.classList.add("am-card-drag"); });
    card.addEventListener("dragleave", function (e) { if (!card.contains(e.relatedTarget)) card.classList.remove("am-card-drag"); });
    card.addEventListener("drop", function (e) { e.preventDefault(); card.classList.remove("am-card-drag"); imageFromDrop(e, function (d) { adImageSink(d); }); });
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      const who = a.by ? ("👤 Posted by " + a.by) : (a.requestedBy ? ("🙋 Requested by " + a.requestedBy + " (unclaimed)") : "👤 Posted by unknown");
      showContextMenu(e.clientX, e.clientY, [
        { label: who, onClick: function () {} },
        { label: "🕓 History", onClick: function () { openHistory(a.id, "Ad: " + (a.text || "").slice(0, 30)); } },
        { label: "✎ Edit text", onClick: function () { editAdText(am, a, card, txt); } },
        { label: "🗑 Delete this post", danger: true, onClick: function () { deleteAd(am, a.id); renderAssetManager(); } }
      ]);
    });
    // an asset manager claims a request → it counts toward THEIR leaderboard
    if ((isAssetManager() || isAdmin()) && a.requestedBy && !a.by) {
      const claim = el('<button class="primary-btn" type="button" style="margin-top:12px">✋ Claim &amp; I’ll post this</button>');
      claim.onclick = function () { a.by = me.name; a.byColor = me.color; logActivity("ad_claimed", "Claimed an ad" + (a.text ? ": " + (a.text.length > 36 ? a.text.slice(0, 36) + "…" : a.text) : ""), { entity: "ad", entityId: a.id }); persistAM(am); renderAssetManager(); toast("Claimed — it counts on your board"); };
      card.appendChild(claim);
    }
    // ---- status checkmarks per platform (HiddenDevs / RoDevs) — ALWAYS shown; ANYONE can tick ----
    // (whoever submitted the ad reports back whether that platform approved or denied it)
    const tracks = adTracks(a);
    const list = el('<div class="am-checklist"></div>');
    AD_PLATFORMS.forEach(function (p) {
      const pkey = p[0], plabel = p[1], tr = tracks[pkey];
      const group = el('<div class="am-track"></div>');
      group.appendChild(el('<div class="am-track-h">' + esc(plabel) + "</div>"));
      // 📸 Submitted — multiple people can submit; anyone toggles their own
      const iSub = tr.submittedBy.indexOf(me.name) >= 0;
      const subRow = el('<div class="am-check' + (tr.submittedBy.length ? " checked" : "") + '"><span class="am-dot"></span><span class="am-clabel">📸 Submitted' + (tr.submittedBy.length ? ' <span class="am-check-n">' + tr.submittedBy.length + "</span>" : "") + (iSub ? " · you ✓" : "") + "</span></div>");
      subRow.onclick = function () {
        const i = tr.submittedBy.indexOf(me.name);
        if (i >= 0) tr.submittedBy.splice(i, 1);
        else { tr.submittedBy.push(me.name); addAdFeed(am, a, { kind: "status", text: "📸 " + me.name + " submitted to " + plabel }); logActivity("ad_submitted", "Submitted an ad to " + plabel, { entity: "ad", entityId: a.id }); }
        persistAM(am); renderAssetManager();
      };
      group.appendChild(subRow);
      if (tr.submittedBy.length) group.appendChild(el('<div class="am-check-sub">' + tr.submittedBy.map(esc).join(", ") + "</div>"));
      // ✅ Approved / 🚫 Denied — anyone can mark it (reporting the platform's decision)
      [["approved", "✅ Approved"], ["denied", "🚫 Denied"]].forEach(function (s) {
        const key = s[0];
        const rowc = el('<div class="am-check' + (tr[key] ? " checked" : "") + '"><span class="am-dot"></span><span class="am-clabel">' + esc(s[1]) + "</span></div>");
        rowc.onclick = function () {
          if (tr[key]) { tr[key] = false; persistAM(am); renderAssetManager(); return; } // untoggle
          if (key === "approved") openApprovalConfirm(am, a, pkey); else openDenialConfirm(am, a, pkey);
        };
        group.appendChild(rowc);
      });
      list.appendChild(group);
    });
    card.appendChild(list);
    // ---- Talent replies — a big, prominent button (this is the important part) ----
    if (adApproved(a)) {
      ui.amAdOpen = ui.amAdOpen || {};
      const open = !!ui.amAdOpen[a.id];
      const toggle = el('<button class="am-replies-big" type="button">📥 Talent replies <span class="am-replies-count">' + a.responses.length + "</span></button>");
      toggle.onclick = function () { ui.amAdOpen[a.id] = !open; renderAssetManager(); };
      card.appendChild(toggle);
      if (open) card.appendChild(buildAdResponses(am, a));
    }
    // ---- reply feed at the bottom ----
    card.appendChild(buildAdFeed(am, a));
    return card;
  }

  function renderAMAds(am, body) {
    const amOwner = isAssetManager() || isAdmin();
    body.appendChild(el('<p class="hint" style="margin-top:0">' + (amOwner
      ? "Say what we need — the pictures up top are <b>references</b>. Each ad tracks both <b>HiddenDevs</b> and <b>RoDevs</b> separately: tick 📸 Submitted when you post it there, then mark ✅ Approved / 🚫 Denied to report back what they said (anyone can mark these)."
      : "Request an ad — say what asset you need and add reference pictures. An asset manager will claim it and post updates; you’ll see its HiddenDevs / RoDevs status on the post.") + "</p>"));
    // draft survives background refreshes so a half-typed ad is never wiped
    const draft = ui.amAdDraft = ui.amAdDraft || { text: "", imgs: [] };
    const imgs = draft.imgs = draft.imgs || [];
    const tray = composeThumbs(function () { return imgs; });
    const comp = el('<div class="am-compose"></div>');
    const ta = el('<textarea class="am-compose-ta text-input" placeholder="What asset do we need? (e.g. We need guns / a map) — paste reference images with Ctrl+V"></textarea>'); ta.value = draft.text || "";
    ta.oninput = function () { draft.text = ta.value; };
    ta.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { imgs.push(ev.target.result); tray.redraw(); }; r.readAsDataURL(items[i].getAsFile()); } } });
    const postBtn = el('<button class="primary-btn" type="button" style="margin-top:0">' + (amOwner ? "Post Ad" : "🙋 Request Ad") + "</button>");
    postBtn.onclick = function () {
      const t = ta.value.trim(); if (!t && !imgs.length) return;
      const ad = { id: uid(), text: t, images: imgs.slice(), posted: false, candidate: false, approved: false, createdAt: Date.now(), _t: Date.now() };
      if (amOwner) { ad.by = me.name; ad.byColor = me.color; } // owns + gets leaderboard credit
      else { ad.requestedBy = me.name; ad.requestedByColor = me.color; } // a request awaiting an asset manager
      logActivity(amOwner ? "ad_posted" : "ad_requested", (amOwner ? "Posted an ad" : "Requested an ad") + (t ? ": " + (t.length > 36 ? t.slice(0, 36) + "…" : t) : ""), { entity: "ad", entityId: ad.id });
      const am2 = amData(); // live object, never the render-time capture
      am2.ads.unshift(ad); persistAM(am2);
      ui.amAdDraft = { text: "", imgs: [] }; // clear only after it's saved
      toast("✅ " + (amOwner ? "Ad posted" : "Ad requested"));
      renderAssetManager();
      ad.images.forEach(function (src) { if (src.indexOf("data:") === 0) uploadAMImage(src).then(function (u) { swapAMImageURL(ad.id, src, u); }); });
    };
    comp.appendChild(ta); comp.appendChild(tray.el);
    const r = el('<div class="am-compose-row"></div>'); r.appendChild(postBtn); comp.appendChild(r);
    body.appendChild(comp);

    const grid = el('<div class="am-grid am-grid-wide"></div>');
    if (!am.ads.length) grid.appendChild(el('<p class="hint">No ads yet. Post one above ↑</p>'));
    am.ads.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); }).forEach(function (a) { grid.appendChild(buildAdCard(am, a)); });
    body.appendChild(grid);
  }

  // saving a reviewee moves them to the ⭐ Saved tab (optionally straight into 🔄 In Progress).
  // Rating (Good/Bad) is a SEPARATE action and never moves the card — only saving does.
  function saveTalent(am, t, stage) {
    const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
    lt.status = "approved"; lt.rejectReason = null; lt.stage = stage || null; lt._t = Date.now();
    logActivity("talent_approved", (stage === "inprogress" ? "Moved talent " : "Saved talent ") + esc(lt.name || "") + (stage === "inprogress" ? " straight to 🔄 In Progress" : ""), { entity: "talent", entityId: lt.id });
    persistAM(am2);
    toast(stage === "inprogress" ? "🔄 Saved — In Progress" : "⭐ Saved");
    renderAssetManager();
  }

  // ratings are good / decent / bad (Decent added Jul 11 by user request; old "average" records
  // from the first 3-tier era read as Decent so their history shows again)
  const TIER_LABEL = { good: "Good 🔥", decent: "Decent 👌", bad: "Bad 👎" };
  function tierOf(t) { return t && t.tier === "average" ? "decent" : (t && t.tier) || null; }
  function tierWord(k) { return k === "good" ? "Good" : k === "decent" ? "Decent" : k === "bad" ? "Bad" : ""; }
  // ❗ WRONG JUDGMENT (admin only): the poster's Good/Bad is their OPINION — the admin has the final say.
  // Flips the rating to the opposite AND marks the call as overruled: the poster gets a card in their
  // 🔔 Notifications ("you said Bad but they're actually Good") and it counts on their stats.
  function markWrongJudgment(am, t, target) {
    if (!tierOf(t) || tierOf(t) === target) return;
    // optional "why" — becomes the learning point on the poster's notification. Blank + Enter skips it.
    uiPrompt({
      title: "❗ Wrong judgment — they’re actually " + tierWord(target),
      label: "Why? (optional — this shows on " + (t.by || "the poster") + "’s notification as a learning point. Just press Enter to skip.)",
      placeholder: "e.g. look at the 2nd picture — the UI is actually clean",
      okLabel: "Flip to " + tierWord(target)
    }, function (v) {
      // live lookup at commit time — the card may predate a background refresh
      const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
      const was = tierOf(lt);
      if (!was || was === target) return;
      lt.tier = target;
      lt.wrongJudged = { was: was, now: target, by: lt.by || null, admin: me.name, at: Date.now(), note: String(v || "").trim() };
      lt._t = Date.now();
      logActivity("wrong_judgment", "❗ Overruled a call on " + esc(lt.name || "talent") + ": " + tierWord(was) + " → " + tierWord(target), { entity: "talent", entityId: lt.id });
      persistAM(am2);
      toast("❗ Overruled — they’re " + tierWord(target) + (lt.by ? ". " + lt.by + " will see it in Notifications" : ""));
      renderAssetManager();
    });
  }
  // toggle a person's Good/Bad rating in place (click the active one again to clear it)
  function setTalentRating(am, t, tier) {
    const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
    lt.tier = tier; lt._t = Date.now();
    persistAM(am2);
    toast(tier ? "Marked " + tierWord(tier) + " ✓" : "Rating cleared");
    renderAssetManager();
  }

  // done with someone entirely → back to the Talent (review) pool; stage resets so a
  // future re-save starts fresh in ⭐ Saved (hire details are kept in case they return)
  function unsaveTalent(am, t) {
    const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
    lt.status = "pending"; lt.stage = null; lt._t = Date.now();
    logActivity("talent_unsaved", "Sent " + esc(lt.name || "talent") + " back to the Talent pool", { entity: "talent", entityId: lt.id });
    persistAM(am2);
    toast("↩ Back in the Talent pool");
    renderAssetManager();
  }

  // move a saved contact through the pipeline: "" (saved) → "inprogress" → "used"
  function setTalentStage(am, t, stage) {
    // live lookup — a background refresh may have swapped the arrays under this card
    const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
    lt.stage = stage || null; lt._t = Date.now();
    logActivity("talent_stage", stage === "inprogress" ? "Moved " + esc(lt.name || "talent") + " to 🔄 In Progress" : stage === "used" ? "Marked " + esc(lt.name || "talent") + " as ✅ used" : "Moved " + esc(lt.name || "talent") + " back to ⭐ Saved", { entity: "talent", entityId: lt.id });
    persistAM(am2);
    toast(stage === "inprogress" ? "🔄 Moved to In Progress" : stage === "used" ? "✅ Filed under “People we actually used”" : "↩ Back to Saved");
    renderAssetManager();
  }

  // edit a talent card's fields after posting (right-click → ✏️ Edit details)
  function openTalentEdit(am, t) {
    const card = el('<div class="modal-card prompt-card hire-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>✏️ Edit talent — ' + esc(t.name || "(no name)") + "</strong></div>"));
    const inputs = {};
    [["name", "Discord name", "e.g. coolbuilder123"],
     ["url", "Portfolio link", "https://…"],
     ["price", "Pricing", "e.g. $5 / gun, $20 / map"],
     ["skill", "Skill", "UI, map making, modeling, coding…"]].forEach(function (f, i) {
      const lbl = el('<label class="field-label">' + f[1] + "</label>");
      if (i === 0) lbl.style.marginTop = "0";
      card.appendChild(lbl);
      const inp = el('<input class="text-input" type="text" />');
      inp.placeholder = f[2]; inp.value = t[f[0]] || "";
      inputs[f[0]] = inp; card.appendChild(inp);
    });
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const save = el('<button class="primary-btn" type="button" style="margin-top:0">Save changes</button>');
    actions.appendChild(cancel); actions.appendChild(save); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    save.onclick = function () {
      // live lookup at save time — same stale-card trap as everywhere else
      const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
      lt.name = inputs.name.value.trim(); lt.url = inputs.url.value.trim();
      lt.price = inputs.price.value.trim(); lt.skill = inputs.skill.value.trim();
      lt._t = Date.now();
      logActivity("talent_edited", "Edited talent " + esc(lt.name || "(no name)"), { entity: "talent", entityId: lt.id });
      persistAM(am2);
      close(); toast("✏️ Saved"); renderAssetManager();
    };
    setTimeout(function () { inputs.name.focus(); }, 0);
  }

  // a free-text note pinned to a talent card (right-click → 🗒 Add a note)
  function openTalentNote(am, t) {
    uiPrompt({ title: "🗒 Note on " + (t.name || "this talent"), label: "Anything worth remembering — quotes, vibes, what they’re good at…", multiline: true, value: t.note || "", okLabel: "Save note" }, function (v) {
      const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
      lt.note = String(v || "").trim(); lt._t = Date.now();
      persistAM(am2);
      toast(lt.note ? "🗒 Note saved" : "🗒 Note removed");
      renderAssetManager();
    });
  }

  // the hire questionnaire: PayPal or Robux (fields swap), quick start-date chips, free notes
  function openHireForm(am, t) {
    const h = { pay: "paypal", amount: "", contact: "", start: "", notes: "" };
    Object.keys(h).forEach(function (k) { if (t.hire && t.hire[k] != null) h[k] = t.hire[k]; });
    const card = el('<div class="modal-card prompt-card hire-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>📝 Hire details — ' + esc(t.name || "talent") + "</strong></div>"));
    card.appendChild(el('<label class="field-label" style="margin-top:0">How are we paying them?</label>'));
    const payRow = el('<div class="hire-pay-row"></div>');
    const amtL = el('<label class="field-label"></label>');
    const amtI = el('<input class="text-input" type="text" />');
    const contactL = el('<label class="field-label"></label>');
    const contactI = el('<input class="text-input" type="text" />');
    const payBtns = {};
    function syncPay() {
      Object.keys(payBtns).forEach(function (k) { payBtns[k].classList.toggle("on", h.pay === k); });
      const rb = h.pay === "robux";
      amtL.textContent = rb ? "How much Robux?" : "How much? ($)";
      amtI.placeholder = rb ? "e.g. 5,000 Robux" : "e.g. $50";
      contactL.textContent = rb ? "Their Roblox username" : "Their PayPal email";
      contactI.placeholder = rb ? "e.g. coolbuilder123" : "e.g. them@gmail.com";
    }
    [["paypal", "💳 PayPal"], ["robux", "💎 Robux"]].forEach(function (o) {
      const b = el('<button type="button" class="hire-pay-btn">' + o[1] + "</button>");
      b.onclick = function () { h.pay = o[0]; syncPay(); };
      payBtns[o[0]] = b; payRow.appendChild(b);
    });
    card.appendChild(payRow);
    amtI.value = h.amount || ""; contactI.value = h.contact || "";
    card.appendChild(amtL); card.appendChild(amtI);
    card.appendChild(contactL); card.appendChild(contactI);
    syncPay();
    // start date: quick chips (today + the next week, or Later) — no calendar scrolling
    card.appendChild(el('<label class="field-label">When can they start?</label>'));
    const dates = el('<div class="hire-dates"></div>');
    const opts = [];
    const now = new Date();
    for (let i = 0; i <= 7; i++) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i); opts.push((d.getMonth() + 1) + "/" + d.getDate()); }
    opts.push("later");
    function drawDates() {
      dates.innerHTML = "";
      opts.forEach(function (v, i) {
        const c = el('<button type="button" class="hire-chip' + (h.start === v ? " on" : "") + '">' + (v === "later" ? "⏳ Later" : i === 0 ? "Today · " + v : v) + "</button>");
        c.onclick = function () { h.start = h.start === v ? "" : v; drawDates(); };
        dates.appendChild(c);
      });
      // a date picked on an earlier day may no longer be in this week's chips — still show it
      if (h.start && h.start !== "later" && opts.indexOf(h.start) < 0) {
        const c = el('<button type="button" class="hire-chip on">' + esc(h.start) + "</button>");
        c.onclick = function () { h.start = ""; drawDates(); };
        dates.appendChild(c);
      }
    }
    drawDates();
    card.appendChild(dates);
    card.appendChild(el('<label class="field-label">Notes</label>'));
    const notesA = el('<textarea class="prompt-input prompt-area" placeholder="Anything else — what they’re making, agreed price, timezone…"></textarea>');
    notesA.value = h.notes || "";
    card.appendChild(notesA);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const save = el('<button class="primary-btn" type="button" style="margin-top:0">Save details</button>');
    actions.appendChild(cancel); actions.appendChild(save); card.appendChild(actions);
    const close = openModal(card);
    cancel.onclick = close;
    save.onclick = function () {
      // live lookup at save time — same stale-card trap as everywhere else
      const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
      lt.hire = { pay: h.pay, amount: amtI.value.trim(), contact: contactI.value.trim(), start: h.start, notes: notesA.value.trim() };
      lt._t = Date.now();
      logActivity("talent_hire", "Filled hire details for " + esc(lt.name || "talent"), { entity: "talent", entityId: lt.id });
      persistAM(am2);
      close(); toast("📝 Hire details saved"); renderAssetManager();
    };
  }
  function buildTalentCard(am, t, mode) {
    const card = el('<div class="am-talent"></div>');
    card.dataset.amid = t.id; // lets the 🔎 search scroll straight to this card
    card.style.background = amTint(t.byColor);
    const head = el('<div class="am-talent-head"></div>');
    head.appendChild(el('<div class="am-talent-name">' + discordSvg() + " " + esc(t.name || "(no name)") + "</div>"));
    if (tierOf(t)) head.appendChild(el('<span class="tier-badge tier-' + tierOf(t) + '">' + tierWord(tierOf(t)) + "</span>"));
    if (t.wrongJudged) head.appendChild(el('<span class="tier-badge tier-wj" title="Admin overruled ' + esc(t.wrongJudged.by || "the poster") + '’s original ' + tierWord(t.wrongJudged.was) + ' call' + (t.wrongJudged.note ? ": " + esc(t.wrongJudged.note) : "") + '">❗ overruled</span>'));
    if (mode === "saved" && t.stage === "inprogress") head.appendChild(el('<span class="am-stage-badge stage-prog">🔄 In progress</span>'));
    if (mode === "saved" && t.stage === "used") head.appendChild(el('<span class="am-stage-badge stage-used">✅ Used</span>'));
    if (t.url) head.appendChild(portfolioEl(t.url));
    card.appendChild(head);
    if (t.skill) card.appendChild(el('<div class="am-talent-skill">🛠 ' + esc(t.skill) + "</div>"));
    if (t.price) card.appendChild(el('<div class="am-talent-price">💲 ' + esc(t.price) + "</div>"));
    const _sh = t.sheet && sheetById(am, t.sheet);
    if (_sh) { const shb = el('<div class="am-talent-sheet" title="On the 📊 Spreadsheet — right-click the card to change"></div>'); shb.textContent = "📊 " + (_sh.name || "(untitled)"); card.appendChild(shb); }
    if (t.note) {
      const noteDiv = el('<div class="am-talent-note" title="Click to edit this note"></div>');
      noteDiv.textContent = "🗒 " + t.note;
      noteDiv.onclick = function () { openTalentNote(am, t); };
      card.appendChild(noteDiv);
    }
    // hire details filled? show the summary strip (click it to edit)
    if (mode === "saved" && t.hire && (t.hire.amount || t.hire.contact || t.hire.notes || t.hire.start)) {
      const h = t.hire;
      const bits = [];
      if (h.amount || h.contact) bits.push((h.pay === "robux" ? "💎 " : "💳 ") + [h.amount, h.contact].filter(Boolean).join(" → "));
      if (h.start) bits.push("📅 " + (h.start === "later" ? "starts later" : "starts " + h.start));
      const sum = el('<div class="am-hire-sum" title="Click to edit hire details"></div>');
      sum.textContent = bits.join("  ·  ");
      if (h.notes) { const nn = el('<div class="am-hire-note"></div>'); nn.textContent = "🗒 " + h.notes; sum.appendChild(nn); }
      sum.onclick = function () { openHireForm(am, t); };
      card.appendChild(sum);
    }
    card.appendChild(buildExampleZone(am, t, "Example work"));
    enableCardImages(card, am, t);
    // right-click → pipeline moves + hire form (Saved tab), plus who submitted this contact
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      const items = [];
      items.push({ label: "✏️ Edit details (name, price, skill, link)", onClick: function () { openTalentEdit(am, t); } });
      items.push({ label: t.note ? "🗒 Edit note" : "🗒 Add a note", onClick: function () { openTalentNote(am, t); } });
      items.push({ label: t.sheet ? "📊 Spreadsheet tab: " + ((sheetById(am, t.sheet) || {}).name || "?") + " — change…" : "📊 Add to a spreadsheet tab…", onClick: function () { openSheetPicker(am, t); } });
      // the admin's final say on a poster's rating — one flip option per OTHER tier
      if (isAdmin() && tierOf(t)) {
        ["good", "decent", "bad"].filter(function (x) { return x !== tierOf(t); }).forEach(function (target) {
          items.push({ label: "❗ WRONG JUDGMENT — actually " + tierWord(target), danger: true, onClick: function () { markWrongJudgment(am, t, target); } });
        });
      }
      if (isAdmin() && t.wrongJudged) {
        items.push({ label: "↩ Clear the wrong-judgment mark (keeps the current rating)", onClick: function () {
          const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
          lt.wrongJudged = null; lt._t = Date.now(); persistAM(am2); toast("Mark cleared"); renderAssetManager();
        } });
      }
      if (mode === "saved") {
        if (t.stage === "inprogress") {
          items.push({ label: "✅ Done — we actually used them", onClick: function () { setTalentStage(am, t, "used"); } });
          items.push({ label: "↩ Back to Saved", onClick: function () { setTalentStage(am, t, ""); } });
        } else if (t.stage === "used") {
          items.push({ label: "↩ Back to Saved", onClick: function () { setTalentStage(am, t, ""); } });
          items.push({ label: "🔄 Move to In Progress", onClick: function () { setTalentStage(am, t, "inprogress"); } });
        } else {
          items.push({ label: "🔄 Move to In Progress", onClick: function () { setTalentStage(am, t, "inprogress"); } });
        }
        items.push({ label: "📝 Hire details (PayPal / Robux, start date, notes)", onClick: function () { openHireForm(am, t); } });
        items.push({ label: "↩ Unsave — back to the Talent pool", onClick: function () { unsaveTalent(am, t); } });
        items.push({ label: "🗑 Delete this person forever", danger: true, onClick: function () {
          uiConfirm("Delete " + (t.name || "this person") + " completely? Their card and spreadsheet row disappear for everyone — this can’t be undone.", function () { deleteTalentItem(amData(), t.id); renderAssetManager(); }, { title: "🗑 Delete person" });
        } });
      }
      items.push({ label: "👤 Posted by " + (t.by || "unknown"), onClick: function () {} });
      showContextMenu(e.clientX, e.clientY, items);
    });
    if (t.status === "rejected" && mode === "review") {
      card.appendChild(el('<div class="am-rejected-badge">Rejected</div>'));
      if (t.rejectReason) { const rr = el('<div class="am-reject-reason"></div>'); rr.textContent = "Why: " + t.rejectReason; card.appendChild(rr); }
    }
    const actions = el('<div class="am-talent-actions"></div>');
    // Good/Bad toggles live on BOTH pages — rating never moves the card, only saving does
    function ratingBtns() {
      [["good", "Good"], ["decent", "Decent"], ["bad", "Bad"]].forEach(function (o) {
        const on = tierOf(t) === o[0];
        const b = el('<button class="tier-btn tier-' + o[0] + (on ? " on" : "") + '" type="button" title="Mark ' + o[1] + ' (click again to clear)">' + o[1] + "</button>");
        b.onclick = function () { setTalentRating(am, t, on ? null : o[0]); };
        actions.appendChild(b);
      });
    }
    if (mode === "review") {
      // one click moves them to the ⭐ Saved tab and clears them out of review, so you keep moving
      const saveB = el('<button class="tier-btn tier-save" type="button">⭐ Save</button>');
      saveB.onclick = function () { saveTalent(am, t, ""); };
      actions.appendChild(saveB);
      const progB = el('<button class="tier-btn tier-prog" type="button" title="Save AND put them at the top of Saved as In Progress">🔄 Straight to In Progress</button>');
      progB.onclick = function () { saveTalent(am, t, "inprogress"); };
      actions.appendChild(progB);
      ratingBtns();
      const del = el('<button class="ghost-btn tier-del" type="button" title="Delete">🗑</button>');
      del.onclick = function () { deleteTalentItem(am, t.id); renderAssetManager(); };
      actions.appendChild(del);
    } else {
      ratingBtns();
      const un = el('<button class="ghost-btn" type="button" title="Done with them — back to the Talent pool">↩ Unsave</button>');
      un.onclick = function () { unsaveTalent(am, t); };
      actions.appendChild(un);
      const hireB = el('<button class="ghost-btn" type="button" title="PayPal / Robux, start date, notes">📝 Hire</button>');
      hireB.onclick = function () { openHireForm(am, t); };
      actions.appendChild(hireB);
      if (t.stage === "inprogress") {
        const doneB = el('<button class="am-done-btn" type="button">✔ Done — we used them</button>');
        doneB.onclick = function () { setTalentStage(am, t, "used"); };
        actions.appendChild(doneB);
      }
    }
    card.appendChild(actions);
    return card;
  }

  function renderAMTalent(am, body) {
    body.appendChild(el('<p class="hint" style="margin-top:0">Add a person (Discord, portfolio, skill, sample images — every field optional), then click <b>⭐ Save</b> — or <b>🔄 Straight to In Progress</b> if you’re contacting them right away. Either way they move to the <b>⭐ Saved</b> tab and clear out of here so you keep moving. Pricing is step 2 — right-click their card → ✏️ Edit details once you’ve talked numbers. Paste sample screenshots into the tray.</p>'));
    // keep what's being typed in a DRAFT (survives any background refresh, so nothing you type is ever lost)
    const draft = ui.amTalentDraft = ui.amTalentDraft || { name: "", url: "", skill: "", imgs: [] };
    const imgs = draft.imgs = draft.imgs || [];
    const tray = composeThumbs(function () { return imgs; });
    const comp = el('<div class="am-compose"></div>');
    const nameI = el('<input class="text-input" type="text" placeholder="Discord name" />'); nameI.value = draft.name || "";
    const urlI = el('<input class="text-input" type="text" placeholder="Portfolio link (click to open)" />'); urlI.value = draft.url || "";
    const skillI = el('<input class="text-input" type="text" placeholder="Skill (UI, map making, modeling, coding…)" />'); skillI.value = draft.skill || "";
    nameI.oninput = function () { draft.name = nameI.value; };
    urlI.oninput = function () { draft.url = urlI.value; };
    skillI.oninput = function () { draft.skill = skillI.value; };
    comp.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { const r = new FileReader(); r.onload = function (ev) { imgs.push(ev.target.result); tray.redraw(); }; r.readAsDataURL(items[i].getAsFile()); } } });
    const addBtn = el('<button class="primary-btn" type="button" style="margin-top:0">Add talent</button>');
    addBtn.onclick = function () {
      const name = nameI.value.trim();
      // every field is optional — just don't add a completely empty card
      if (!name && !urlI.value.trim() && !skillI.value.trim() && !imgs.length) return;
      const t = { id: uid(), name: name, url: urlI.value.trim(), price: "", skill: skillI.value.trim(), images: imgs.slice(), status: "pending", createdAt: Date.now(), _t: Date.now(), by: me.name, byColor: me.color };
      // amData() (not the render-time `am`) — a background refresh may have swapped the whole object,
      // and unshifting into an orphaned copy then saving it was another way fresh cards/pictures got lost
      const am2 = amData();
      am2.talent.unshift(t); logActivity("talent_added", "Added talent " + (name ? esc(name) : "(portfolio)"), { entity: "talent", entityId: t.id }); persistAM(am2);
      ui.amTalentDraft = { name: "", url: "", skill: "", imgs: [] }; // clear the draft only after it's safely saved
      toast("✅ Added " + (name || "talent"));
      renderAssetManager();
      t.images.forEach(function (src) { if (src.indexOf("data:") === 0) uploadAMImage(src).then(function (u) { swapAMImageURL(t.id, src, u); }); });
    };
    const fields = el('<div class="am-fields"></div>'); fields.appendChild(nameI); fields.appendChild(urlI); fields.appendChild(skillI);
    comp.appendChild(fields); comp.appendChild(tray.el);
    const r = el('<div class="am-compose-row"></div>'); r.appendChild(addBtn);
    // proof button: reads what's ACTUALLY in the database right now, straight from the server
    const verifyBtn = el('<button class="ghost-btn" type="button" style="margin-top:0">🔍 Check what’s saved</button>');
    verifyBtn.onclick = function () {
      verifyBtn.textContent = "⏳ Checking…"; verifyBtn.disabled = true;
      sb.from("app_settings").select("data").eq("id", 1).maybeSingle().then(function (res) {
        verifyBtn.textContent = "🔍 Check what’s saved"; verifyBtn.disabled = false;
        const tal = (res.data && res.data.data && res.data.data.assetManager && res.data.data.assetManager.talent) || [];
        const names = tal.map(function (t) { return "• " + (t.name || "(no name)") + (t.price ? " — " + t.price : ""); });
        uiAlert("✅ " + tal.length + " talent saved in the database right now:\n\n" + (names.length ? names.join("\n") : "(none yet)") + "\n\nThis is read straight from the server — if your people are listed here, they’re safely saved.");
      }, function () { verifyBtn.textContent = "🔍 Check what’s saved"; verifyBtn.disabled = false; uiAlert("Couldn’t check — looks like a connection issue. Try again."); });
    };
    r.appendChild(verifyBtn);
    comp.appendChild(r);
    body.appendChild(comp);

    // newest first, ALWAYS — so a just-added person sits at the top no matter what order the
    // arrays ended up in after a merge (belt to the merge fix's suspenders)
    const pending = am.talent.filter(function (t) { return t.status !== "approved"; })
      .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    const grid = el('<div class="am-grid am-grid-wide"></div>');
    if (!pending.length) grid.appendChild(el('<p class="hint">No talent to review yet.</p>'));
    pending.forEach(function (t) { grid.appendChild(buildTalentCard(am, t, "review")); });
    body.appendChild(grid);
  }

  function renderAMSaved(am, body) {
    body.appendChild(el('<p class="hint" style="margin-top:0">Right-click a card → <b>🔄 Move to In Progress</b> (they show first) or <b>📝 Hire details</b> (PayPal/Robux, start date, notes). When you’re done working with someone, hit <b>✔ Done</b> on their card and they file under <b>✅ People we actually used</b> at the bottom — so tried people never mix with the untried pile.</p>'));
    function newestFirst(a, b) { return (b.createdAt || 0) - (a.createdAt || 0); }
    const saved = am.talent.filter(function (t) { return t.status === "approved"; });
    if (!saved.length) { body.appendChild(el('<p class="hint">No saved contacts yet. Click ⭐ Save on people in the Talent tab to move them here.</p>')); return; }
    // pipeline sections: In Progress on top, the untried pile, then everyone we actually used
    [["inprogress", "🔄 In Progress"], ["", "⭐ Saved"], ["used", "✅ People we actually used"]].forEach(function (g) {
      const list = saved.filter(function (t) { return (t.stage || "") === g[0]; }).sort(newestFirst);
      if (!list.length && g[0] !== "") return; // In Progress / Used sections hide while empty
      body.appendChild(el('<div class="am-sec-head">' + g[1] + ' <span class="am-sec-count">' + list.length + "</span></div>"));
      const grid = el('<div class="am-grid am-grid-wide"></div>');
      if (!list.length) grid.appendChild(el('<p class="hint">Everyone here is In Progress or already used.</p>'));
      list.forEach(function (t) { grid.appendChild(buildTalentCard(am, t, "saved")); });
      body.appendChild(grid);
    });
  }

  /* ── 📊 SPREADSHEET — quote-comparison tables, one tab per project (UI Ball game, Baseball map…) ──
     Every ROW is a real talent profile: edit a cell here and the same person's card updates in
     🎨 Talent / ⭐ Saved too (it's the SAME record, not a copy). Adding a row creates a ⭐ Saved
     contact already assigned to this tab. Assignment lives on the person as t.sheet = tabId. */
  const SHEET_COLS = [
    ["name", "Discord username"],
    ["price", "Price range"],
    ["payment", "Payment method"],
    ["avail", "Availability"],
    ["note", "Notes"]
  ];
  function sheetById(am, id) { return (am.sheets || []).find(function (x) { return x && x.id === id; }); }
  // ── header-click sorting ──
  // price: first number in the text, with "k" = ×1000 ("$300-350"→300, "40k"→40000). No price → bottom.
  function sheetPriceScore(t) {
    const v = (sheetCellVal(t, "price") || "").toLowerCase().replace(/,/g, "");
    const k = v.match(/(\d+(?:\.\d+)?)\s*k\b/);
    if (k) return parseFloat(k[1]) * 1000;
    const n = v.match(/\d+(?:\.\d+)?/);
    return n ? parseFloat(n[0]) : Infinity;
  }
  // payment: 0 = the side you asked for first, 2 = unknown/blank (always sinks)
  function sheetPayScore(t, first) {
    const v = (sheetCellVal(t, "payment") || "").toLowerCase();
    if (v.indexOf("paypal") >= 0) return first === "paypal" ? 0 : 1;
    if (v.indexOf("robux") >= 0) return first === "robux" ? 0 : 1;
    return 2;
  }
  // availability: today/asap → 0, tomorrow → 1, "7/12"-style dates in order, "later" and blanks sink
  function sheetAvailScore(t) {
    const v = (sheetCellVal(t, "avail") || "").toLowerCase();
    if (!v) return 9000;
    if (/today|asap|now|right away|immediately/.test(v)) return 0;
    if (/tomorrow/.test(v)) return 1;
    const m = v.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
    if (m) return parseInt(m[1], 10) * 100 + parseInt(m[2], 10);
    if (/later/.test(v)) return 8000;
    return 7000;
  }
  // what a cell SHOWS: every column falls back to what the 📝 Hire form already knows, so someone
  // whose numbers were typed into the hire pop-up never looks blank on the spreadsheet
  function sheetCellVal(t, key) {
    const h = t.hire || {};
    if (key === "price") return t.price || (h.amount ? String(h.amount) : "");
    if (key === "payment") {
      if (t.payment) return t.payment;
      const pay = h.pay === "robux" ? "Robux" : h.pay === "paypal" ? "PayPal" : "";
      return [pay, h.contact].filter(Boolean).join(" · ");
    }
    if (key === "avail") return t.avail || (h.start ? (h.start === "later" ? "starts later" : "starts " + h.start) : "");
    if (key === "note") return t.note || h.notes || "";
    return t[key] || "";
  }
  // put a person on a tab (or take them off with sheetId = null) — live lookup + _t so it merges safely
  function assignSheet(t, sheetId) {
    const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
    lt.sheet = sheetId || null; lt._t = Date.now();
    persistAM(am2);
    toast(sheetId ? "📊 Added to " + ((sheetById(am2, sheetId) || {}).name || "the tab") : "Taken off the tab (their card is still saved)");
    if (ui.view === "assets") renderAssetManager();
  }
  // the picker behind right-click → 📊 Spreadsheet tab… (on Talent/Saved cards and sheet rows)
  function openSheetPicker(am, t) {
    const am2 = amData();
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>📊 Spreadsheet tab for ' + esc(t.name || "this person") + "</strong></div>"));
    card.appendChild(el('<p class="prompt-label">Pick which project’s spreadsheet they belong on. Their card stays in Talent / ⭐ Saved either way.</p>'));
    const wrap = el('<div class="hire-dates"></div>');
    (am2.sheets || []).forEach(function (sh) {
      const c = el('<button type="button" class="hire-chip' + (t.sheet === sh.id ? " on" : "") + '">📄 ' + esc(sh.name || "(untitled)") + "</button>");
      c.onclick = function () { close(); assignSheet(t, t.sheet === sh.id ? null : sh.id); };
      wrap.appendChild(c);
    });
    const nb = el('<button type="button" class="hire-chip">＋ New tab…</button>');
    nb.onclick = function () {
      close();
      uiPrompt({ title: "📊 New spreadsheet tab", label: "Project name — e.g. UI Ball game, Baseball map, FPS guns", okLabel: "Create" }, function (v) {
        v = String(v || "").trim(); if (!v) return;
        const am3 = amData();
        const sh = { id: uid(), name: v, at: Date.now(), _t: Date.now(), by: me.name };
        am3.sheets.push(sh); persistAM(am3);
        assignSheet(t, sh.id);
      });
    };
    wrap.appendChild(nb);
    card.appendChild(wrap);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    cancel.onclick = function () { close(); };
    actions.appendChild(cancel);
    card.appendChild(actions);
    const close = openModal(card);
  }
  // one spreadsheet row = one person. Click a cell to edit it in place; Enter (or clicking away) saves.
  function buildSheetRow(am, sh, t) {
    const tr = el('<tr class="am-sheet-row"></tr>');
    SHEET_COLS.forEach(function (c) {
      const key = c[0];
      const td = el('<td class="am-sheet-cell" title="Click to edit"></td>');
      const v = sheetCellVal(t, key);
      const span = el('<span class="' + (v ? "am-sheet-val" : "am-sheet-empty") + '"></span>');
      span.textContent = v || "—";
      td.appendChild(span);
      if (key === "name") {
        if (tierOf(t)) td.appendChild(el('<span class="tier-badge tier-' + tierOf(t) + '">' + tierWord(tierOf(t)) + "</span>"));
        if (t.stage === "inprogress") td.appendChild(el('<span class="am-stage-badge stage-prog">🔄</span>'));
        else if (t.stage === "used") td.appendChild(el('<span class="am-stage-badge stage-used">✅</span>'));
      }
      function startEdit() {
        if (td.querySelector("input, textarea")) return; // already editing
        td.innerHTML = "";
        const inp = key === "note" ? el('<textarea class="am-sheet-inp"></textarea>') : el('<input class="am-sheet-inp" type="text" />');
        inp.value = sheetCellVal(t, key);
        td.appendChild(inp); inp.focus();
        let done = false;
        function commit() {
          if (done) return; done = true;
          const val = inp.value.trim();
          // live lookup at save time — a background refresh may have swapped the arrays under us
          const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === t.id; }) || t;
          // compare against what the cell DISPLAYED (incl. hire-form fallback), so clicking in and
          // out of a cell doesn't silently copy the fallback text into the person's record
          if (sheetCellVal(lt, key) !== val) { lt[key] = val; lt._t = Date.now(); persistAM(am2); }
          renderAssetManager();
        }
        inp.onblur = commit;
        inp.onkeydown = function (ev) {
          if (ev.key === "Enter" && key !== "note") { ev.preventDefault(); commit(); }
          if (ev.key === "Escape") { done = true; renderAssetManager(); }
        };
      }
      // LEFT-CLICK anywhere on the row = teleport to the person's card (pictures, link, buttons — the
      // works), with the search-style glow. Editing moved to RIGHT-CLICK (user's call: a row should
      // take you to the person, not trap you in an edit box).
      td.onclick = function () {
        if (td.querySelector("input, textarea")) return; // mid-edit clicks stay in the editor
        ui.amHighlight = t.id;
        ui.amTab = t.status === "approved" ? "saved" : "talent";
        renderAssetManager();
      };
      td.title = "Click → their card · right-click → edit " + c[1].toLowerCase();
      td.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: "✏️ Edit " + c[1].toLowerCase(), onClick: startEdit },
          { label: "🔎 Open their card (" + (t.status === "approved" ? "⭐ Saved" : "🎨 Talent") + ")", onClick: function () { ui.amHighlight = t.id; ui.amTab = t.status === "approved" ? "saved" : "talent"; renderAssetManager(); } },
          { label: "📊 Move to another tab…", onClick: function () { openSheetPicker(am, t); } },
          { label: "✕ Take off this tab (card stays)", danger: true, onClick: function () { assignSheet(t, null); } }
        ]);
      });
      tr.appendChild(td);
    });
    const xtd = el('<td class="am-sheet-xcol"></td>');
    const x = el('<button class="am-sheet-x" type="button" title="Take off this tab (their card stays in Talent/Saved)">✕</button>');
    x.onclick = function () { assignSheet(t, null); };
    xtd.appendChild(x); tr.appendChild(xtd);
    return tr;
  }
  // fuzzy name match for the add-row: catches a one-letter typo or a forgotten _ / . / space,
  // so "aejer" vs "aejer_" ASKS "same person?" instead of silently making a duplicate
  function levDist(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 99;
    const m = [];
    for (let i = 0; i <= a.length; i++) m[i] = [i];
    for (let j = 0; j <= b.length; j++) m[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return m[a.length][b.length];
  }
  function closestTalentName(talent, name) {
    const q = name.trim().toLowerCase(), qs = q.replace(/[^a-z0-9]/g, "");
    let best = null, bestD = 99;
    (talent || []).forEach(function (x) {
      if (!x || !x.name) return;
      const n = x.name.trim().toLowerCase();
      if (!n || n === q) return; // exact matches are auto-linked before this runs
      const ns = n.replace(/[^a-z0-9]/g, "");
      const d = (qs && qs === ns) ? 0 : levDist(q, n); // same letters, only _ . - differ → treat as identical
      if (d < bestD) { bestD = d; best = x; }
    });
    return bestD <= (q.length >= 8 ? 2 : 1) ? best : null; // longer names get a little more typo room
  }
  // the always-there bottom row: type a person straight into the sheet → becomes a real ⭐ Saved contact
  function buildSheetComposeRow(am, sh) {
    const d = ui.amSheetDraft = ui.amSheetDraft || {};
    const tr = el('<tr class="am-sheet-newrow"></tr>');
    const inps = {};
    SHEET_COLS.forEach(function (c) {
      const td = el("<td></td>");
      const inp = el('<input class="am-sheet-inp" type="text" />');
      inp.placeholder = c[1];
      inp.value = d[c[0]] || "";
      inp.oninput = function () { d[c[0]] = inp.value; };
      inps[c[0]] = inp; td.appendChild(inp); tr.appendChild(td);
    });
    const td = el('<td class="am-sheet-xcol"></td>');
    const btn = el('<button class="primary-btn am-sheet-addbtn" type="button">＋ Add</button>');
    btn.onclick = function () {
      const name = inps.name.value.trim();
      if (!name && !inps.price.value.trim() && !inps.note.value.trim()) return;
      // link the typed fields onto a person who's ALREADY on file (nothing they had is lost)
      function linkExisting(person) {
        const am2 = amData(); const lt = (am2.talent || []).find(function (x) { return x.id === person.id; }) || person;
        if (inps.price.value.trim()) lt.price = inps.price.value.trim();
        if (inps.payment.value.trim()) lt.payment = inps.payment.value.trim();
        if (inps.avail.value.trim()) lt.avail = inps.avail.value.trim();
        if (inps.note.value.trim()) lt.note = inps.note.value.trim();
        lt.sheet = sh.id; lt._t = Date.now();
        persistAM(am2);
        ui.amSheetDraft = {};
        toast("🔗 Linked to " + (lt.name || "their") + "’s existing card — no duplicate made");
        renderAssetManager();
      }
      function createNew() {
        const am2 = amData();
        const t = { id: uid(), name: name, url: "", price: inps.price.value.trim(), skill: "", payment: inps.payment.value.trim(), avail: inps.avail.value.trim(), note: inps.note.value.trim(), images: [], status: "approved", stage: null, sheet: sh.id, createdAt: Date.now(), _t: Date.now(), by: me.name, byColor: me.color };
        am2.talent.unshift(t);
        logActivity("talent_added", "Added " + (name ? esc(name) : "a row") + " via the 📊 Spreadsheet", { entity: "talent", entityId: t.id });
        persistAM(am2);
        ui.amSheetDraft = {};
        toast("✅ Added " + (name || "them") + " — they’re on this sheet AND in ⭐ Saved");
        renderAssetManager();
      }
      const am2 = amData();
      // typed a Discord name we ALREADY have? Link to that person instead of making a blank duplicate —
      // whatever you typed fills in, everything they already had (hire details, rating, pics) is kept.
      const existing = name && (am2.talent || []).find(function (x) { return x && (x.name || "").trim().toLowerCase() === name.toLowerCase(); });
      if (existing) { linkExisting(existing); return; }
      // not exact, but CLOSE to someone (one letter off, forgot the _ )? Ask instead of guessing.
      const near = name && closestTalentName(am2.talent, name);
      if (near) {
        uiConfirm("“" + name + "” looks a lot like “" + (near.name || "") + "”, who’s already on file. Same person? (Yes = use their existing card; No = it’s a coincidence, make a new person.)", function () { linkExisting(near); },
          { title: "🤔 Same person?", okLabel: "Yes — same person", cancelLabel: "No — someone new", onCancel: createNew });
        return;
      }
      createNew();
    };
    td.appendChild(btn); tr.appendChild(td);
    return tr;
  }
  function renderAMSheet(am, body) {
    body.appendChild(el('<p class="hint" style="margin-top:0">One tab per project you’re collecting quotes for. Every row IS the person’s real profile — edit a cell here and their card in 🎨 Talent / ⭐ Saved updates too. Pull people in by right-clicking their card → <b>📊 Spreadsheet tab…</b>, or type a new person into the bottom row (they become a ⭐ Saved contact automatically). <b>Click a row → jump to the person’s card</b> (pictures, link, everything); <b>right-click a cell → edit it</b> or move/remove them; right-click a tab to rename it.</p>'));
    am.sheets = am.sheets || [];
    const bar = el('<div class="am-sheet-tabs"></div>');
    am.sheets.forEach(function (sh) {
      const chip = el('<button type="button" class="am-sheet-chip' + ((ui.amSheetId || (am.sheets[0] || {}).id) === sh.id ? " on" : "") + '"></button>');
      chip.textContent = "📄 " + (sh.name || "(untitled)");
      chip.onclick = function () { ui.amSheetId = sh.id; renderAssetManager(); };
      chip.addEventListener("contextmenu", function (e) {
        e.preventDefault(); e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: "✏️ Rename tab", onClick: function () {
            uiPrompt({ title: "✏️ Rename tab", value: sh.name || "", okLabel: "Save" }, function (v) {
              v = String(v || "").trim(); if (!v) return;
              const am2 = amData(); const ls = sheetById(am2, sh.id) || sh;
              ls.name = v; ls._t = Date.now(); persistAM(am2); renderAssetManager();
            });
          } },
          { label: "🗓 Set timeframe (shows next to the name)", onClick: function () {
            uiPrompt({ title: "🗓 Timeframe for " + (sh.name || "this tab"), label: "e.g. July, this month, until the update ships", value: sh.time || "", okLabel: "Save" }, function (v) {
              const am2 = amData(); const ls = sheetById(am2, sh.id) || sh;
              ls.time = String(v || "").trim(); ls._t = Date.now(); persistAM(am2); renderAssetManager();
            });
          } },
          { label: "🗑 Delete tab (people on it stay saved)", danger: true, onClick: function () {
            uiConfirm("Delete “" + (sh.name || "this tab") + "”? The people on it are NOT deleted — they stay in Talent / ⭐ Saved, just taken off the tab.", function () { deleteSheet(amData(), sh.id); renderAssetManager(); }, { title: "🗑 Delete spreadsheet tab" });
          } }
        ]);
      });
      bar.appendChild(chip);
    });
    const add = el('<button type="button" class="am-sheet-chip am-sheet-add">＋ New tab</button>');
    add.onclick = function () {
      uiPrompt({ title: "📊 New spreadsheet tab", label: "Project name — e.g. UI Ball game, Baseball map, FPS guns", okLabel: "Create" }, function (v) {
        v = String(v || "").trim(); if (!v) return;
        const am2 = amData();
        const sh = { id: uid(), name: v, at: Date.now(), _t: Date.now(), by: me.name };
        am2.sheets.push(sh); ui.amSheetId = sh.id;
        logActivity("sheet_added", "Made a 📊 spreadsheet tab: " + esc(v), { entity: "talent", entityId: sh.id });
        persistAM(am2); renderAssetManager();
      });
    };
    bar.appendChild(add);
    body.appendChild(bar);
    if (!am.sheets.length) { body.appendChild(el('<p class="hint">No tabs yet — click <b>＋ New tab</b> and make one per project (UI Ball game, Baseball map, FPS guns…).</p>')); return; }
    const sh = sheetById(am, ui.amSheetId) || am.sheets[0];
    ui.amSheetId = sh.id;
    const rows = (am.talent || []).filter(function (t) { return t && t.sheet === sh.id; });
    const head = el('<div class="am-sheet-head"></div>');
    head.appendChild(el("<strong>" + esc(sh.name || "") + "</strong>"));
    if (sh.time) head.appendChild(el('<span class="am-sheet-time">🗓 ' + esc(sh.time) + "</span>"));
    head.appendChild(el('<span class="am-sec-count">' + rows.length + (rows.length === 1 ? " person" : " people") + "</span>"));
    body.appendChild(head);
    const wrap = el('<div class="am-sheet-wrap"></div>');
    const table = el('<table class="am-sheet-table"></table>');
    // clickable headers = stackable sorts (e.g. Payment + Price = PayPal people first, cheapest within)
    const srt = ui.amSheetSort = ui.amSheetSort || { pay: null, price: false, avail: false };
    const thr = el("<tr></tr>");
    SHEET_COLS.forEach(function (c) {
      const key = c[0];
      const sortable = key === "price" || key === "payment" || key === "avail";
      const th = el("<th" + (sortable ? ' class="am-sheet-sortth"' : "") + ">" + c[1] + "</th>");
      if (sortable) {
        let badge = "";
        if (key === "price" && srt.price) badge = "↑ cheapest";
        if (key === "payment" && srt.pay) badge = srt.pay === "paypal" ? "💳 PayPal first" : "💎 Robux first";
        if (key === "avail" && srt.avail) badge = "⚡ soonest";
        if (badge) { th.classList.add("on"); th.appendChild(el('<span class="am-sheet-sortbadge">· ' + badge + "</span>")); }
        th.title = key === "payment" ? "Click: 💳 PayPal first → 💎 Robux first → off. Combines with the other sorts." : "Click to sort (click again to turn off). Combines with the other sorts.";
        th.onclick = function () {
          if (key === "price") srt.price = !srt.price;
          else if (key === "avail") srt.avail = !srt.avail;
          else srt.pay = srt.pay === "paypal" ? "robux" : srt.pay === "robux" ? null : "paypal";
          renderAssetManager();
        };
      }
      thr.appendChild(th);
    });
    thr.appendChild(el('<th class="am-sheet-xcol"></th>'));
    table.appendChild(thr);
    if (srt.pay || srt.price || srt.avail) {
      rows.sort(function (a, b) {
        if (srt.pay) { const d = sheetPayScore(a, srt.pay) - sheetPayScore(b, srt.pay); if (d) return d; }
        if (srt.price) { const d = sheetPriceScore(a) - sheetPriceScore(b); if (d) return d; }
        if (srt.avail) { const d = sheetAvailScore(a) - sheetAvailScore(b); if (d) return d; }
        return 0;
      });
    }
    rows.forEach(function (t) { table.appendChild(buildSheetRow(am, sh, t)); });
    table.appendChild(buildSheetComposeRow(am, sh));
    wrap.appendChild(table);
    body.appendChild(wrap);
    if (!rows.length) body.appendChild(el('<p class="hint" style="margin-top:10px">Nothing on this sheet yet — right-click someone’s card in 🎨 Talent or ⭐ Saved → <b>📊 Spreadsheet tab…</b>, or fill the bottom row above.</p>'));
  }

  function renderAssetManager() {
    $("#view-title").textContent = "🗃️ Asset Manager";
    const c = $("#view-container");
    c.innerHTML = "";
    const am = amData();
    ui.amTab = ui.amTab || "talent";
    const seg = el('<div class="am-seg"></div>');
    // "Post an Ad" is HIDDEN for now (user's call, Jul 10 — focusing on talent + spreadsheet).
    // All the ads code still works; put ["ads", "📌 Post an Ad"] back in this list to bring it back.
    [["talent", "🎨 Talent"], ["saved", "⭐ Saved"], ["sheet", "📊 Spreadsheet"]].forEach(function (o) {
      const b = el('<button type="button" class="am-seg-btn' + (ui.amTab === o[0] ? " on" : "") + '">' + o[1] + "</button>");
      b.onclick = function () { ui.amTab = o[0]; renderAssetManager(); };
      seg.appendChild(b);
    });
    // 🔎 find a person fast: type a discord name (or skill/price), click the match → jumps to their card
    // on whichever page it lives (Talent review or ⭐ Saved) and glows it for a moment
    const searchWrap = el('<div class="am-search"></div>');
    const sInp = el('<input class="text-input am-search-input" type="text" placeholder="🔎 Search discord name…" />');
    sInp.value = ui.amSearch || "";
    const drop = el('<div class="am-search-drop hidden"></div>');
    function drawMatches() {
      ui.amSearch = sInp.value;
      const q = (sInp.value || "").trim().toLowerCase();
      drop.innerHTML = "";
      if (!q) { drop.classList.add("hidden"); return; }
      const matches = (am.talent || []).filter(function (t) {
        return ((t.name || "") + " " + (t.skill || "") + " " + (t.price || "")).toLowerCase().indexOf(q) >= 0;
      }).slice(0, 8);
      if (!matches.length) { drop.appendChild(el('<div class="am-search-none">No one found for “' + esc(q) + '”</div>')); drop.classList.remove("hidden"); return; }
      matches.forEach(function (t) {
        const saved = t.status === "approved";
        const row = el('<div class="am-search-row"></div>');
        const main = el('<button type="button" class="am-search-main"><b>' + esc(t.name || "(no name)") + "</b>" + (t.skill ? ' <span class="am-search-skill">🛠 ' + esc(t.skill) + "</span>" : "") + ' <span class="am-search-where">' + (saved ? "⭐ Saved" : "🎨 Talent") + "</span></button>");
        main.onclick = function () {
          ui.amSearch = "";
          ui.amHighlight = t.id;
          ui.amTab = saved ? "saved" : "talent";
          renderAssetManager();
        };
        // ✏️ straight to the edit pop-up — search a name, click the pencil, change the price. Done.
        const editB = el('<button type="button" class="am-search-editbtn" title="Edit details (price, skill, link…)">✏️</button>');
        editB.onclick = function (e) {
          e.stopPropagation();
          drop.classList.add("hidden");
          openTalentEdit(am, t);
        };
        row.appendChild(main); row.appendChild(editB);
        drop.appendChild(row);
      });
      drop.classList.remove("hidden");
    }
    sInp.oninput = drawMatches;
    searchWrap.appendChild(sInp); searchWrap.appendChild(drop);
    seg.appendChild(searchWrap);
    c.appendChild(seg);
    const body = el('<div class="am-view"></div>');
    if (ui.amTab === "talent") renderAMTalent(am, body);
    else if (ui.amTab === "saved") renderAMSaved(am, body);
    else if (ui.amTab === "sheet") renderAMSheet(am, body);
    else renderAMAds(am, body);
    c.appendChild(body);
    // arriving from a search click: scroll to the person's card and glow it briefly
    if (ui.amHighlight) {
      const targetId = ui.amHighlight; ui.amHighlight = null;
      setTimeout(function () {
        const tc = document.querySelector('[data-amid="' + targetId + '"]');
        if (tc) { tc.scrollIntoView({ behavior: "smooth", block: "center" }); tc.classList.add("am-hl"); setTimeout(function () { tc.classList.remove("am-hl"); }, 3500); }
      }, 60);
    }
  }

  /* =====================================================================
     ACQUIRE GAME — post a game screenshot, then track who to contact
     (game owner Discord, or head mod / coder as backups)
     ===================================================================== */
  const ACQ_ROLES = ["Game Owner", "Head Mod", "Coder", "Game Discord", "Other"]; // Twitter / X removed Jul 11 (user's call; old contacts saved with it still display fine)
  function acqData() { DB.settings.acquire = DB.settings.acquire || []; return DB.settings.acquire; }
  // shared scratchpad for the game hunt (📝 Notes sub-tab) — one text blob, newest edit wins,
  // protected by the general unsaved-edit guard like every other plain settings key
  function acqNotesData() { DB.settings.acqNotes = DB.settings.acqNotes || { text: "", _t: 0 }; return DB.settings.acqNotes; }
  // free-text note pinned to ONE game card ("couldn't find the person — no discord, no socials")
  function editAcqMemo(g) {
    uiPrompt({ title: "🗒 Notes on this game", label: "e.g. couldn’t find the owner — no discord, no socials, nothing", multiline: true, value: g.memo || "", okLabel: "Save note" }, function (v) {
      const lg = acqData().find(function (x) { return x.id === g.id; }) || g; // live lookup
      lg.memo = String(v || "").trim(); lg.memoBy = lg.memo ? me.name : null; lg._t = Date.now();
      persistAcq(); renderAcquire();
      toast(lg.memo ? "🗒 Note saved" : "🗒 Note removed");
    });
  }
  function persistAcq() { Store.save(DB); }
  function uploadAcqImages(obj) {
    (obj.images || []).forEach(function (src, i) {
      if (typeof src === "string" && src.indexOf("data:") === 0) {
        uploadAMImage(src).then(function (u) { obj.images[i] = u; persistAcq(); if (ui.view === "acquire") renderAcquire(); }).catch(function (e) { console.error("acquire image upload failed", e); });
      }
    });
  }
  // paste JUST a Roblox game link → the game's own thumbnail + name fill in automatically.
  // Browsers can't call Roblox's APIs directly (CORS), so our little /api/game-thumb helper on
  // Vercel does the lookup. Any failure is silent — the card simply keeps the link.
  function robloxPlaceId(link) {
    const m = String(link || "").match(/roblox\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?games\/(\d+)/i);
    return m ? m[1] : null;
  }
  function autoThumbAcq(gameId) {
    const g = acqData().find(function (x) { return x.id === gameId; });
    const pid = g && robloxPlaceId(g.link);
    if (!pid) return;
    fetch("/api/game-thumb?placeId=" + pid).then(function (r) { return r.json(); }).then(function (d) {
      if (!d) return;
      const lg = acqData().find(function (x) { return x.id === gameId; }); // live lookup after the wait
      if (!lg) return;
      lg.images = lg.images || [];
      let changed = false;
      if (d.image && !lg.images.length) { lg.images.push(d.image); changed = true; } // never bury a pasted picture
      if (d.name && !lg.note) { lg.note = d.name; changed = true; }
      if (changed) { lg._t = Date.now(); persistAcq(); if (ui.view === "acquire") renderAcquire(); toast("🖼 Grabbed the game’s thumbnail + name"); }
    }).catch(function () {});
  }
  function buildAcqCard(g) {
    const card = el('<div class="am-card"></div>');
    card.style.background = amTint(g.byColor);
    // 🙋 who's on it — names pop on top, urgent-task style
    if ((g.takers || []).length) {
      const tags = el('<div class="urgent-tags acq-takers"></div>');
      g.takers.forEach(function (nm) { tags.appendChild(el('<span class="urgent-tag" style="background:' + userColorByName(nm) + '">🙋 ' + esc(nm) + " is on it</span>")); });
      card.appendChild(tags);
    }
    if (g.note) { const t = el('<div class="am-card-text"></div>'); t.textContent = g.note; card.appendChild(t); }
    // 🎮 straight-to-the-game button (portfolioHref fixes missing https:// and refuses non-links)
    const _href = portfolioHref(g.link);
    if (_href) {
      const play = el('<a class="acq-play" target="_blank" rel="noopener">🎮 Open the game ↗</a>');
      play.href = _href;
      card.appendChild(play);
    } else if (g.link) {
      const lt = el('<div class="am-card-text"></div>'); lt.textContent = "🔗 " + g.link; card.appendChild(lt);
    }
    // game screenshots
    g.images = g.images || [];
    const shots = el('<div class="acq-shots"></div>');
    g.images.forEach(function (src, idx) {
      const w = el('<div class="am-zone-img"></div>');
      const im = el('<img src="' + esc(src) + '" />'); im.onclick = function (e) { e.stopPropagation(); openLightbox(src); };
      w.appendChild(im);
      const rm = el('<button class="am-img-rm" type="button" title="Remove">✕</button>');
      rm.onclick = function (e) { e.stopPropagation(); g.images.splice(idx, 1); persistAcq(); renderAcquire(); };
      w.appendChild(rm); shots.appendChild(w);
    });
    // no big "click or paste" tile — click the card and Ctrl+V (or drag a picture on). Clean post-its.
    if (g.images.length) card.appendChild(shots);
    enableAcqImages(card, g);
    // contacts
    g.contacts = g.contacts || [];
    const list = el('<div class="acq-contacts"></div>');
    if (!g.contacts.length) list.appendChild(el('<div class="acq-empty">No contacts yet — add the game owner’s Discord (or a head mod / coder).</div>'));
    g.contacts.forEach(function (ct) {
      const row = el('<div class="acq-contact"></div>');
      row.appendChild(el('<span class="acq-role">' + esc(ct.role || "Contact") + "</span>"));
      // handles that are real links (discord.gg/…, twitter.com/…, any URL) open in a new tab
      const h = el('<span class="acq-handle"></span>');
      const hh = portfolioHref(ct.handle);
      if (hh) { const a = el('<a target="_blank" rel="noopener"></a>'); a.href = hh; a.textContent = ct.handle; h.appendChild(a); }
      else h.textContent = ct.handle || "(no handle)";
      row.appendChild(h);
      const rm = el('<button class="acq-rm" type="button" title="Remove">✕</button>');
      rm.onclick = function () { const lg = acqData().find(function (x) { return x.id === g.id; }) || g; lg.contacts = (lg.contacts || []).filter(function (x) { return x.id !== ct.id; }); lg._t = Date.now(); persistAcq(); renderAcquire(); };
      row.appendChild(rm);
      // right-click THE PERSON'S row → who added them (the card-level menu only knows who posted the game)
      row.title = ct.by ? "Added by " + ct.by : "";
      row.addEventListener("contextmenu", function (e) {
        e.preventDefault(); e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: "👤 " + (ct.by ? "Added by " + ct.by : "Added before we tracked who (unknown)"), onClick: function () {} },
          { label: "✕ Remove this contact", danger: true, onClick: function () { rm.onclick(); } }
        ]);
      });
      list.appendChild(row);
    });
    card.appendChild(list);
    // add-contact form
    const form = el('<div class="acq-form"></div>');
    const sel = el('<select class="ui-select acq-select"></select>');
    ACQ_ROLES.forEach(function (r) { const o = el("<option></option>"); o.value = r; o.textContent = r; sel.appendChild(o); });
    // picking "Other" reveals a box to type ANY role (Investor, Builder, their friend…)
    const roleI = el('<input class="text-input acq-input" type="text" placeholder="What role? (e.g. Investor, Builder…)" style="display:none" />');
    sel.onchange = function () { roleI.style.display = sel.value === "Other" ? "" : "none"; if (sel.value === "Other") roleI.focus(); };
    const inp = el('<input class="text-input acq-input" type="text" placeholder="Discord handle / link" />');
    const add = el('<button class="primary-btn" type="button" style="margin-top:0">Add</button>');
    add.onclick = function () {
      const h = inp.value.trim(); if (!h) return;
      const role = sel.value === "Other" ? (roleI.value.trim() || "Other") : sel.value;
      const lg = acqData().find(function (x) { return x.id === g.id; }) || g; // live lookup
      lg.contacts = lg.contacts || [];
      lg.contacts.push({ id: uid(), role: role, handle: h, by: me.name }); // remember WHO found this person
      lg._t = Date.now();
      persistAcq(); renderAcquire();
    };
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); add.click(); } });
    form.appendChild(sel); form.appendChild(roleI); form.appendChild(inp); form.appendChild(add);
    card.appendChild(form);
    // 🗒 the card's note ("couldn't find the person — no discord, no socials") — click to edit
    if (g.memo) {
      const m = el('<div class="acq-memo" title="Click to edit this note"></div>');
      m.textContent = "🗒 " + g.memo;
      m.onclick = function () { editAcqMemo(g); };
      card.appendChild(m);
    }
    // footer: 🙋 claim it (producers + admins) and add the game link if it's missing
    const foot = el('<div class="acq-foot"></div>');
    if (isNoteTaker() || isAdmin()) {
      const mine = (g.takers || []).indexOf(me.name) >= 0;
      const take = el('<button type="button" class="acq-take' + (mine ? " on" : "") + '">' + (mine ? "✓ I’m on it — tap to step off" : "🙋 I’m doing this") + "</button>");
      take.onclick = function () {
        const lg = acqData().find(function (x) { return x.id === g.id; }) || g; // live lookup — never a stale card copy
        lg.takers = lg.takers || [];
        const i = lg.takers.indexOf(me.name);
        if (i >= 0) lg.takers.splice(i, 1);
        else { lg.takers.push(me.name); logActivity("acquire_taken", "🙋 Is grabbing a game" + (lg.note ? ": " + (lg.note.length > 30 ? lg.note.slice(0, 30) + "…" : lg.note) : ""), { entity: "acquire", entityId: lg.id }); }
        lg._t = Date.now();
        persistAcq(); renderAcquire();
        toast(i >= 0 ? "Stepped off" : "🙋 It’s yours — your name is on the card");
      };
      foot.appendChild(take);
    }
    if (!g.memo) {
      const nb = el('<button type="button" class="ghost-btn">🗒 Note</button>');
      nb.onclick = function () { editAcqMemo(g); };
      foot.appendChild(nb);
    }
    if (!g.link) {
      const lb = el('<button type="button" class="ghost-btn acq-addlink">🔗 Add game link</button>');
      lb.onclick = function () {
        uiPrompt({ title: "🔗 Game link", label: "Paste the game’s URL — the card gets a “🎮 Open the game” button (Roblox links also pull in the thumbnail + name)", okLabel: "Save" }, function (v) {
          const lg = acqData().find(function (x) { return x.id === g.id; }) || g;
          lg.link = String(v || "").trim(); lg.linkBy = lg.link ? me.name : null; lg._t = Date.now();
          persistAcq(); renderAcquire();
          autoThumbAcq(lg.id);
        });
      };
      foot.appendChild(lb);
    }
    if (foot.children.length) card.appendChild(foot);
    // right-click → who posted + delete
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: g.memo ? "🗒 Edit the note" : "🗒 Add a note", onClick: function () { editAcqMemo(g); } },
        { label: "📎 Add a screenshot (or just paste onto the card)", onClick: function () { pickImage(function (d) { const lg = acqData().find(function (x) { return x.id === g.id; }) || g; lg.images = lg.images || []; lg.images.push(d); lg._t = Date.now(); persistAcq(); renderAcquire(); uploadAcqImages(lg); }); } },
        { label: "👤 Posted by " + (g.by || "unknown"), onClick: function () {} }
      ].concat(g.link && g.linkBy ? [{ label: "🔗 Link added by " + g.linkBy, onClick: function () {} }] : [])
       .concat(g.memo && g.memoBy ? [{ label: "🗒 Note written by " + g.memoBy, onClick: function () {} }] : [])
       .concat([
        { label: "🗑 Delete", danger: true, onClick: function () { delTomb("acquire", g.id); DB.settings.acquire = acqData().filter(function (x) { return x.id !== g.id; }); persistAcq(); renderAcquire(); } }
      ]));
    });
    return card;
  }
  // paste / click images straight onto an acquire card
  function enableAcqImages(card, g) {
    card.setAttribute("tabindex", "0");
    function sink(d) { g.images = g.images || []; const i = g.images.length; g.images.push(d); renderAcquire(); uploadAMImage(d).then(function (u) { g.images[i] = u; persistAcq(); if (ui.view === "acquire") renderAcquire(); }); }
    card.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { sink(ev.target.result); }; r.readAsDataURL(items[i].getAsFile()); return; } } });
    card.addEventListener("dragover", function (e) { e.preventDefault(); card.classList.add("am-card-drag"); });
    card.addEventListener("dragleave", function (e) { if (!card.contains(e.relatedTarget)) card.classList.remove("am-card-drag"); });
    card.addEventListener("drop", function (e) { e.preventDefault(); card.classList.remove("am-card-drag"); imageFromDrop(e, function (d) { sink(d); }); });
  }
  function renderAcquire() {
    $("#view-title").textContent = "🎯 Acquire Game";
    const c = $("#view-container"); c.innerHTML = "";
    // sub-tabs: the game cards, and a shared 📝 Notes scratchpad for the hunt in general
    ui.acqTab = ui.acqTab || "games";
    const seg = el('<div class="am-seg" style="margin-bottom:14px"></div>');
    [["games", "🎯 Games"], ["notes", "📝 Notes"]].forEach(function (o) {
      const b = el('<button type="button" class="am-seg-btn' + (ui.acqTab === o[0] ? " on" : "") + '">' + o[1] + "</button>");
      b.onclick = function () { ui.acqTab = o[0]; renderAcquire(); };
      seg.appendChild(b);
    });
    c.appendChild(seg);
    if (ui.acqTab === "notes") {
      c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">The team’s scratchpad for the game hunt — leads, who said what, prices discussed, what to try next. It saves by itself when you click away, and everyone sees the same notes.</p>'));
      const n = acqNotesData();
      const wrap = el('<div class="acq-gnotes"></div>');
      const ta = el('<textarea class="text-input acq-gnotes-ta" placeholder="Write anything — leads, owners we contacted, what worked…"></textarea>');
      ta.value = n.text || "";
      ta.onblur = function () {
        const live = acqNotesData();
        if ((live.text || "") === ta.value) return;
        live.text = ta.value; live._t = Date.now(); live.by = me.name;
        Store.save(DB);
        toast("📝 Notes saved");
      };
      wrap.appendChild(ta);
      if (n.by) wrap.appendChild(el('<div class="acq-gnotes-meta">Last edit: ' + esc(n.by) + "</div>"));
      c.appendChild(wrap);
      return;
    }
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Post a screenshot of a game we want to acquire. Then someone fills in who to contact — the <b>game owner’s Discord</b>, or a <b>head mod</b> / <b>coder</b> from the server as backups.</p>'));
    // composer
    let imgs = [];
    const comp = el('<div class="am-compose"></div>');
    const ta = el('<textarea class="am-compose-ta text-input" placeholder="Which game? Any notes (optional) — paste the screenshot with Ctrl+V"></textarea>');
    const thumbs = el('<div class="am-card-imgs"></div>');
    function drawThumbs() {
      thumbs.innerHTML = "";
      imgs.forEach(function (src, idx) { const w = el('<div class="am-img"></div>'); w.appendChild(el('<img src="' + src + '"/>')); const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { imgs.splice(idx, 1); drawThumbs(); }; w.appendChild(rm); thumbs.appendChild(w); });
      const add = el('<button class="am-img-add" type="button">＋</button>'); add.onclick = function () { pickImage(function (d) { imgs.push(d); drawThumbs(); }); };
      thumbs.appendChild(add);
    }
    drawThumbs();
    // paste works ANYWHERE in the compose box — click the box (any spot) and Ctrl+V, no ＋ needed.
    // (Listener sits on the whole box, so it catches pastes from the note field, the link field, or
    // just the box itself; text pastes into the fields still behave normally.)
    comp.setAttribute("tabindex", "0");
    comp.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { imgs.push(ev.target.result); drawThumbs(); }; r.readAsDataURL(items[i].getAsFile()); } } });
    const linkI = el('<input class="text-input" type="text" placeholder="🔗 Game link — paste a Roblox link and the thumbnail + name fill in by themselves" style="margin-top:10px" />');
    const postBtn = el('<button class="primary-btn" type="button" style="margin-top:0">Post game</button>');
    postBtn.onclick = function () {
      if (!ta.value.trim() && !imgs.length && !linkI.value.trim()) return;
      const g = { id: uid(), note: ta.value.trim(), link: linkI.value.trim(), images: imgs.slice(), contacts: [], takers: [], by: me.name, byColor: me.color, createdAt: Date.now(), _t: Date.now() };
      acqData().unshift(g); logActivity("acquire_posted", "Posted a game to acquire" + (g.note ? ": " + (g.note.length > 30 ? g.note.slice(0, 30) + "…" : g.note) : ""), { entity: "acquire", entityId: g.id }); persistAcq(); renderAcquire(); uploadAcqImages(g);
      if (g.link) autoThumbAcq(g.id); // Roblox link? thumbnail + name fill themselves in
    };
    comp.appendChild(ta); comp.appendChild(linkI); comp.appendChild(thumbs);
    const r = el('<div class="am-compose-row"></div>'); r.appendChild(postBtn); comp.appendChild(r);
    c.appendChild(comp);
    // grid
    const games = acqData().slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
    const grid = el('<div class="am-grid am-grid-wide"></div>');
    if (!games.length) grid.appendChild(el('<p class="hint">No games posted yet. Post one above ↑</p>'));
    games.forEach(function (g) { grid.appendChild(buildAcqCard(g)); });
    c.appendChild(grid);
  }

  /* =====================================================================
     ASSET REQUESTS — devs drop sticky notes for assets they need
     ===================================================================== */
  function renderAssetReq() {
    $("#view-title").textContent = "🧩 Asset Requests";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Need an asset built? Drop a sticky — <b>gun UI</b>, <b>lobby map</b>, <b>gun sounds</b>… just type it. Asset managers & admin pick these up.</p>'));
    const games = visibleGames();
    if (!ui.arGame) ui.arGame = ui.devGame || (games[0] && games[0].id) || "general";
    // game picker
    const picker = el('<div class="board-filters"></div>');
    picker.appendChild(el('<span style="color:var(--muted);font-size:13px">Game:</span>'));
    const sel = el('<select class="ui-select"></select>');
    games.forEach(function (g) { const o = el("<option></option>"); o.value = g.id; o.textContent = "🎮 " + g.name; if (g.id === ui.arGame) o.selected = true; sel.appendChild(o); });
    const og = el('<option value="general">🗒️ General</option>'); if (ui.arGame === "general") og.selected = true; sel.appendChild(og);
    sel.onchange = function () { ui.arGame = sel.value; renderAssetReq(); };
    picker.appendChild(sel); c.appendChild(picker);
    // composer (same submit UI as the rest of the app)
    const comp = el('<div class="am-compose"></div>');
    const ta = el('<textarea class="am-compose-ta text-input" placeholder="What asset do you need? e.g. Gun UI, Lobby map, Gun sounds — paste a reference with Ctrl+V"></textarea>');
    let img = null;
    const shots = el('<div class="acq-shots"></div>');
    function drawShots() {
      shots.innerHTML = "";
      if (img) { const w = el('<div class="am-zone-img"></div>'); w.appendChild(el('<img src="' + img + '" />')); const rm = el('<button class="am-img-rm" type="button">✕</button>'); rm.onclick = function () { img = null; drawShots(); }; w.appendChild(rm); shots.appendChild(w); }
      const add = el('<button class="am-upadd" type="button"><span class="am-upadd-plus">＋</span><span class="am-upadd-label">Reference — click or paste</span></button>');
      add.onclick = function () { pickImage(function (d) { img = d; drawShots(); }); };
      shots.appendChild(add);
    }
    drawShots();
    ta.addEventListener("paste", function (e) { const items = (e.clipboardData || {}).items || []; for (let i = 0; i < items.length; i++) { if (items[i].type.indexOf("image") === 0) { e.preventDefault(); const r = new FileReader(); r.onload = function (ev) { img = ev.target.result; drawShots(); }; r.readAsDataURL(items[i].getAsFile()); return; } } });
    const post = el('<button class="primary-btn" type="button" style="margin-top:0">Post request</button>');
    post.onclick = function () {
      const t = ta.value.trim(); if (!t && !img) return;
      const gid = ui.arGame === "general" ? null : ui.arGame;
      const req = { id: uid(), gameId: gid, text: t, image: img, by: me.name, byColor: me.color, createdAt: Date.now(), done: false };
      assetReqData().unshift(req);
      logActivity("asset_request", "Requested an asset" + (t ? ": " + (t.length > 36 ? t.slice(0, 36) + "…" : t) : "") + (gid ? " (" + gameName(gid) + ")" : ""), { entity: "assetreq", entityId: req.id });
      Store.save(DB);
      if (req.image) uploadAMImage(req.image).then(function (u) { req.image = u; Store.save(DB); if (ui.view === "assetreq") renderAssetReq(); });
      renderAssetReq();
    };
    comp.appendChild(ta); comp.appendChild(shots);
    const row = el('<div class="am-compose-row"></div>'); row.appendChild(post); comp.appendChild(row);
    c.appendChild(comp);
    // list for the selected game
    const gid = ui.arGame === "general" ? null : ui.arGame;
    const all = assetReqData().filter(function (r) { return r.gameId === gid; });
    const openR = all.filter(function (r) { return !r.done; });
    const doneR = all.filter(function (r) { return r.done; });
    const grid = el('<div class="am-grid am-grid-wide"></div>');
    if (!openR.length) grid.appendChild(el('<p class="hint">No open requests for this game.</p>'));
    openR.forEach(function (r) { grid.appendChild(buildAssetReqCard(r)); });
    c.appendChild(grid);
    if (doneR.length) {
      c.appendChild(el('<h3 class="mw-h">✅ Done</h3>'));
      const dg = el('<div class="am-grid am-grid-wide"></div>');
      doneR.forEach(function (r) { dg.appendChild(buildAssetReqCard(r)); });
      c.appendChild(dg);
    }
  }
  function buildAssetReqCard(r) {
    const card = el('<div class="am-card' + (r.done ? " am-ad-denied" : "") + '"></div>');
    if (!r.done) card.style.background = amTint(r.byColor);
    const t = el('<div class="am-card-text"></div>'); t.textContent = r.text || "(no text)"; card.appendChild(t);
    if (r.image) { const w = el('<div class="am-zone-img" style="max-width:240px;margin-top:10px"></div>'); const im = el('<img src="' + esc(r.image) + '" />'); im.onclick = function () { openLightbox(r.image); }; w.appendChild(im); card.appendChild(w); }
    card.appendChild(el('<div class="ar-by"><span class="user-dot" style="background:' + (r.byColor || "#5b8cff") + '"></span> ' + esc(r.by || "") + "</div>"));
    const actions = el('<div class="am-talent-actions"></div>');
    const doneBtn = el('<button class="primary-btn" type="button" style="margin-top:0">' + (r.done ? "↩ Reopen" : "✓ Mark done") + "</button>");
    doneBtn.onclick = function () { r.done = !r.done; Store.save(DB); renderAssetReq(); };
    actions.appendChild(doneBtn);
    if (isAdmin() || r.by === me.name) {
      const del = el('<button class="ghost-btn" type="button">Delete</button>');
      del.onclick = function () { delTomb("assetReqs", r.id); DB.settings.assetReqs = assetReqData().filter(function (x) { return x.id !== r.id; }); Store.save(DB); renderAssetReq(); };
      actions.appendChild(del);
    }
    card.appendChild(actions);
    card.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: "👤 Posted by " + (r.by || "unknown"), onClick: function () {} },
        { label: "🕓 History", onClick: function () { openHistory(r.id, "Asset request"); } }
      ]);
    });
    return card;
  }
  // admin opens dev asset-requests from inside the Developer Board
  function openAssetReqModal(gameId) {
    const card = el('<div class="modal-card prompt-card"></div>');
    const closeFn = openModal(card);
    function reqRow(r) {
      const row = el('<div class="ar-modal-row' + (r.done ? " done" : "") + '"></div>');
      const main = el('<div class="ar-modal-main"></div>');
      const t = el('<div class="ar-modal-text"></div>'); t.textContent = r.text || "(no text)"; main.appendChild(t);
      main.appendChild(el('<div class="ar-modal-by"><span class="user-dot" style="background:' + (r.byColor || "#5b8cff") + '"></span> ' + esc(r.by || "") + " · " + fmtDate(r.createdAt) + (r.gameId ? " · " + esc(gameName(r.gameId)) : " · General") + "</div>"));
      row.appendChild(main);
      if (r.image) { const im = el('<img class="ar-modal-img" src="' + esc(r.image) + '" />'); im.onclick = function () { openLightbox(r.image); }; row.appendChild(im); }
      const done = el('<button class="ghost-btn" type="button">' + (r.done ? "↩ Reopen" : "✓ Done") + "</button>");
      done.onclick = function () { r.done = !r.done; Store.save(DB); draw(); render(); };
      row.appendChild(done);
      return row;
    }
    function draw() {
      card.innerHTML = "";
      const reqs = assetReqData().filter(function (r) { return gameId ? r.gameId === gameId : true; });
      const openR = reqs.filter(function (r) { return !r.done; });
      const doneR = reqs.filter(function (r) { return r.done; });
      card.appendChild(el('<div class="modal-head"><strong>🧩 Asset Requests' + (gameId ? " — " + esc(gameName(gameId)) : "") + " (" + openR.length + ")</strong></div>"));
      const box = el('<div class="approved-list"></div>');
      if (!openR.length) box.appendChild(el('<div class="cc-empty">No open requests.</div>'));
      openR.forEach(function (r) { box.appendChild(reqRow(r)); });
      if (doneR.length) { box.appendChild(el('<h4 class="approved-game">✅ Done</h4>')); doneR.forEach(function (r) { box.appendChild(reqRow(r)); }); }
      card.appendChild(box);
      const actions = el('<div class="modal-actions"></div>');
      const close = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
      close.onclick = closeFn; actions.appendChild(close); card.appendChild(actions);
    }
    draw();
  }

  /* =====================================================================
     DEVELOPER STATS — finished count, how long notes stay open, re-noted, gripes
     ===================================================================== */
  function fmtDur(ms) {
    const min = Math.round(ms / 60000);
    if (min < 60) return min + "m";
    const h = Math.floor(min / 60);
    if (h < 24) return h + "h " + (min % 60) + "m";
    const d = Math.floor(h / 24);
    return d + "d " + (h % 24) + "h";
  }
  function devMessages() { DB.settings.devMessages = DB.settings.devMessages || []; return DB.settings.devMessages; }
  function addDevMessage(text, noteId) { devMessages().push({ id: uid(), by: me.name, byColor: me.color, text: text, noteId: noteId || null, at: Date.now(), seen: false }); }
  function openDevMessageCompose() {
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>✉️ Message the admin</strong></div>'));
    card.appendChild(el('<p class="prompt-label">A gripe, blocker, or heads-up — the admin sees this in their Command Center.</p>'));
    const ta = el('<textarea class="prompt-input prompt-area" placeholder="e.g. I was asleep — that note sat 8h, not my fault! / I fixed it but you wanted it different."></textarea>');
    card.appendChild(ta);
    const actions = el('<div class="modal-actions"></div>');
    const cancel = el('<button class="ghost-btn" type="button">Cancel</button>');
    const ok = el('<button class="primary-btn" type="button" style="margin-top:0">Send</button>');
    actions.appendChild(cancel); actions.appendChild(ok); card.appendChild(actions);
    const close = openModal(card); cancel.onclick = close;
    ok.onclick = function () { const t = ta.value.trim(); if (!t) return; addDevMessage(t); Store.save(DB); close(); toast("Sent to the admin ✉️"); };
    setTimeout(function () { ta.focus(); }, 0);
  }
  // the "Bounced back" stat → see every note you finished that came back
  function openBouncedModal() {
    const mine = reReports().filter(function (r) { return r.origFinishedBy === me.name; }).sort(function (a, b) { return b.at - a.at; });
    const card = el('<div class="modal-card prompt-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>↩ Bounced back (' + mine.length + ")</strong></div>"));
    card.appendChild(el('<p class="prompt-label">Notes you marked <b>Finished</b> that came back — fixed but still broken. Maybe the brief was unclear, or it published late. Worth a chat with the admin.</p>'));
    const box = el('<div class="approved-list"></div>');
    if (!mine.length) box.appendChild(el('<div class="cc-empty">None — nothing bounced. 🎉</div>'));
    mine.forEach(function (r) {
      const orig = noteById(r.origId), reNote = noteById(r.newNoteId);
      const row = el('<div class="approved-row"></div>');
      row.appendChild(el('<span class="approved-tab">' + ttTimeAgo(r.at) + "</span>"));
      const t = el('<span class="approved-text"></span>'); t.textContent = orig ? (orig.text || "(note)") : "(deleted note)"; row.appendChild(t);
      if (reNote) { const go = el('<button class="cc-dmsg-go" type="button">Open</button>'); go.onclick = function () { close(); ui.view = "notes"; ui.tabId = reNote.tabId; render(); }; row.appendChild(go); }
      box.appendChild(row);
    });
    card.appendChild(box);
    const actions = el('<div class="modal-actions"></div>');
    const cb = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
    actions.appendChild(cb); card.appendChild(actions);
    const close = openModal(card); cb.onclick = close;
  }
  // "no asset" pauses the clock — track when it was paused + total paused time
  function isBlocked(n) { return !!(devBlockedMap()[n.id] || {}).blocked; }
  function noteStartMs(n) { return (noteDevAct(n) || {}).firstApprovedAt || n.approvedAt || n.createdAt; }
  function activeAge(n) {
    const b = devBlockedMap()[n.id] || {};
    const paused = b.pausedMs || 0;
    const start = noteStartMs(n);
    if (b.blocked && b.blockedAt) return Math.max(0, b.blockedAt - start - paused); // frozen while blocked
    return Math.max(0, Date.now() - start - paused);
  }
  function toggleBlocked(n) {
    const m = devBlockedMap();
    const b = m[n.id] || { blocked: false, blockedAt: null, pausedMs: 0 };
    if (b.blocked) { b.pausedMs = (b.pausedMs || 0) + (Date.now() - b.blockedAt); b.blocked = false; b.blockedAt = null; toast("Resumed — clock running again"); }
    else { b.blocked = true; b.blockedAt = Date.now(); addDevMessage("🚧 Need an asset to finish: " + (n.text || "").slice(0, 60), n.id); logActivity("dev_pending", "Flagged “" + noteSnippet(n) + "” — needs an asset", { entity: "note", entityId: n.id }); toast("Admin pinged — timer paused"); }
    m[n.id] = b; Store.save(DB); render();
  }
  // hours/min/sec so it visibly ticks against them
  function fmtDurSec(ms) {
    const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    let out = "";
    if (d) out += d + "d ";
    if (d || h) out += h + "h ";
    out += m + "m " + ss + "s";
    return out.trim();
  }
  function buildDevStatRow(n) {
    const blocked = isBlocked(n);
    const tooLong = !blocked && activeAge(n) > 4 * 86400000;
    const row = el('<div class="devstat-row' + (tooLong ? " over" : "") + (blocked ? " blocked" : "") + '"></div>');
    const main = el('<div class="devstat-main"></div>');
    const t = el('<div class="devstat-text"></div>'); t.textContent = (n.text || "(note)").slice(0, 90); main.appendChild(t);
    main.appendChild(el('<div class="devstat-meta">🎮 ' + esc(gameName(tabGameId(n.tabId))) + " · " + DEV_STATUS[n.devStatus || "pending"].label + "</div>"));
    row.appendChild(main);
    const age = el('<div class="devstat-age"></div>');
    function paint() { age.innerHTML = (blocked ? "⏸ " : "⏱ ") + fmtDurSec(activeAge(n)) + (tooLong ? " ⚠" : "") + (blocked ? " 🚧" : ""); }
    paint();
    if (!blocked) devStatTimers.push(setInterval(paint, 1000)); // live tick; blocked rows stay frozen
    row.appendChild(age);
    const blk = el('<button class="ghost-btn devstat-blk" type="button">' + (blocked ? "▶ Resume" : "🚧 No asset") + "</button>");
    blk.onclick = function (e) { e.stopPropagation(); toggleBlocked(n); };
    row.appendChild(blk);
    row.onclick = function (e) { if (e.target === blk) return; openDetail(n.id); };
    return row;
  }
  function renderDevStats() {
    $("#view-title").textContent = "📊 My Stats";
    const c = $("#view-container"); c.innerHTML = "";
    devStatTimers.forEach(clearInterval); devStatTimers = [];
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Your dev track record. A note sitting <b>under a day</b> is fine — it’s the <b>4+ day</b> ones that hurt. Stuck on an asset? Hit <b>🚧 No asset</b> to pause its clock. Got a gripe? <b>Message the admin</b>.</p>'));
    const myFinished = DB.notes.filter(function (n) { const da = noteDevAct(n); return da && da.status === "finished" && da.by === me.name; });
    const ids = (me.gameIds || []);
    const myActive = DB.notes.filter(function (n) { return n.status === "approved" && n.devStatus !== "finished" && n.kind !== "image_gen" && ids.indexOf(tabGameId(n.tabId)) >= 0; });
    const reNoted = reReports().filter(function (r) { return r.origFinishedBy === me.name; }).length;
    let totalMs = 0, cnt = 0;
    myFinished.forEach(function (n) { const da = noteDevAct(n); const start = da.firstApprovedAt || n.approvedAt; const paused = (devBlockedMap()[n.id] || {}).pausedMs || 0; if (start) { totalMs += Math.max(0, da.at - start - paused); cnt++; } });
    const avgMs = cnt ? totalMs / cnt : 0;
    function stat(num, label, cls, tip) {
      const s = el('<div class="mw-stat ' + (cls || "") + (tip ? " has-tip" : "") + '"' + (tip ? ' data-tip="' + esc(tip) + '"' : "") + '><div class="mw-num">' + num + '</div><div class="mw-label">' + esc(label) + "</div></div>");
      return s;
    }
    const stats = el('<div class="mw-stats"></div>');
    stats.appendChild(stat(myFinished.length, "Notes finished", "ok"));
    stats.appendChild(stat(myActive.length, "Active now", ""));
    stats.appendChild(stat(cnt ? fmtDurSec(avgMs) : "—", "Avg time to fix", ""));
    stats.appendChild(stat(reNoted, "Bounced back", reNoted ? "bad" : "", "When you mark a note Finished but it’s still broken, it bounces back here — fixed wrong, or the brief was unclear."));
    c.appendChild(stats);
    const msgBtn = el('<button class="primary-btn" type="button" style="margin:0 0 8px">✉️ Message the admin</button>');
    msgBtn.onclick = openDevMessageCompose;
    c.appendChild(msgBtn);
    c.appendChild(el('<h3 class="mw-h">⏱ Active tasks — how long they’ve been open</h3>'));
    const list = el('<div class="devstat-list"></div>');
    if (!myActive.length) list.appendChild(el('<div class="empty-state">Nothing active — inbox zero. 🎉</div>'));
    myActive.sort(function (a, b) { return (a.approvedAt || 0) - (b.approvedAt || 0); });
    myActive.forEach(function (n) { list.appendChild(buildDevStatRow(n)); });
    c.appendChild(list);

    // ✅ your finished history — notes you closed out, and how long they took
    c.appendChild(el('<h3 class="mw-h">✅ Finished — your history</h3>'));
    const fin = myFinished.slice().sort(function (a, b) { return (noteDevAct(b).at || 0) - (noteDevAct(a).at || 0); });
    const flist = el('<div class="devstat-list"></div>');
    if (!fin.length) flist.appendChild(el('<div class="empty-state">Nothing finished yet — close out a task on the Dev Board.</div>'));
    fin.forEach(function (n) {
      const da = noteDevAct(n);
      const start = da.firstApprovedAt || n.approvedAt || n.createdAt;
      const paused = (devBlockedMap()[n.id] || {}).pausedMs || 0;
      const took = Math.max(0, da.at - start - paused);
      const bounced = reReports().some(function (r) { return r.origId === n.id && r.origFinishedBy === me.name; });
      const row = el('<div class="devstat-row finished"></div>');
      const main = el('<div class="devstat-main"></div>');
      const t = el('<div class="devstat-text"></div>'); t.textContent = (n.text || "(note)").slice(0, 90); main.appendChild(t);
      main.appendChild(el('<div class="devstat-meta">🎮 ' + esc(gameName(tabGameId(n.tabId))) + " · 🏁 finished " + esc(ttTimeAgo(da.at)) + (bounced ? ' · <span class="devstat-bounce">↩ bounced back</span>' : "") + "</div>"));
      row.appendChild(main);
      row.appendChild(el('<div class="devstat-age">⏱ took ' + fmtDur(took) + "</div>"));
      row.onclick = function () { openDetail(n.id); };
      flist.appendChild(row);
    });
    c.appendChild(flist);
  }

  /* =====================================================================
     TEAM TESTING — spur-of-the-moment "who wants to test this with me" posts
     ===================================================================== */
  function testingData() { const s = DB.settings; s.testing = s.testing || {}; s.testing.roblox = s.testing.roblox || {}; s.testing.posts = s.testing.posts || []; return s.testing; }
  function ttTimeAgo(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return "just now"; if (m < 60) return m + "m ago";
    const h = Math.floor(m / 60); if (h < 24) return h + "h ago"; return Math.floor(h / 24) + "d ago";
  }
  function ttParticipants(p) { const list = [p.by]; (p.joined || []).forEach(function (n) { if (list.indexOf(n) < 0) list.push(n); }); return list; }
  function fmtHM12(str) { if (!str) return ""; const p = str.split(":"); let h = parseInt(p[0], 10) || 0; const m = parseInt(p[1], 10) || 0; const ap = h >= 12 ? "PM" : "AM"; let hh = h % 12; if (hh === 0) hh = 12; return hh + (m ? ":" + (m < 10 ? "0" + m : m) : "") + " " + ap; }
  function renderTeamTesting() {
    $("#view-title").textContent = "🎮 Team Testing";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<div class="tt-hero">It’s <b>easier</b> with other people 🎮</div>'));
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Spur-of-the-moment — post that you want to test something <b>right now</b> and whoever’s around can jump in. Add your Roblox name so people can find you in-game.</p>'));
    const data = testingData();
    // your Roblox username
    const idRow = el('<div class="tt-idrow"></div>');
    idRow.appendChild(el('<label class="tt-label">🎮 Your Roblox username</label>'));
    const userInp = el('<input class="text-input" type="text" placeholder="e.g. BryanBuilds" style="max-width:280px" />');
    userInp.value = data.roblox[me.name] || "";
    userInp.onchange = function () { data.roblox[me.name] = userInp.value.trim(); Store.save(DB); renderTeamTesting(); };
    idRow.appendChild(userInp);
    c.appendChild(idRow);
    // composer
    const comp = el('<div class="am-compose"></div>');
    const ta = el('<textarea class="am-compose-ta text-input" placeholder="What do you wanna test right now? e.g. Can someone test this FPS with me? Need 1 more for PvP"></textarea>');
    const row = el('<div class="urgent-comp-row"></div>');
    const needSel = el('<select class="ui-select"></select>');
    [["2", "2 players"], ["3", "3 players"], ["4", "4 players"], ["5", "5 players"], ["0", "Any (open)"]].forEach(function (o) { const op = el("<option></option>"); op.value = o[0]; op.textContent = "👥 " + o[1]; needSel.appendChild(op); });
    const fromInp = el('<input class="text-input tt-time" type="time" value="18:00" />');
    const toInp = el('<input class="text-input tt-time" type="time" value="20:00" />');
    const pingWrap = el('<label class="tt-ping"><input type="checkbox" checked /> 📣 Also ping everyone in Urgent</label>');
    row.appendChild(needSel);
    row.appendChild(el('<span class="tt-sep">🕐 on from</span>'));
    row.appendChild(fromInp);
    row.appendChild(el('<span class="tt-sep">to</span>'));
    row.appendChild(toInp);
    row.appendChild(pingWrap);
    const post = el('<button class="primary-btn" type="button" style="margin-top:0">Post — who’s in?</button>');
    post.onclick = function () {
      const t = ta.value.trim(); if (!t) return;
      const p = { id: uid(), text: t, needed: parseInt(needSel.value, 10) || 0, from: fromInp.value || null, to: toInp.value || null, by: me.name, byColor: me.color, joined: [], createdAt: Date.now() };
      // optionally drop a heads-up into the Urgent feed so people notice
      if (pingWrap.querySelector("input").checked) {
        const ut = { id: uid(), text: "🎮 Test now: " + t, target: "testing", targetId: null, needed: 0, deadline: null, video: null, completedBy: [], by: me.name, byColor: me.color, createdAt: Date.now(), order: Date.now(), _t: Date.now() };
        urgentData().unshift(ut); p.urgentId = ut.id;
        urgentRowSave(ut);
      }
      data.posts.unshift(p);
      logActivity("test_post", "Wants to test: " + (t.length > 36 ? t.slice(0, 36) + "…" : t), { entity: "test", entityId: p.id });
      Store.save(DB); renderTeamTesting();
    };
    comp.appendChild(ta); comp.appendChild(row);
    const r = el('<div class="am-compose-row"></div>'); r.appendChild(post); comp.appendChild(r);
    c.appendChild(comp);
    // feed
    const posts = data.posts.slice().sort(function (a, b) { return b.createdAt - a.createdAt; });
    const grid = el('<div class="tt-feed"></div>');
    if (!posts.length) grid.appendChild(el('<div class="tt-empty">No one’s looking to test right now. Post above ↑</div>'));
    posts.forEach(function (p) { grid.appendChild(buildTestPostCard(p)); });
    c.appendChild(grid);
  }
  function buildTestPostCard(p) {
    const data = testingData();
    const people = ttParticipants(p);
    const ready = p.needed > 0 && people.length >= p.needed;
    const card = el('<div class="tt-post' + (ready ? " ready" : "") + '"></div>');
    card.style.background = amTint(p.byColor);
    const head = el('<div class="tt-post-head"></div>');
    head.appendChild(el('<span class="tt-post-by"><span class="user-dot" style="background:' + (p.byColor || "#5b8cff") + '"></span>' + esc(p.by) + " · " + ttTimeAgo(p.createdAt) + "</span>"));
    if (isAdmin() || p.by === me.name) {
      const del = el('<button class="tt-win-rm" type="button" title="Delete" style="position:static">✕</button>');
      del.onclick = function () {
        if (p.urgentId) { delTomb("urgentTasks", p.urgentId); amDeleteRow(p.urgentId); DB.settings.urgentTasks = urgentData().filter(function (x) { return x.id !== p.urgentId; }); }
        delTomb("testing", p.id);
        data.posts = data.posts.filter(function (x) { return x.id !== p.id; }); Store.save(DB); renderTeamTesting();
      };
      head.appendChild(del);
    }
    card.appendChild(head);
    const t = el('<div class="tt-post-text"></div>'); t.textContent = p.text; card.appendChild(t);
    if (p.from && p.to) card.appendChild(el('<div class="tt-post-when">🕐 On today ' + esc(fmtHM12(p.from)) + " – " + esc(fmtHM12(p.to)) + "</div>"));
    // status
    const status = p.needed > 0
      ? (ready ? "✅ Ready — " + people.length + "/" + p.needed + " in!" : "👥 " + people.length + "/" + p.needed + " in · need " + (p.needed - people.length) + " more")
      : "👥 " + people.length + " in · open squad";
    card.appendChild(el('<div class="tt-post-status' + (ready ? " ready" : "") + '">' + status + "</div>"));
    // participants with roblox names
    const who = el('<div class="tt-match-who"></div>');
    people.forEach(function (nm) {
      const rbx = data.roblox[nm];
      who.appendChild(el('<span class="tt-person"><span class="user-dot" style="background:' + userColorByName(nm) + '"></span> ' + esc(nm) + (rbx ? ' <span class="tt-rbx">@' + esc(rbx) + "</span>" : "") + "</span>"));
    });
    card.appendChild(who);
    // join / leave
    if (p.by !== me.name) {
      const joined = (p.joined || []).indexOf(me.name) >= 0;
      const jb = el('<button class="tt-join' + (joined ? " on" : "") + '" type="button">' + (joined ? "✓ You’re in — leave" : "🙋 I’m in!") + "</button>");
      jb.onclick = function () {
        p.joined = p.joined || [];
        const i = p.joined.indexOf(me.name);
        if (i >= 0) p.joined.splice(i, 1); else p.joined.push(me.name);
        Store.save(DB); renderTeamTesting();
      };
      card.appendChild(jb);
    }
    return card;
  }

  /* =====================================================================
     URGENT TASK — quick directives that link straight to the right tab
     ("generate some images" → Image Generation, "add refs" → Whiteboard, etc.)
     ===================================================================== */
  const URGENT_TARGETS = [
    ["imagegen", "🎨 Generate images"],
    ["whiteboard", "🖼️ Add references (Whiteboard)"],
    ["promptfeed-fav", "⭐ Read a favorite prompt"],
    ["acquire", "🎯 Acquire a game"],
    ["notes", "📝 Notes"],
    ["worklog", "🕒 $ubmit Time"],
    ["assets", "🗃️ Go to Asset Manager"],
    ["testing", "🎮 Team Testing"],
    ["create-ad", "📌 Create an ad request"],
    ["", "No link — just a heads-up"]
  ];
  function urgentData() { DB.settings.urgentTasks = DB.settings.urgentTasks || []; return DB.settings.urgentTasks; }
  // an urgent task can be aimed at specific roles — only those roles (plus the poster + admins) see it
  const URGENT_ROLES = [["note_taker", "🎬 Game Producers"], ["asset_manager", "🎨 Asset Managers"], ["developer", "🛠 Developers"]];
  function urgentRoleLabel(rk) { const r = URGENT_ROLES.find(function (x) { return x[0] === rk; }); return r ? r[1] : rk; }
  function urgentVisibleTo(task) {
    if (isAdmin()) return true;                                   // admins see every urgent task
    if (task.by === me.name) return true;                        // you always see what you posted
    const fr = task.forRoles;
    if (!fr || !fr.length) return true;                          // no targeting = everyone sees it
    return (me.roles || []).some(function (r) { return fr.indexOf(r) >= 0; });
  }
  function urgentTargetLabel(key) { const t = URGENT_TARGETS.find(function (x) { return x[0] === key; }); return t ? t[1] : ""; }
  function urgentDone(t) { return t.adminFinished === true || ((t.needed || 0) > 0 && ((t.completedBy || []).length >= t.needed)); }
  function urgentOrd(t) { return typeof t.order === "number" ? t.order : (t.createdAt || 0); }
  function reorderUrgent(draggedId, targetId) {
    if (!draggedId || draggedId === targetId) return;
    const all = urgentData();
    const ids = all.filter(function (t) { return !urgentDone(t); }).sort(function (a, b) { return urgentOrd(b) - urgentOrd(a); }).map(function (t) { return t.id; });
    const di = ids.indexOf(draggedId); if (di < 0) return; ids.splice(di, 1);
    const ti = ids.indexOf(targetId);
    ids.splice(ti < 0 ? ids.length : ti, 0, draggedId);
    const base = Date.now();
    ids.forEach(function (id, idx) { const t = all.find(function (x) { return x.id === id; }); if (t) t.order = base - idx; });
    Store.save(DB); renderUrgent();
  }
  function openUrgent(task) {
    if (task.target === "create-ad") {
      if (!task.adCreated) {
        const am = amData();
        am.ads.unshift({ id: uid(), text: task.text, images: [], posted: false, approved: false, denied: false, createdAt: Date.now(), requestedBy: task.by, requestedByColor: task.byColor });
        task.adCreated = true; persistAM(am); Store.save(DB);
      }
      ui.view = "assets"; ui.amTab = "ads"; render(); return;
    }
    if (task.target === "promptfeed-fav") { ui.view = "promptfeed"; ui.pfFilter = "fav"; render(); return; }
    if (task.target === "whiteboard") { ui.view = "whiteboard"; if (task.targetId) ui.wbGame = task.targetId; render(); return; }
    if (task.target === "notes") { ui.view = "notes"; if (task.targetId) ui.tabId = task.targetId; render(); return; }
    if (task.target) { ui.view = task.target; render(); }
  }
  function userColorByName(nm) { const p = DB.profiles.find(function (x) { return x.name === nm; }); return (p && p.color) || "#5b8cff"; }
  function buildUrgentCard(task) {
    const done = urgentDone(task);
    const expired = task.deadline && Date.now() > task.deadline && !done;
    const card = el('<div class="urgent-card' + (done ? " done" : "") + (expired ? " urgent-expired" : "") + '"></div>');
    card.style.background = amTint(task.byColor);
    // ---- completer name-tags hanging off the top of the sticky note (in flow, so they have room) ----
    const completers = task.completedBy || [];
    if (completers.length) {
      const tags = el('<div class="urgent-tags"></div>');
      completers.forEach(function (nm) {
        tags.appendChild(el('<span class="urgent-tag" style="background:' + userColorByName(nm) + '">✓ ' + esc(nm) + "</span>"));
      });
      card.appendChild(tags);
    }
    // ---- top row: "Posted [name]" (fills the space) · drag grip · delete ----
    const top = el('<div class="urgent-top"></div>');
    top.appendChild(el('<span class="urgent-posted"><span class="user-dot" style="background:' + (task.byColor || "#5b8cff") + '"></span>Posted ' + esc(task.by || "") + "</span>"));
    top.appendChild(el('<span class="urgent-grip" title="Drag to reorder">⠿</span>'));
    if (isAdmin() || task.by === me.name) {
      const del = el('<button class="urgent-del" type="button" title="Delete">✕</button>');
      del.onclick = function (e) { e.stopPropagation(); delTomb("urgentTasks", task.id); amDeleteRow(task.id); DB.settings.urgentTasks = urgentData().filter(function (x) { return x.id !== task.id; }); Store.save(DB); renderUrgent(); };
      top.appendChild(del);
    }
    card.appendChild(top);
    // ---- body: text + timer + video + where-it-goes (click to teleport) ----
    const main = el('<div class="urgent-main"></div>');
    const txt = el('<div class="urgent-text"></div>'); txt.textContent = task.text; main.appendChild(txt);
    // show the poster + admins who this task is limited to
    if ((isAdmin() || task.by === me.name) && task.forRoles && task.forRoles.length) {
      main.appendChild(el('<div class="urgent-for">👁 Only ' + task.forRoles.map(function (r) { return esc(urgentRoleLabel(r)); }).join(", ") + "</div>"));
    }
    if (task.deadline) {
      const timer = el('<div class="urgent-timer"></div>');
      function upd() {
        const ms = task.deadline - Date.now();
        if (ms <= 0) { timer.textContent = "⏰ Time’s up"; timer.classList.add("over"); timer.classList.remove("soon"); return; }
        const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
        timer.textContent = "⏳ " + (h > 0 ? h + "h " : "") + m + "m " + s + "s left";
        timer.classList.toggle("soon", ms < 3600000);
      }
      upd(); urgentTimers.push(setInterval(upd, 1000));
      main.appendChild(timer);
    }
    // training video — looks like a YouTube thumbnail, opens the Google Drive link
    if (task.video) {
      const vid = el('<button class="urgent-video" type="button"><span class="urgent-play">▶</span><span class="urgent-video-lbl">Watch training video</span></button>');
      vid.onclick = function (e) { e.stopPropagation(); window.open(task.video, "_blank", "noopener"); };
      main.appendChild(vid);
    }
    if (task.target) {
      let lbl = urgentTargetLabel(task.target);
      if (task.target === "whiteboard" && task.targetId) lbl += " · " + esc(gameName(task.targetId));
      if (task.target === "notes" && task.targetId) lbl += " · " + esc(tabName(task.targetId));
      main.appendChild(el('<div class="urgent-go">→ ' + lbl + "</div>"));
    }
    main.onclick = function () { openUrgent(task); };
    card.appendChild(main);
    // ---- footer: needed label · Finished button · who posted ----
    const foot = el('<div class="urgent-foot"></div>');
    const needTxt = task.needed > 0 ? ("Needs " + task.needed + (task.needed === 1 ? " person" : " people")) : "Anyone can do it";
    foot.appendChild(el('<span class="urgent-need">' + needTxt + "</span>"));
    const mine = completers.indexOf(me.name) >= 0;
    // once a task is DONE you can't take it anymore — the button locks. (People who already took it can
    // still un-click their own ✓ if it was a mistake, which reopens the task.)
    const locked = done && !mine;
    const fin = el('<button class="urgent-finish' + (mine ? " on" : "") + (locked ? " locked" : "") + '" type="button"' + (locked ? " disabled" : "") + ">" + (mine ? "✓ Finished" : (locked ? "✔ Done — closed" : "Take This Task")) + "</button>");
    fin.onclick = function (e) {
      e.stopPropagation();
      if (locked) return;
      task.completedBy = task.completedBy || [];
      const i = task.completedBy.indexOf(me.name);
      if (i >= 0) task.completedBy.splice(i, 1);
      else { task.completedBy.push(me.name); logActivity("urgent_done", "Completed urgent task: " + ((task.text || "").length > 30 ? task.text.slice(0, 30) + "…" : (task.text || "")), { entity: "urgent", entityId: task.id }); }
      task._t = Date.now(); urgentRowSave(task); // keep the durable row in sync
      Store.save(DB); renderUrgent();
    };
    foot.appendChild(fin);
    card.appendChild(foot);
    // ---- drag to reorder — only from the ⠿ grip, so highlighting the task's text to copy it still works ----
    const _grip = card.querySelector(".urgent-grip");
    if (_grip) {
      _grip.addEventListener("mousedown", function () { card.setAttribute("draggable", "true"); });
      card.addEventListener("mouseup", function () { card.removeAttribute("draggable"); });
    }
    card.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", task.id); e.dataTransfer.effectAllowed = "move"; card.classList.add("urgent-dragging"); });
    card.addEventListener("dragend", function () { card.removeAttribute("draggable"); card.classList.remove("urgent-dragging"); });
    card.addEventListener("dragover", function (e) { e.preventDefault(); card.classList.add("urgent-drop"); });
    card.addEventListener("dragleave", function () { card.classList.remove("urgent-drop"); });
    card.addEventListener("drop", function (e) { e.preventDefault(); card.classList.remove("urgent-drop"); reorderUrgent(e.dataTransfer.getData("text/plain"), task.id); });
    // admin right-click: judge the post — ✅ Finished (we used it, it counts) or 🗑 Delete (junk, no credit)
    if (isAdmin()) {
      card.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: task.adminFinished ? "↩ Unmark — back to open" : "✅ Finished — we used it (counts for " + (task.by || "poster") + ")",
            onClick: function () { task.adminFinished = !task.adminFinished; task._t = Date.now(); urgentRowSave(task); Store.save(DB); renderUrgent(); } },
          { label: "🗑 Delete — junk post (no credit)", danger: true,
            onClick: function () { delTomb("urgentTasks", task.id); amDeleteRow(task.id); DB.settings.urgentTasks = urgentData().filter(function (x) { return x.id !== task.id; }); Store.save(DB); renderUrgent(); } }
        ]);
      });
    }
    return card;
  }
  function renderUrgent() {
    $("#view-title").textContent = "🚨 Urgent Task";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Quick to-dos for the team. Add a <b>⏳ deadline</b> and it counts down live. Click a task to jump to the right spot, tick the box when done, and <b>drag the notes to reorder</b> them. Once a task hits its needed count it drops to the Done pile.' + (isAdmin() ? ' <b>Right-click a task</b> → ✅ Finished (we used it — it counts for the poster) or 🗑 Delete (junk — no credit).' : '') + '</p>'));
    if (!isDev()) {
      const comp = el('<div class="am-compose"></div>');
      const ta = el('<textarea class="am-compose-ta text-input" placeholder="What needs doing? e.g. Generate some thumbnails for the zombie game"></textarea>');
      const row1 = el('<div class="urgent-comp-row"></div>');
      const sel = el('<select class="ui-select"></select>');
      URGENT_TARGETS.forEach(function (o) { const op = el("<option></option>"); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
      const subSel = el('<select class="ui-select hidden"></select>');
      function refreshSub() {
        subSel.innerHTML = ""; subSel.classList.add("hidden");
        if (sel.value === "whiteboard") {
          subSel.classList.remove("hidden");
          (DB.games || []).forEach(function (g) { const o = el("<option></option>"); o.value = g.id; o.textContent = "🎮 " + g.name; subSel.appendChild(o); });
          const o = el("<option></option>"); o.value = "general"; o.textContent = "General board"; subSel.appendChild(o);
        } else if (sel.value === "notes") {
          subSel.classList.remove("hidden");
          DB.tabs.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (t) { const o = el("<option></option>"); o.value = t.id; o.textContent = "📄 " + t.name; subSel.appendChild(o); });
        }
      }
      sel.onchange = refreshSub; refreshSub();
      const needSel = el('<select class="ui-select"></select>');
      [["1", "1 person"], ["2", "2 people"], ["3", "3 people"], ["0", "∞ Unlimited"]].forEach(function (o) { const op = el("<option></option>"); op.value = o[0]; op.textContent = "Needs: " + o[1]; needSel.appendChild(op); });
      const dueSel = el('<select class="ui-select"></select>');
      [["0", "No deadline"], ["12", "12 hours"], ["24", "24 hours"], ["48", "48 hours"], ["72", "72 hours"], ["168", "1 week"]].forEach(function (o) { const op = el("<option></option>"); op.value = o[0]; op.textContent = "⏳ " + o[1]; dueSel.appendChild(op); });
      row1.appendChild(sel); row1.appendChild(subSel); row1.appendChild(needSel); row1.appendChild(dueSel);
      // who sees this task — pick roles (default = everyone). Only the chosen roles (+ you + admins) see it.
      const pickedRoles = ["note_taker", "asset_manager", "developer"];
      const roleRow = el('<div class="urgent-roles"></div>');
      roleRow.appendChild(el('<span class="urgent-roles-lbl">👁 Who sees this?</span>'));
      URGENT_ROLES.forEach(function (rr) {
        const chip = el('<button type="button" class="urole-chip on">' + esc(rr[1]) + "</button>");
        chip.onclick = function () {
          const i = pickedRoles.indexOf(rr[0]);
          if (i >= 0) pickedRoles.splice(i, 1); else pickedRoles.push(rr[0]);
          chip.classList.toggle("on", pickedRoles.indexOf(rr[0]) >= 0);
        };
        roleRow.appendChild(chip);
      });
      const vidInp = el('<input class="text-input" type="text" placeholder="📹 Training video — paste a Google Drive link (optional)" style="margin-top:8px" />');
      const post = el('<button class="primary-btn" type="button" style="margin-top:0">Post task</button>');
      post.onclick = function () {
        const t = ta.value.trim(); if (!t) return;
        const tid = (sel.value === "whiteboard" || sel.value === "notes") ? subSel.value : null;
        const hrs = parseInt(dueSel.value, 10) || 0;
        const now = Date.now();
        // all three (or none) selected = everyone; otherwise only the chosen roles see it
        let forRoles = pickedRoles.slice();
        if (forRoles.length === 0 || forRoles.length === URGENT_ROLES.length) forRoles = null;
        const utask = { id: uid(), text: t, target: sel.value, targetId: tid, needed: parseInt(needSel.value, 10) || 0, deadline: hrs > 0 ? now + hrs * 3600000 : null, video: vidInp.value.trim() || null, forRoles: forRoles, completedBy: [], by: me.name, byColor: me.color, createdAt: now, order: now, _t: now };
        urgentData().unshift(utask);
        urgentRowSave(utask); // durable own-row copy — a crossing save can't eat a fresh post anymore
        logActivity("urgent_posted", "Posted urgent task: " + (t.length > 36 ? t.slice(0, 36) + "…" : t), { entity: "urgent", entityId: utask.id });
        Store.save(DB); renderUrgent();
      };
      comp.appendChild(ta); comp.appendChild(row1); comp.appendChild(roleRow); comp.appendChild(vidInp);
      const r = el('<div class="am-compose-row"></div>'); r.appendChild(post); comp.appendChild(r);
      c.appendChild(comp);
    }
    const all = urgentData().filter(urgentVisibleTo).slice().sort(function (a, b) { return urgentOrd(b) - urgentOrd(a); });
    const active = all.filter(function (t) { return !urgentDone(t); });
    const finished = all.filter(urgentDone);
    const list = el('<div class="urgent-list"></div>');
    if (!active.length) list.appendChild(el('<div class="empty-state">No open tasks right now. 🎉</div>'));
    active.forEach(function (task) { list.appendChild(buildUrgentCard(task)); });
    c.appendChild(list);
    if (finished.length) {
      c.appendChild(el('<h3 class="mw-h">✅ Done</h3>'));
      const dl = el('<div class="urgent-list"></div>');
      finished.forEach(function (task) { dl.appendChild(buildUrgentCard(task)); });
      c.appendChild(dl);
    }
  }

  /* =====================================================================
     IMAGE: downscale + draw modal + lightbox
     ===================================================================== */
  // always re-encode to JPEG — far smaller than PNG, so many more images fit in browser storage
  function downscaleImage(dataURL, maxDim, cb) {
    const img = new Image();
    img.onload = function () {
      let w = img.width, h = img.height;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); // flatten transparency for JPEG
      ctx.drawImage(img, 0, 0, w, h);
      try { cb(cv.toDataURL("image/jpeg", 0.72)); }
      catch (e) { cb(dataURL); }
    };
    img.onerror = function () { cb(dataURL); };
    img.src = dataURL;
  }

  // one-time: shrink images saved before JPEG compression existed, to reclaim browser storage
  function recompressExistingImages() {
    if (DB.imgCompressed) return;
    const tasks = [];
    DB.notes.forEach(function (n) {
      (n.images || []).forEach(function (src, idx) {
        if (typeof src === "string" && src.indexOf("data:image/jpeg") !== 0) tasks.push({ n: n, idx: idx });
      });
    });
    if (!tasks.length) { DB.imgCompressed = true; try { Store.save(DB); } catch (e) {} return; }
    let i = 0;
    (function next() {
      if (i >= tasks.length) {
        DB.imgCompressed = true;
        try { Store.save(DB); } catch (e) {}
        if (!$("#app").classList.contains("hidden")) render();
        return;
      }
      const t = tasks[i++];
      downscaleImage(t.n.images[t.idx], 1400, function (out) { t.n.images[t.idx] = out; next(); });
    })();
  }

  const draw = { canvas: null, ctx: null, color: "#f85149", size: 6, drawing: false, baseImg: null, snapshots: [], onSave: null, scale: 1, texts: [] };

  // a movable text bubble over the image. dx/dy = display px relative to the canvas.
  // Drag the bubble ANYWHERE to move it; a tap (no real movement) just places the cursor to type.
  function addTextBubble(dx, dy) {
    const wrap = draw.canvas.parentNode; wrap.style.position = "relative";
    const fontPx = Math.max(15, draw.size * 2.4);
    const b = el('<div class="dtb"><div class="dtb-text" contenteditable="true" spellcheck="false"></div><button class="dtb-del" type="button" title="Remove">✕</button></div>');
    b.style.left = (draw.canvas.offsetLeft + dx) + "px";
    b.style.top = (draw.canvas.offsetTop + dy) + "px";
    b.dataset.color = draw.color;
    const txt = b.querySelector(".dtb-text"); txt.style.color = draw.color; txt.style.fontSize = fontPx + "px";
    wrap.appendChild(b); draw.texts.push(b);
    const del = b.querySelector(".dtb-del");
    del.onclick = function (e) { e.stopPropagation(); b.remove(); draw.texts = draw.texts.filter(function (x) { return x !== b; }); };
    b.addEventListener("pointerdown", function (e) {
      if (e.target === del) return;
      const sx = e.clientX, sy = e.clientY;
      const wr = wrap.getBoundingClientRect(), br = b.getBoundingClientRect();
      const ox = e.clientX - br.left, oy = e.clientY - br.top;
      let moved = false;
      function mv(ev) {
        if (!moved && (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy)) < 5) return; // tap, not drag
        if (!moved) { moved = true; b.classList.add("dragging"); txt.blur(); }
        ev.preventDefault();
        b.style.left = (ev.clientX - wr.left - ox) + "px";
        b.style.top = (ev.clientY - wr.top - oy) + "px";
      }
      function up() { document.removeEventListener("pointermove", mv); document.removeEventListener("pointerup", up); b.classList.remove("dragging"); }
      document.addEventListener("pointermove", mv); document.addEventListener("pointerup", up);
    });
    setTimeout(function () { txt.focus(); }, 0);
  }
  // burn all the text bubbles into the image (with an outline so they read on any background)
  function bakeTextBubbles() {
    const cr = draw.canvas.getBoundingClientRect();
    (draw.texts || []).forEach(function (b) {
      const txtEl = b.querySelector(".dtb-text");
      const text = (txtEl.innerText || "").replace(/ /g, " ").replace(/\s+$/g, "");
      if (!text.trim()) return;
      const tr = txtEl.getBoundingClientRect();
      const x = (tr.left - cr.left) / draw.scale, y = (tr.top - cr.top) / draw.scale;
      const fontPx = parseFloat(getComputedStyle(txtEl).fontSize) / draw.scale;
      const c = draw.ctx, col = b.dataset.color || "#f85149";
      c.font = "700 " + fontPx + "px Inter, Arial, sans-serif"; c.textBaseline = "top"; c.lineJoin = "round";
      c.lineWidth = Math.max(3, fontPx / 6); c.strokeStyle = (col === "#ffffff") ? "#000000" : "#000000";
      text.split("\n").forEach(function (line, i) {
        const ly = y + i * fontPx * 1.25;
        c.strokeText(line, x, ly); c.fillStyle = col; c.fillText(line, x, ly);
      });
    });
  }

  function setupDrawModal() {
    draw.canvas = $("#draw-canvas"); draw.ctx = draw.canvas.getContext("2d");
    const colors = ["#f85149", "#3fb950", "#5b8cff", "#d29922", "#ffffff", "#000000"];
    const cont = $("#draw-colors");
    colors.forEach(function (c, i) {
      const sw = el('<div class="draw-color" style="background:' + c + '"></div>');
      if (i === 0) sw.classList.add("selected");
      sw.onclick = function () { cont.querySelectorAll(".draw-color").forEach(function (s) { s.classList.remove("selected"); }); sw.classList.add("selected"); draw.color = c; };
      cont.appendChild(sw);
    });
    $("#brush-size").oninput = function (e) { draw.size = parseInt(e.target.value, 10); };
    $("#draw-addtext").onclick = function () { const r = draw.canvas.getBoundingClientRect(); addTextBubble(r.width / 2 - 30, r.height / 2 - 12); };
    $("#draw-undo").onclick = undoDraw;
    $("#draw-clear").onclick = function () { redrawBase(); };
    $("#draw-close").onclick = closeDrawModal;
    $("#draw-cancel").onclick = closeDrawModal;
    $("#draw-save").onclick = function () {
      bakeTextBubbles();
      let out;
      try { out = draw.canvas.toDataURL("image/jpeg", 0.85); }
      catch (e) { closeDrawModal(); return uiAlert("This picture can’t be edited (it’s hosted somewhere that blocks editing). Save it and repost it on the note, then draw on that copy."); }
      const cb = draw.onSave; closeDrawModal(); if (cb) cb(out);
    };

    const cv = draw.canvas;
    function pos(e) { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / draw.scale, y: (e.clientY - r.top) / draw.scale }; }
    cv.addEventListener("pointerdown", function (e) { draw.drawing = true; pushSnapshot(); const p = pos(e); draw.ctx.beginPath(); draw.ctx.moveTo(p.x, p.y); cv.setPointerCapture(e.pointerId); });
    cv.addEventListener("pointermove", function (e) {
      if (!draw.drawing) return; const p = pos(e);
      draw.ctx.lineTo(p.x, p.y); draw.ctx.strokeStyle = draw.color; draw.ctx.lineWidth = draw.size;
      draw.ctx.lineCap = "round"; draw.ctx.lineJoin = "round"; draw.ctx.stroke();
    });
    cv.addEventListener("pointerup", function () { draw.drawing = false; });
    cv.addEventListener("pointerleave", function () { draw.drawing = false; });
    // right-click on the image → drop a movable text bubble
    cv.addEventListener("contextmenu", function (e) { e.preventDefault(); const r = cv.getBoundingClientRect(); addTextBubble(e.clientX - r.left, e.clientY - r.top); });
  }
  function pushSnapshot() { try { draw.snapshots.push(draw.ctx.getImageData(0, 0, draw.canvas.width, draw.canvas.height)); if (draw.snapshots.length > 25) draw.snapshots.shift(); } catch (e) {} }
  function undoDraw() { if (!draw.snapshots.length) return redrawBase(); draw.ctx.putImageData(draw.snapshots.pop(), 0, 0); }
  function redrawBase() { draw.snapshots = []; draw.ctx.clearRect(0, 0, draw.canvas.width, draw.canvas.height); if (draw.baseImg) draw.ctx.drawImage(draw.baseImg, 0, 0); }
  function clearTextBubbles() { (draw.texts || []).forEach(function (b) { b.remove(); }); draw.texts = []; }
  function openDrawModal(dataURL, onSave) {
    draw.onSave = onSave; clearTextBubbles();
    const img = new Image();
    img.crossOrigin = "anonymous"; // storage-hosted pictures need this or the canvas refuses to export
    img.onload = function () {
      draw.baseImg = img; draw.canvas.width = img.width; draw.canvas.height = img.height;
      const maxW = Math.min(window.innerWidth * 0.85, 1100), maxH = window.innerHeight * 0.6;
      draw.scale = Math.min(1, maxW / img.width, maxH / img.height);
      draw.canvas.style.width = (img.width * draw.scale) + "px";
      draw.canvas.style.height = (img.height * draw.scale) + "px";
      redrawBase(); $("#draw-modal").classList.remove("hidden");
    };
    img.src = dataURL;
  }
  function closeDrawModal() { clearTextBubbles(); $("#draw-modal").classList.add("hidden"); draw.baseImg = null; draw.snapshots = []; draw.onSave = null; }
  function openLightbox(src, opts) {
    $("#lightbox-img").src = src;
    const lb = $("#lightbox");
    const old = document.getElementById("lightbox-draw"); if (old) old.remove();
    // admins get a ✏️ button on note pictures: draw on it and the marked-up picture SAVES for everyone
    if (opts && opts.onDraw && isAdmin()) {
      const btn = el('<button id="lightbox-draw" class="primary-btn lightbox-draw" type="button">✏️ Draw on this — saves for everyone</button>');
      btn.onclick = function (e) {
        e.stopPropagation();
        lb.classList.add("hidden");
        openDrawModal(src, opts.onDraw);
      };
      lb.appendChild(btn);
    }
    lb.classList.remove("hidden");
  }
  // returns the save-callback for drawing on note n's picture: swaps the image in place; the normal save
  // pipeline then uploads the marked-up copy to Storage and everyone sees it
  function adminDrawOn(n, src) {
    if (!isAdmin()) return null;
    return function (newDataURL) {
      // use the LIVE note object — a background refresh may have replaced it while the admin was drawing
      const live = DB.notes.find(function (x) { return x.id === n.id; }) || n;
      const idx = (live.images || []).indexOf(src);
      if (idx < 0) return uiAlert("Couldn’t find that picture on the note anymore — it may have just been edited.");
      live.images[idx] = newDataURL;
      live.updatedAt = Date.now();
      // admin marked up someone else's picture = the note needed admin help → never a 🔥 First-try approve
      if (live.authorName !== me.name) live.everReturned = true;
      Store.save(DB); render();
      toast("✏️ Markup saved — everyone sees the marked-up picture");
    };
  }

  /* =====================================================================
     RENDER ROUTER
     ===================================================================== */
  // bottom nav order:
  //  • admin's drag sets the GLOBAL default (the starting layout for everyone)
  //  • a game producer / asset manager's drag sets THEIR OWN order (keyed to their account)
  //  • once someone has a personal order, the admin's layout never overwrites it
  const NAV_IDS = ["nav-command", "nav-personal", "nav-notes", "nav-urgent", "nav-devboard", "nav-assetreq", "nav-devstats", "nav-worklog", "nav-imagegen", "nav-whiteboard", "nav-promptfeed", "nav-assets", "nav-acquire", "nav-testing", "nav-history", "nav-dashboard", "nav-rejections", "nav-leaderboard", "nav-settings"];
  function canReorderNav() { return isAdmin(); }                 // only admin sets the layout
  function myNavOrder() {
    if (isAdmin()) {
      const ro = (DB.settings && DB.settings.roleNavOrder) || {};
      if (ro.admin && ro.admin.length) return ro.admin;       // admin's order (set in the dialog OR by dragging the sidebar)
      return (DB.settings && DB.settings.navOrder) || [];      // legacy fallback
    }
    const roleOrders = (DB.settings && DB.settings.roleNavOrder) || {};
    const r = (me.roles || []).find(function (x) { return roleOrders[x] && roleOrders[x].length; });
    if (r) return roleOrders[r];                                 // else the admin's order for their role
    return (DB.settings && DB.settings.navOrder) || [];          // else the global starting layout
  }
  function applyNavOrder() {
    const footer = document.querySelector(".sidebar-footer");
    if (!footer || !me) return;
    const saved = myNavOrder();
    const order = saved.filter(function (id) { return document.getElementById(id); });
    NAV_IDS.forEach(function (id) { if (order.indexOf(id) < 0) order.push(id); });
    order.forEach(function (id) { const b = document.getElementById(id); if (b) footer.appendChild(b); });
    const drag = canReorderNav();
    NAV_IDS.forEach(function (id) {
      const b = document.getElementById(id); if (!b) return;
      if (drag) {
        b.setAttribute("draggable", "true");
        b.classList.add("nav-draggable");
        b.ondragstart = function (e) { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; b.classList.add("nav-dragging"); };
        b.ondragend = function () { b.classList.remove("nav-dragging"); footer.querySelectorAll(".nav-btn").forEach(function (x) { x.classList.remove("nav-drop"); }); };
        b.ondragover = function (e) { e.preventDefault(); b.classList.add("nav-drop"); };
        b.ondragleave = function () { b.classList.remove("nav-drop"); };
        b.ondrop = function (e) { e.preventDefault(); b.classList.remove("nav-drop"); reorderNav(e.dataTransfer.getData("text/plain"), id); };
        // admin right-click → rename this tab (e.g. "Urgent Task" → "Urgent Team Task")
        b.oncontextmenu = function (e) {
          e.preventDefault();
          const items = [{ label: "✏️ Rename tab", onClick: function () { renameNav(id); } }];
          if (navLabels()[id]) items.push({ label: "↩ Reset to default name", onClick: function () { setNavLabel(id, null); } });
          items.push({ label: "✨ Special effect…", onClick: function () { openNavFxPicker(id); } });
          if (navFxAll()[id]) items.push({ label: "✦ Remove effect", onClick: function () { setNavFx(id, ""); } });
          showContextMenu(e.clientX, e.clientY, items);
        };
      } else {
        b.removeAttribute("draggable"); b.classList.remove("nav-draggable");
        b.ondragstart = b.ondragend = b.ondragover = b.ondragleave = b.ondrop = null;
        b.oncontextmenu = null;
      }
    });
    applyNavLabels(); // paint custom/default names every time the sidebar is (re)applied
  }
  function reorderNav(draggedId, targetId) {
    if (!draggedId || draggedId === targetId || !canReorderNav()) return;
    const footer = document.querySelector(".sidebar-footer");
    const ids = Array.prototype.map.call(footer.querySelectorAll(".nav-btn"), function (b) { return b.id; });
    const di = ids.indexOf(draggedId); if (di >= 0) ids.splice(di, 1);
    const ti = ids.indexOf(targetId);
    ids.splice(ti < 0 ? ids.length : ti, 0, draggedId);
    if (isAdmin()) {
      DB.settings.roleNavOrder = DB.settings.roleNavOrder || {};
      DB.settings.roleNavOrder.admin = ids;                      // same store the Tab-access dialog uses, so both agree
      touchCfg("roleNavOrder");
    } else {
      DB.settings.userNavOrder = DB.settings.userNavOrder || {};
      DB.settings.userNavOrder[me.id] = ids;                     // personal, tied to their account
    }
    Store.save(DB); applyNavOrder();
  }

  // notes that belong in MY Rejected feed (rejected / needs-changes I authored, or tagged me)
  function relevantRejNotes() {
    if (!me) return [];
    return DB.notes.filter(function (n) {
      return (n.authorName === me.name && (n.status === "rejected" || n.status === "needs_changes")) || ((n.mentions || []).indexOf(me.name) >= 0);
    });
  }
  // re-report links live in settings so dev "re-noted" stats persist
  function reReports() { DB.settings.reReports = DB.settings.reReports || []; return DB.settings.reReports; }
  function reReportedOrigIds() { const s = {}; reReports().forEach(function (r) { s[r.origId] = true; }); return s; }
  // my notes a developer marked Finished in the last 7 days (and not yet re-reported) — "your note is LIVE"
  function myLiveNotes() {
    if (!me) return [];
    const cut = Date.now() - 7 * 86400000;
    const reported = reReportedOrigIds();
    const okMap = DB.settings.liveOk || {};
    return DB.notes.filter(function (n) {
      if (n.authorName !== me.name || n.status !== "approved" || n.devStatus !== "finished") return false;
      if (reported[n.id] || okMap[n.id]) return false;
      const da = noteDevAct(n);
      return da && da.status === "finished" && da.at > cut;
    });
  }
  // note-taker says "still broken" → opens the game's newest tab with the OLD note chained
  // in the composer, ready for them to add a comment ("make it smoother") and post.
  function reReportNote(orig) {
    const gid = tabGameId(orig.tabId);
    let tab = null;
    if (gid) { const tabs = DB.tabs.filter(function (t) { return t.gameId === gid; }).sort(function (a, b) { return (b.order || 0) - (a.order || 0); }); tab = tabs[0]; }
    if (!tab) tab = DB.tabs.find(function (t) { return t.id === orig.tabId; });
    if (!tab) { toast("No tab to re-report into"); return; }
    // clear the "your note is live" notification right away — both ways, so it can't linger
    DB.settings.liveOk = DB.settings.liveOk || {}; DB.settings.liveOk[orig.id] = true;
    // hand the old message to the composer, cursor ready for their comment
    ui.composerPrefill = {
      text: "🔁 Still broken — was: “" + (orig.text || "") + "”\n\nWhat to fix: ",
      images: (orig.images || []).slice(),
      reReport: { origId: orig.id, origFinishedBy: (noteDevAct(orig) || {}).by || null }
    };
    Store.save(DB);
    ui.view = "notes"; ui.tabId = tab.id; render();
    toast("Old note loaded — add what to fix, then Post");
  }
  // talent I posted that the admin rejected — this is how asset managers get "rejected" feedback
  function myRejectedTalent() {
    if (!me) return [];
    return ((DB.settings.assetManager && DB.settings.assetManager.talent) || []).filter(function (t) { return t.by === me.name && t.status === "rejected"; });
  }
  // every item that should ping my Rejected badge (id-based so we can track "seen")
  function relevantRejIds() {
    const ids = relevantRejNotes().map(function (n) { return n.id; });
    myRejectedTalent().forEach(function (t) { ids.push(t.id); });
    // ❗ an admin overruled one of my Good/Bad calls → ping my 🔔 badge until I see/dismiss it
    (((DB.settings.assetManager || {}).talent) || []).forEach(function (t) {
      if (t && t.wrongJudged && t.wrongJudged.by === me.name) { const k = "wj-" + t.id + "-" + t.wrongJudged.at; if (!isNotifDismissed(k)) ids.push(k); }
    });
    DB.notes.forEach(function (n) {
      // reply pings — a question on a thread I'm in, or an answer to a question I asked (see threadPingsMe)
      const t = threadPingsMe(n);
      if (t) { const k = "reply-" + n.id + "-" + t.at; if (!isNotifDismissed(k)) ids.push(k); }
      // a video I REQUESTED just got uploaded → ping me (the requester) — only while the note's still pending
      const f = videoFills()[n.id];
      if (f && f.reqBy === me.name && n.status === "pending") { const k = "vidfill-" + n.id + "-" + f.at; if (!isNotifDismissed(k)) ids.push(k); }
      // video requests still ping the note's author to add a clip
      if (n.authorName === me.name) { const vr = noteVideoReq(n); if (vr && !noteVideo(n)) ids.push("vidreq-" + n.id + "-" + vr.at); }
      // admins: a note that has a video example and is still PENDING (no approve/reject/needs-changes yet) needs your call
      if (isAdmin() && n.status === "pending" && noteVideo(n)) { const k = "vidreview-" + n.id; if (!isNotifDismissed(k)) ids.push(k); }
      // admins: you asked for changes and it's now back in review (pending + was bounced before) → re-review it
      if (isAdmin() && n.status === "pending" && n.everReturned) { const k = "resub-" + n.id + "-" + (noteResubmits()[n.id] || n.createdAt || 0); if (!isNotifDismissed(k)) ids.push(k); }
    });
    return ids;
  }
  function rejSeenSet() { DB.settings.rejSeen = DB.settings.rejSeen || {}; DB.settings.rejSeen[me.id] = DB.settings.rejSeen[me.id] || {}; return DB.settings.rejSeen[me.id]; }
  function unseenRejCount() { const seen = (DB.settings.rejSeen || {})[me.id] || {}; return relevantRejIds().filter(function (id) { return !seen[id]; }).length; }
  function markRejSeen() {
    const seen = rejSeenSet(); let changed = false;
    relevantRejIds().forEach(function (id) { if (!seen[id]) { seen[id] = true; changed = true; } });
    if (changed) { Store.save(DB); updateNavBadges(); }
  }
  // little left-nav badges: admin "New"/"Beta" labels + live count notifications
  function navBadgeInfo(id) {
    const b = (DB.settings.tabBadges || {})[id];
    if (b === "new") return { cls: "new", text: "NEW" };
    if (b === "beta") return { cls: "beta", text: "BETA" };
    if (id === "nav-command") { const n = (DB.settings.devMessages || []).filter(function (m) { return !m.seen; }).length; if (n) return { cls: "num", text: String(n) }; }
    if (id === "nav-rejections") { const n = unseenRejCount(); if (n) return { cls: "num", text: String(n) }; }
    if (id === "nav-urgent") { const n = urgentData().filter(function (t) { return !urgentDone(t) && urgentVisibleTo(t); }).length; if (n) return { cls: "num", text: String(n) }; }
    if (id === "nav-testing") { const cut = Date.now() - 86400000; const n = (testingData().posts || []).filter(function (p) { return p.createdAt > cut; }).length; if (n) return { cls: "num", text: String(n) }; }
    return null;
  }
  function updateNavBadges() {
    NAV_IDS.forEach(function (id) {
      const btn = document.getElementById(id); if (!btn) return;
      const old = btn.querySelector(".nav-badge"); if (old) old.parentNode.removeChild(old);
      const info = navBadgeInfo(id); if (!info) return;
      btn.appendChild(el('<span class="nav-badge nav-badge-' + info.cls + '">' + esc(info.text) + "</span>"));
    });
  }
  // ---- left-side tab names (admins can rename them) ----
  function navLabels() { DB.settings.navLabels = DB.settings.navLabels || {}; return DB.settings.navLabels; }
  function navDefaultLabel(navId) {
    const t = ACCESS_TABS.find(function (x) { return x[0] === navId; });
    if (t) return t[1];
    const map = { "nav-command": "🧭 Command Center", "nav-personal": "✅ Personal", "nav-dashboard": "📊 Dashboard", "nav-settings": "⚙️ Settings", "nav-devstats": "📊 My Stats", "nav-assetreq": "🧩 Asset Requests" };
    return map[navId] || navId.replace("nav-", "");
  }
  // the label everyone sees — a custom name (set by an admin) if there is one, else the default
  function navLabel(navId) { const c = navLabels()[navId]; return (c && c.trim()) ? c : navDefaultLabel(navId); }
  function setNavLabel(navId, label) {
    const labels = navLabels();
    if (label && label.trim() && label.trim() !== navDefaultLabel(navId)) labels[navId] = label.trim();
    else delete labels[navId];
    touchCfg("navLabels"); Store.save(DB); render();
  }
  function renameNav(navId) {
    uiPrompt({ title: "Rename tab", label: "Show this left-side tab as (you can keep or change the emoji):", value: navLabel(navId), okLabel: "Save" },
      function (v) { setNavLabel(navId, v); });
  }
  // ✨ assignable "special" glow effects for a sidebar tab — pick one to make a tab feel different
  const NAV_FX = [
    ["", "None"], ["gold", "✨ Gold"], ["shimmer", "🏆 Leaderboard"], ["rainbow", "🌈 Rainbow"],
    ["pulse", "💓 Pulse"], ["neon", "🟦 Neon"], ["fire", "🔥 Fire"], ["aurora", "🌌 Aurora"], ["highlight", "⭐ Highlight"]
  ];
  function navFxAll() { DB.settings.navFx = DB.settings.navFx || {}; return DB.settings.navFx; }
  function setNavFx(navId, key) { const fx = navFxAll(); if (key) fx[navId] = key; else delete fx[navId]; touchCfg("navFx"); Store.save(DB); render(); }
  function openNavFxPicker(navId) {
    const card = el('<div class="modal-card prompt-card navfx-card"></div>');
    card.appendChild(el('<div class="modal-head"><strong>✨ Special effect — ' + esc(navLabel(navId)) + "</strong></div>"));
    card.appendChild(el('<p class="prompt-label">Pick a glow to make this tab feel special. Click one to apply it right away.</p>'));
    const grid = el('<div class="navfx-grid"></div>');
    const cur = navFxAll()[navId] || "";
    let close;
    NAV_FX.forEach(function (f) {
      const opt = el('<button type="button" class="navfx-opt' + (f[0] ? " navfx-" + f[0] : " navfx-none") + (cur === f[0] ? " navfx-sel" : "") + '">' + esc(f[1]) + "</button>");
      opt.onclick = function () { setNavFx(navId, f[0]); if (close) close(); };
      grid.appendChild(opt);
    });
    card.appendChild(grid);
    const actions = el('<div class="modal-actions"></div>');
    const done = el('<button class="primary-btn" type="button" style="margin-top:0">Close</button>');
    actions.appendChild(done); card.appendChild(actions);
    close = openModal(card);
    done.onclick = close;
  }
  // paint the current names + special effects onto the sidebar buttons (keeps any live count badge intact)
  function applyNavLabels() {
    const fx = navFxAll();
    NAV_IDS.forEach(function (id) {
      const b = document.getElementById(id); if (!b) return;
      const badge = b.querySelector(".nav-badge");
      b.textContent = navLabel(id);
      if (badge) b.appendChild(badge);
      NAV_FX.forEach(function (f) { if (f[0]) b.classList.remove("navfx-" + f[0]); });
      if (fx[id]) b.classList.add("navfx-" + fx[id]);
    });
  }

  // ---- pinned quick-tabs in the topbar (per person) ----
  function pinnedList() { DB.settings.pinned = DB.settings.pinned || {}; return DB.settings.pinned[me.id] || []; }
  function setPinned(arr) { DB.settings.pinned = DB.settings.pinned || {}; DB.settings.pinned[me.id] = arr; Store.save(DB); }
  function addPinned(navId) { const a = pinnedList().slice(); if (a.indexOf(navId) < 0 && a.length < 5) a.push(navId); setPinned(a); renderPinnedTabs(); }
  function removePinned(navId) { setPinned(pinnedList().filter(function (x) { return x !== navId; })); renderPinnedTabs(); }
  function goPinned(view) { ui.view = view; if (view === "notes" && !ui.tabId) ui.tabId = firstTabId(); render(); }
  function openPinPicker(btn) {
    const pins = pinnedList();
    const items = [{ label: "📌 Add a tab up here:", onClick: function () {} }];
    NAV_IDS.filter(function (id) { const b = document.getElementById(id); return b && !b.classList.contains("hidden") && pins.indexOf(id) < 0; })
      .forEach(function (id) { items.push({ label: navLabel(id), onClick: function () { addPinned(id); } }); });
    if (items.length === 1) { toast("Nothing left to pin"); return; }
    const r = btn.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, items);
  }
  function renderPinnedTabs() {
    const host = $("#pinned-tabs"); if (!host || !me) return;
    host.innerHTML = "";
    pinnedList().forEach(function (navId) {
      const b = document.getElementById(navId);
      if (!b || b.classList.contains("hidden")) return; // not accessible right now
      const view = navId.replace("nav-", "");
      const chip = el('<div class="pin-chip' + (ui.view === view ? " on" : "") + '"></div>');
      const go = el('<button class="pin-chip-go" type="button">' + esc(navLabel(navId)) + "</button>");
      go.onclick = function () { goPinned(view); };
      const x = el('<button class="pin-chip-x" type="button" title="Unpin">✕</button>');
      x.onclick = function (e) { e.stopPropagation(); removePinned(navId); };
      chip.appendChild(go); chip.appendChild(x); host.appendChild(chip);
    });
    if (pinnedList().length < 5) {
      const add = el('<button class="pin-add" type="button" title="Add a tab up here" data-tip="Add tab">＋</button>');
      add.onclick = function () { openPinPicker(add); };
      host.appendChild(add);
    }
  }
  // ---- global search across notes, tabs, games, ads, talent, prompts ----
  function searchResults(q) {
    q = (q || "").trim().toLowerCase();
    if (q.length < 1) return [];
    const out = [];
    const has = function (s) { return (s || "").toLowerCase().indexOf(q) >= 0; };
    const dev = isDev();
    // notes (devs only see approved notes in their assigned games)
    DB.notes.forEach(function (n) {
      if (dev && (n.status !== "approved" || (me.gameIds || []).indexOf(tabGameId(n.tabId)) < 0)) return;
      if (!has(n.text) && !has(n.authorName)) return;
      const isImg = n.kind === "image_gen";
      out.push({
        icon: isImg ? "🎨" : (n.bug ? "🐛" : "📝"),
        title: (n.text || "(image post)").slice(0, 70),
        sub: (isImg ? "Image Gen" : "🎮 " + gameName(tabGameId(n.tabId)) + " · " + tabName(n.tabId)) + " · " + (n.status || "pending") + " · " + esc(n.authorName),
        go: function () { if (isImg) { ui.view = "imagegen"; } else { ui.view = "notes"; ui.tabId = n.tabId; } render(); }
      });
    });
    // tabs
    DB.tabs.forEach(function (t) { if (dev && (t.devUserIds || []).indexOf(me.id) < 0) return; if (!has(t.name)) return; out.push({ icon: "📄", title: t.name, sub: "Tab · 🎮 " + gameName(t.gameId), go: function () { ui.view = "notes"; ui.tabId = t.id; render(); } }); });
    // games
    visibleGames().forEach(function (g) { if (!has(g.name)) return; out.push({ icon: "🎮", title: g.name, sub: "Game · Dev Board", go: function () { ui.devGame = g.id; ui.view = "devboard"; render(); } }); });
    // ads + talent (not for devs)
    if (!dev) {
      const am = (DB.settings.assetManager) || {};
      (am.ads || []).forEach(function (a) { if (!has(a.text) && !has(a.by) && !has(a.requestedBy)) return; out.push({ icon: "📌", title: (a.text || "(ad)").slice(0, 70), sub: "Ad · " + (adApproved(a) ? "approved" : adDenied(a) ? "denied" : "open"), go: function () { ui.view = "assets"; ui.amTab = "ads"; render(); } }); });
      (am.talent || []).forEach(function (t) { if (!has(t.name) && !has(t.price) && !has(t.url) && !has(t.skill)) return; out.push({ icon: "🎨", title: t.name || "(talent)", sub: "Talent · " + (t.status || "pending") + (t.skill ? " · " + esc(t.skill) : "") + (t.price ? " · " + esc(t.price) : ""), go: function () { ui.view = "assets"; ui.amTab = t.status === "approved" ? "saved" : "talent"; render(); } }); });
    }
    // prompt chains
    (DB.settings.promptFeed || []).forEach(function (ch) {
      const hit = (ch.steps || []).some(function (s) { return has(s.prompt) || has(s.resultText); }) || has(ch.by);
      if (!hit) return;
      out.push({ icon: "🧵", title: ((ch.steps || [])[0] || {}).prompt ? ch.steps[0].prompt.slice(0, 70) : "(prompt chain)", sub: "Prompt chain · " + (ch.steps || []).length + " steps", go: function () { ui.view = "promptfeed"; render(); setTimeout(function () { openPFChainModal(ch); }, 0); } });
    });
    return out.slice(0, 40);
  }
  function openSearch() {
    if (!me || $("#app").classList.contains("hidden")) return;
    const card = el('<div class="modal-card search-card"></div>');
    const head = el('<div class="search-head"><span class="search-ico">🔍</span></div>');
    const input = el('<input class="search-input" type="text" placeholder="Search notes, tabs, games, ads, talent, prompts…" />');
    head.appendChild(input);
    const xb = el('<button class="icon-btn" type="button">✕</button>'); head.appendChild(xb);
    card.appendChild(head);
    const results = el('<div class="search-results"></div>');
    card.appendChild(results);
    const close = openModal(card);
    xb.onclick = close;
    function draw() {
      const q = input.value;
      results.innerHTML = "";
      if (!q.trim()) { results.appendChild(el('<div class="search-hint">Type a few words — e.g. “coin drop” or a teammate’s name.</div>')); return; }
      const list = searchResults(q);
      if (!list.length) { results.appendChild(el('<div class="search-hint">No matches for “' + esc(q) + '”.</div>')); return; }
      list.forEach(function (r) {
        const row = el('<button class="search-row" type="button"><span class="search-row-ic">' + r.icon + '</span><span class="search-row-main"><span class="search-row-title">' + esc(r.title) + '</span><span class="search-row-sub">' + r.sub + "</span></span></button>");
        row.onclick = function () { close(); r.go(); };
        results.appendChild(row);
      });
    }
    input.addEventListener("input", draw);
    draw();
    setTimeout(function () { input.focus(); }, 0);
  }
  /* ----- ✅ Personal (admin-only): your own private daily checklist ----- */
  // Stored per-person in the settings blob (DB.settings.personal[me.id].items) with the full protection
  // stack: items union-merge by id in mergeSharedSettings, deletes tombstoned via delTomb("personal"),
  // the compose box is in isTypingInCompose() + keeps a ui.personalDraft. Checkmarks are per-DAY
  // (item.doneDate === today) so the list resets itself every morning — perfect for daily habits.
  function personalData() {
    DB.settings.personal = DB.settings.personal || {};
    const p = DB.settings.personal[me.id] = DB.settings.personal[me.id] || { items: [] };
    p.items = p.items || [];
    return p;
  }
  // DURABLE storage for personal reminders: every item ALSO gets its own row in the am_items table
  // (kind: "personal") — the same "own table" trick that made talent bulletproof. Old/stale devices can
  // wipe the settings blob, but they never touch this table, so the reminders always come back on load.
  function personalRowSave(it) {
    if (!me || !it || !it.id) return;
    try {
      const p = sb.from("am_items").upsert({ id: it.id, kind: "personal", data: Object.assign({}, it, { user: me.id }) });
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("personal row save failed:", r.error.message); });
    } catch (e) { console.warn("personal row save threw", e); }
  }
  function personalRowDelete(id) {
    try {
      const p = sb.from("am_items").delete().eq("id", id);
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("personal row delete failed:", r.error.message); });
    } catch (e) {}
  }
  // URGENT tasks get the same durable own-row treatment (kind "urgent") — a crossing save from another
  // device could still eat a just-posted task out of the shared blob; its own row always brings it back.
  function urgentRowSave(t) {
    if (!t || !t.id) return;
    try {
      const p = sb.from("am_items").upsert({ id: t.id, kind: "urgent", data: t });
      if (p && p.then) p.then(function (r) { if (r && r.error) console.warn("urgent row save failed:", r.error.message); });
    } catch (e) {}
  }
  function todayKey() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function renderPersonal() {
    $("#view-title").textContent = "✅ Personal";
    const c = $("#view-container"); c.innerHTML = "";
    c.appendChild(el('<p class="hint" style="margin-top:0;max-width:920px">Your private reminders — only you see this list. Check things off as you do them; <b>checkmarks reset every morning</b>, so it doubles as your daily routine.</p>'));
    const p = personalData(), today = todayKey();
    // compose
    const box = el('<div class="personal-compose"></div>');
    const inp = el('<input class="text-input" type="text" placeholder="Add a reminder… e.g. work on Bomb Duels, check the asset team" />');
    inp.value = ui.personalDraft || "";
    inp.oninput = function () { ui.personalDraft = inp.value; };
    function add() {
      const t = inp.value.trim(); if (!t) return;
      const item = { id: uid(), text: t, doneDate: null, createdAt: Date.now(), _t: Date.now() };
      // live lookup — a background refresh while you type swaps the object `p` points at,
      // so pushing into `p.items` would go into an orphaned copy (item then "appears later")
      personalData().items.push(item);
      personalRowSave(item); // durable copy in its own table — survives anything that happens to the blob
      ui.personalDraft = "";
      Store.save(DB); renderPersonal();
      setTimeout(function () { const ni = document.querySelector(".personal-compose .text-input"); if (ni) ni.focus(); }, 0);
    }
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); add(); } });
    const addBtn = el('<button class="primary-btn" type="button" style="margin-top:0">＋ Add</button>');
    addBtn.onclick = add;
    box.appendChild(inp); box.appendChild(addBtn);
    c.appendChild(box);
    // today's progress
    const doneCount = p.items.filter(function (it) { return it.doneDate === today; }).length;
    if (p.items.length) c.appendChild(el('<div class="personal-progress">' + (doneCount === p.items.length ? "🎉 All " + p.items.length + " done today!" : doneCount + " of " + p.items.length + " done today") + "</div>"));
    // the list
    const list = el('<div class="personal-list"></div>');
    if (!p.items.length) list.appendChild(el('<div class="empty-state">Nothing here yet — add your first reminder above ☝️</div>'));
    p.items.forEach(function (it) {
      const done = it.doneDate === today;
      const row = el('<div class="personal-item' + (done ? " done" : "") + '"></div>');
      const chk = el('<button class="personal-check" type="button" title="' + (done ? "Un-check for today" : "Done for today") + '">' + (done ? "✅" : "⬜") + "</button>");
      chk.onclick = function () {
        const live = personalData().items.find(function (x) { return x.id === it.id; }) || it;
        live.doneDate = done ? null : today; live._t = Date.now(); personalRowSave(live); Store.save(DB); renderPersonal();
      };
      const txt = el('<span class="personal-text"></span>'); txt.textContent = it.text;
      const rm = el('<button class="personal-rm" type="button" title="Remove this reminder">✕</button>');
      rm.onclick = function () {
        delTomb("personal", it.id); personalRowDelete(it.id);
        const lp = personalData(); lp.items = lp.items.filter(function (x) { return x.id !== it.id; });
        Store.save(DB); renderPersonal();
      };
      row.appendChild(chk); row.appendChild(txt); row.appendChild(rm);
      list.appendChild(row);
    });
    c.appendChild(list);
  }

  function backToRecent() {
    // close any open popup (recap demo, etc.) so it doesn't linger
    document.querySelectorAll(".modal:not([id])").forEach(function (o) { if (o.parentNode) o.parentNode.removeChild(o); });
    ui._fromRecent = false; ui.view = "recent"; render();
  }
  // floating "← Recent" button while you're viewing something you jumped to from the Recent screen
  function updateRecentBack() {
    let b = document.getElementById("recent-back");
    const show = ui._fromRecent && ui.view !== "recent";
    if (!show) { if (b) b.parentNode.removeChild(b); return; }
    if (!b) { b = el('<button id="recent-back" class="recent-back" type="button">← Back to Patch Notes</button>'); b.onclick = backToRecent; document.body.appendChild(b); }
  }
  function render() {
    graceIntervals.forEach(clearInterval); graceIntervals = []; // stop old countdowns before rebuild
    urgentTimers.forEach(clearInterval); urgentTimers = [];
    devStatTimers.forEach(clearInterval); devStatTimers = [];
    const _vt = $("#view-title"); if (_vt) { _vt.title = ""; _vt.removeAttribute("data-tip"); } // clear any per-view tooltip (e.g. tab creator)
    applyRoleUI(); // keep nav/role visibility current (handles live role changes)
    renderSidebar();
    applyNavOrder();
    updateNavBadges();
    document.querySelectorAll(".nav-btn").forEach(function (b) { b.classList.remove("active"); });
    if (ui.view === "recent") { renderChangelog(); }
    else if (ui.view === "command" && isAdmin()) { $("#nav-command").classList.add("active"); renderCommandCenter(); }
    else if (ui.view === "personal" && isAdmin()) { $("#nav-personal").classList.add("active"); renderPersonal(); }
    else if (ui.view === "dashboard" && isAdmin()) { $("#nav-dashboard").classList.add("active"); renderDashboard(); }
    else if (ui.view === "payments" && isAdmin()) { $("#nav-worklog").classList.add("active"); renderPayments(); }
    else if (ui.view === "assets" && (isAssetManager() || isAdmin() || isNoteTaker())) { $("#nav-assets").classList.add("active"); renderAssetManager(); }
    else if (ui.view === "acquire" && !isDev()) { $("#nav-acquire").classList.add("active"); renderAcquire(); }
    else if (ui.view === "testing" && !isDev()) { $("#nav-testing").classList.add("active"); renderTeamTesting(); }
    else if (ui.view === "urgent" && !isDev()) { $("#nav-urgent").classList.add("active"); renderUrgent(); }
    else if (ui.view === "worklog" && isAdmin()) { $("#nav-worklog").classList.add("active"); renderPayments(); }
    else if (ui.view === "worklog" && (isNoteTaker() || isAssetManager())) { $("#nav-worklog").classList.add("active"); renderWorkLog(); }
    else if (ui.view === "imagegen" && !isDev()) { $("#nav-imagegen").classList.add("active"); renderImageGen(); }
    else if (ui.view === "whiteboard" && (!isDev() || canSeeTab("nav-whiteboard"))) { $("#nav-whiteboard").classList.add("active"); renderWhiteboard(); }
    else if (ui.view === "promptfeed") { $("#nav-promptfeed").classList.add("active"); renderPromptFeed(); }
    else if (ui.view === "history" && !isDev()) { $("#nav-history").classList.add("active"); renderHistory(); }
    else if (ui.view === "rejections" && !isDev()) { $("#nav-rejections").classList.add("active"); renderRejections(); }
    else if (ui.view === "leaderboard" && !isDev()) { $("#nav-leaderboard").classList.add("active"); renderLeaderboard(); }
    else if (ui.view === "devboard" && (isAdmin() || isDev())) { $("#nav-devboard").classList.add("active"); renderDevBoard(); }
    else if (ui.view === "assetreq" && canSeeTab("nav-assetreq") && !isAdmin()) { $("#nav-assetreq").classList.add("active"); renderAssetReq(); }
    else if (ui.view === "devstats" && canSeeTab("nav-devstats") && !isAdmin()) { $("#nav-devstats").classList.add("active"); renderDevStats(); }
    else if (ui.view === "settings" && isAdmin()) { $("#nav-settings").classList.add("active"); renderSettings(); }
    else if (ui.view === "notes" && isDev()) { renderNotes(); } // dev viewing a shared note tab
    else if (isDev()) { ui.view = "devboard"; $("#nav-devboard").classList.add("active"); renderDevBoard(); }
    else { ui.view = "notes"; $("#nav-notes").classList.add("active"); renderNotes(); }

    // if the matching left-side tab was renamed, show that same name in the page header too
    // (skip Notes — its header is the specific note-tab's name, not the sidebar label)
    if (ui.view !== "notes") {
      const _navForView = "nav-" + ui.view;
      if (navLabels()[_navForView] && document.getElementById(_navForView)) $("#view-title").textContent = navLabel(_navForView);
    }
    updateInfoBtn();
    updateRecentBack();
    renderViewAsBar();
    { const lbTop = $("#top-leaderboard"); if (lbTop) lbTop.classList.toggle("on", ui.view === "leaderboard"); }
    renderPinnedTabs();
    // slide the main screen in when you switch tabs (not on every little re-render)
    if (ui.view !== _lastView) {
      _lastView = ui.view;
      const vc = $("#view-container");
      if (vc) { vc.classList.remove("view-anim"); void vc.offsetWidth; vc.classList.add("view-anim"); }
    }
    // record location history for the Backspace "go back" shortcut
    const snap = navSnapshot();
    if (!_navBack) {
      const top = _navHist[_navHist.length - 1];
      if (!top || navKey(top) !== navKey(snap)) _navHist.push(snap);
      if (_navHist.length > 50) _navHist.shift();
    }
    _navBack = false;
    // keep detail modal fresh if open
    if (ui.openNoteId && !$("#detail-modal").classList.contains("hidden")) {
      if (!noteById(ui.openNoteId)) closeDetail();
    }
  }
  let _lastView = null;
  // ---- Backspace = go back to the previous place you were ----
  let _navHist = [], _navBack = false;
  function navSnapshot() { return { view: ui.view, tabId: ui.tabId, devGame: ui.devGame, amTab: ui.amTab, wbGame: ui.wbGame, histFilter: ui.histFilter }; }
  function navKey(s) { return [s.view, s.tabId || "", s.devGame || "", s.amTab || "", s.wbGame || ""].join("|"); }
  function navBack() {
    if (_navHist.length < 2) return;
    _navHist.pop(); // drop current location
    const prev = _navHist[_navHist.length - 1];
    _navBack = true;
    ui.view = prev.view; ui.tabId = prev.tabId; ui.devGame = prev.devGame; ui.amTab = prev.amTab; ui.wbGame = prev.wbGame; ui.histFilter = prev.histFilter;
    render();
  }
  // ℹ️ Info button (per-tab training video link)
  // a tab can have several training videos (Part 1, Part 2…). Old single-string links auto-upgrade.
  function infoLinksFor(key) {
    const raw = (DB.settings.infoLinks || {})[key];
    if (!raw) return [];
    if (typeof raw === "string") return raw.trim() ? [{ label: "Part 1", url: raw.trim() }] : [];
    if (Array.isArray(raw)) return raw.filter(function (x) { return x && x.url; });
    return [];
  }
  function setInfoLinks(key, arr) {
    DB.settings.infoLinks = DB.settings.infoLinks || {};
    if (!arr || !arr.length) delete DB.settings.infoLinks[key]; else DB.settings.infoLinks[key] = arr;
  }
  function addInfoPart(key) {
    uiPrompt({ title: "Training video link", label: "Paste a Google Drive link. Add several and they show as Part 1, Part 2…", value: "", placeholder: "https://drive.google.com/...", okLabel: "Add" }, function (v) {
      v = (v || "").trim(); if (!v) return;
      const arr = infoLinksFor(key); arr.push({ label: "Part " + (arr.length + 1), url: v });
      setInfoLinks(key, arr); Store.save(DB); render();
    });
  }
  function updateInfoBtn() {
    const btn = $("#info-btn"); if (!btn) return;
    const key = ui.view || "notes";
    const links = infoLinksFor(key);
    if (links.length) {
      btn.classList.remove("hidden"); btn.textContent = "ℹ️ Info" + (links.length > 1 ? " (" + links.length + ")" : "");
      btn.onclick = function () {
        if (links.length === 1 && !isAdmin()) { window.open(links[0].url, "_blank", "noopener"); return; }
        const items = links.map(function (l) { return { label: "▶ " + (l.label || "Video"), onClick: function () { window.open(l.url, "_blank", "noopener"); } }; });
        if (isAdmin()) items.push({ label: "➕ Add another part", onClick: function () { addInfoPart(key); } });
        const r = btn.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, items);
      };
    } else {
      // no "ℹ️ Add info" button cluttering the top of every view — admins add training videos
      // from Settings → Training videos (Info links). The ℹ️ Info button still shows where a link exists.
      btn.classList.add("hidden");
    }
  }

  /* =====================================================================
     INIT
     ===================================================================== */
  const THEME_KEY = "teamNotes.theme";
  function currentTheme() { return document.documentElement.getAttribute("data-theme") || "dark"; }
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    const btn = document.getElementById("theme-toggle");
    if (btn) btn.textContent = theme === "light" ? "🌙" : "☀️";
  }
  function loadTheme() { applyTheme("dark"); } // app stays dark — no toggle

  // the version THIS device is running (read from the app.js?v= tag) — so you can spot a device on old code
  const APP_VERSION = (function () { try { const s = document.querySelector('script[src*="app.js?v="]'); const m = s && s.src.match(/[?&]v=([\w.\-]+)/); return m ? m[1] : "?"; } catch (e) { return "?"; } })();
  function init() {
    loadTheme();
    { const v = document.getElementById("app-version"); if (v) v.textContent = "v" + APP_VERSION; }
    console.log("[Team Notes] running version " + APP_VERSION);
    setupLogin();
    setupDrawModal();
    $("#search-btn").onclick = openSearch;
    // 🔗 copy a link to wherever you are right now (a tab, Image Generation, Asset Manager…) for Discord
    const linkBtn = $("#link-btn");
    if (linkBtn) linkBtn.onclick = function () { copyLink(deepLinkFor(currentDeepTarget()), "opens " + (ui.view === "notes" && ui.tabId ? "“" + (tabName(ui.tabId) || "this tab") + "”" : "this page")); };

    // mobile off-canvas sidebar
    const appEl = document.querySelector(".app");
    function toggleSidebar() { appEl.classList.toggle("sidebar-open"); }
    window.closeSidebar = function () { appEl.classList.remove("sidebar-open"); };
    $("#menu-toggle").onclick = toggleSidebar;
    $("#sidebar-scrim").onclick = window.closeSidebar;
    // tapping any nav item or tab closes the drawer on mobile
    document.querySelector(".sidebar").addEventListener("click", function (e) {
      if (e.target.closest(".nav-btn, .tab-item")) window.closeSidebar();
    });

    $("#add-tab-btn").onclick = addTab;
    $("#nav-command").onclick = function () { if (!isAdmin()) return; ui.view = "command"; render(); };
    $("#nav-personal").onclick = function () { if (!isAdmin()) return; ui.view = "personal"; render(); };
    $("#nav-notes").onclick = function () { if (isDev()) return; ui.view = "notes"; if (!ui.tabId) ui.tabId = firstTabId(); render(); };
    $("#nav-imagegen").onclick = function () { if (isDev()) return; ui.view = "imagegen"; render(); };
    $("#nav-whiteboard").onclick = function () { if (isDev() && !canSeeTab("nav-whiteboard")) return; ui.view = "whiteboard"; render(); };
    $("#nav-promptfeed").onclick = function () { ui.view = "promptfeed"; render(); };
    $("#nav-worklog").onclick = function () { if (!(isNoteTaker() || isAssetManager() || isAdmin())) return; ui.view = "worklog"; render(); };
    $("#nav-history").onclick = function () { if (isDev()) return; ui.view = "history"; render(); };
    $("#nav-rejections").onclick = function () { if (isDev()) return; ui.view = "rejections"; render(); };
    $("#nav-leaderboard").onclick = function () { if (isDev()) return; ui.view = "leaderboard"; render(); };
    $("#top-leaderboard").onclick = function () { if (isDev()) return; ui.view = "leaderboard"; render(); };
    $("#nav-dashboard").onclick = function () { if (!isAdmin()) return; ui.view = "dashboard"; render(); };
    $("#nav-assets").onclick = function () { if (!(isAssetManager() || isAdmin() || isNoteTaker())) return; ui.view = "assets"; render(); };
    $("#nav-acquire").onclick = function () { if (isDev()) return; ui.view = "acquire"; render(); };
    $("#nav-testing").onclick = function () { if (isDev()) return; ui.view = "testing"; render(); };
    $("#nav-urgent").onclick = function () { if (isDev()) return; ui.view = "urgent"; render(); };
    $("#nav-devboard").onclick = function () { if (!(isAdmin() || isDev())) return; ui.view = "devboard"; render(); };
    $("#nav-assetreq").onclick = function () { if (isAdmin() || !canSeeTab("nav-assetreq")) return; ui.view = "assetreq"; render(); };
    $("#nav-devstats").onclick = function () { if (isAdmin() || !canSeeTab("nav-devstats")) return; ui.view = "devstats"; render(); };
    $("#nav-settings").onclick = function () { if (!isAdmin()) return; ui.view = "settings"; render(); };
    $("#recap-btn").onclick = function () { showProducerRecap("force"); };
    $("#logout-btn").onclick = async function () { await sb.auth.signOut(); };
    $("#user-name-label").onclick = openProfileModal;
    $("#user-dot").onclick = openProfileModal;
    $("#detail-close").onclick = closeDetail;
    $("#detail-modal").addEventListener("click", function (e) { if (e.target.id === "detail-modal") closeDetail(); });
    $("#edit-close").onclick = closeEditModal;
    $("#edit-modal").addEventListener("click", function (e) { if (e.target.id === "edit-modal") closeEditModal(); });
    $("#lightbox").onclick = function () { $("#lightbox").classList.add("hidden"); };
    // right-click anywhere to jump back to Recent (only when you came from it; skips items with their own menu)
    document.addEventListener("contextmenu", function (e) {
      if (!ui._fromRecent || ui.view === "recent") return;
      if (e.defaultPrevented) return; // a card/note already showed its own right-click menu
      e.preventDefault(); backToRecent();
    });
    // leaving via the sidebar ends the "from Recent" trail
    const sideEl = document.querySelector(".sidebar");
    if (sideEl) sideEl.addEventListener("click", function () { ui._fromRecent = false; }, true);
    document.addEventListener("keydown", function (e) {
      // Ctrl/Cmd+Z undoes the last stroke while the drawing tool is open
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "z" || e.key === "Z") && !$("#draw-modal").classList.contains("hidden")) {
        e.preventDefault(); undoDraw(); return;
      }
      // Ctrl/Cmd+Z undoes the last whiteboard move / resize / add / delete
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "z" || e.key === "Z") && ui.view === "whiteboard" && me) {
        const t = e.target;
        if (t && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
        e.preventDefault(); wbUndo(); return;
      }
      // Ctrl/Cmd+K opens global search
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault(); if (me && !$("#app").classList.contains("hidden") && !document.querySelector(".modal:not(.hidden)")) openSearch();
        return;
      }
      // Backspace = go back to the previous place (unless typing or a dialog is open)
      if (e.key === "Backspace" && me && !$("#app").classList.contains("hidden")) {
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        if (document.querySelector(".modal:not(.hidden)")) return; // a dialog/popup is open
        e.preventDefault(); navBack(); return;
      }
      if (e.key !== "Escape") return;
      closeContextMenu();
      if (!$("#draw-modal").classList.contains("hidden")) return closeDrawModal();
      if (!$("#lightbox").classList.contains("hidden")) return $("#lightbox").classList.add("hidden");
      if (!$("#detail-modal").classList.contains("hidden")) return closeDetail();
      if (!$("#edit-modal").classList.contains("hidden")) return closeEditModal();
    });

    // paste an image: Image Generation → composer; Whiteboard → onto the canvas
    document.addEventListener("paste", function (e) {
      if (!me) return;
      if (e.target && (e.target.tagName === "TEXTAREA" || e.target.isContentEditable)) return; // let text fields handle their own paste
      let sink = null;
      if (ui.view === "imagegen" && _igComposer) sink = function (d) { _igComposer.addImageDataURL(d); };
      else if (ui.view === "whiteboard") sink = function (d) { wbAddImage(d); };
      if (!sink) return;
      const items = (e.clipboardData || {}).items || [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image") === 0) {
          e.preventDefault();
          const r = new FileReader();
          r.onload = function (ev) { sink(ev.target.result); };
          r.readAsDataURL(items[i].getAsFile());
          return;
        }
      }
    });

    // Auth: react to login/logout, then check for an existing session

    sb.auth.onAuthStateChange(function (event, session) {
      if (session && session.user) { startSession(session.user); return; }
      // only drop to the login screen on an actual sign-out — never on the brief null
      // before the saved session is restored (that caused the "click log in again" flash)
      if (event === "SIGNED_OUT") showLogin();
    });
    sb.auth.getSession().then(function (res) {
      const session = res.data && res.data.session;
      if (session && session.user) startSession(session.user); // already signed in → straight in
      else showLogin();
    }, function () { showLogin(); }); // session check failed outright → at least show the login screen

    // watchdog: if we're STILL on the boot splash after 12s, the server isn't answering
    // (Supabase outage, dead wifi…). Say so instead of spinning forever, and keep retrying.
    setTimeout(function () {
      const splash = $("#boot-splash");
      if (!splash || splash.classList.contains("hidden")) return;
      if (splash.querySelector(".boot-msg")) return;
      const msg = el('<div class="boot-msg"><b>⚠️ Can’t reach the server</b><br>The database isn’t answering — it may be a temporary outage on their side (not your account, and nothing is lost).<br>This retries by itself every 45 seconds.</div>');
      const btn = el('<button class="primary-btn" type="button" style="margin-top:14px">🔄 Retry now</button>');
      btn.onclick = function () { location.reload(); };
      msg.appendChild(btn);
      splash.appendChild(msg);
      setInterval(function () { if (!splash.classList.contains("hidden")) location.reload(); }, 45000); // only while STILL stuck — never reload a recovered session
    }, 12000);
  }

  init();
})();
