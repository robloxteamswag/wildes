# 🧪 Team Notes SANDBOX

A full copy of the Team Notes app with **zero connection to the real thing**. Break it, tweak it, wipe it — the masterpiece never feels anything.

## How to run it
Just double-click **index.html** (or right-click → Open with → your browser). No server, no login needed — you're automatically "Sandbox Admin".

## What's different from the real app
- **`config.js` is the ONLY changed file.** Instead of connecting to Supabase, it fakes the whole database inside your browser (localStorage). `app.js`, `styles.css`, `index.html` are identical to production — so any feature you build here can be ported back by making the same edits in the real repo.
- All data lives in this browser only. Different browser = different data. **Factory reset:** F12 → Application → Local Storage → delete `teamnotes-sandbox-db` (or clear site data).
- No teammates, no live sync, no pings from other people (there's no server).
- Pasted images are stored raw in the browser — budget is roughly 5–10MB total, so don't paste dozens of screenshots.
- The Roblox paste-a-link auto-thumbnail does nothing here (that helper lives on Vercel). Everything else works.
- The purple **🧪 SANDBOX** badge (bottom-left) tells you which app you're looking at. The tab title says it too.

## Porting an experiment back to the real app
1. Note the edits you made here (git diff works — this folder has its own git).
2. Make the same edits in `work roblox/notes` — through the normal preview → test → merge flow.
3. **Never copy `config.js` back.** That's the sandbox's fake database; the real one must keep its Supabase connection.

## Updating the sandbox with the real app's latest features
Copy `app.js`, `styles.css`, and `index.html` from `work roblox/notes` over the ones here (leave `config.js` alone).
