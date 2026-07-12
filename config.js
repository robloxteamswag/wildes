// =====================================================================
// 🧪 SANDBOX config — NO cloud, NO real database, NOTHING shared.
//
// This file replaces the real Supabase connection with a fake one that
// stores everything in THIS BROWSER's localStorage. app.js is untouched
// and identical to the real app, so you can tweak features here and port
// the changes back by copying the same edits over.
//
// What that means in practice:
//   • You're auto-logged-in as "Sandbox Admin" (any email/password also works).
//   • All data (notes, talent, everything) lives only in this browser.
//     Clear site data = factory reset. Nothing ever touches the real app.
//   • No teammates / no live sync (there's no server), pasted images are
//     stored raw in the browser (~5-10MB budget — don't paste 50 screenshots).
//   • The Roblox thumbnail helper (/api/game-thumb) doesn't exist locally,
//     so paste-a-link auto-thumbnails quietly do nothing. Everything else works.
// =====================================================================
(function () {
  const LS_KEY = "teamnotes-sandbox-db";
  const now = function () { return new Date().toISOString(); };
  const ADMIN = { id: "sandbox-admin", email: "admin@sandbox.local" };

  // ---- the "database": plain tables in localStorage ----
  function freshDB() {
    return {
      tables: {
        profiles: [{ id: ADMIN.id, name: "Sandbox Admin", email: ADMIN.email, role: "admin", roles: ["admin"], approved: true, color: "#e8b04b", game_ids: [], hourly_rate: 0, favorite: false, created_at: now() }],
        games: [{ id: "g-sandbox", name: "Sandbox Game", created_at: now() }],
        tabs: [{ id: "t-sandbox", game_id: "g-sandbox", name: "First tab", position: 1, created_at: now() }],
        notes: [], time_entries: [], note_comments: [],
        app_settings: [{ id: 1, data: { rates: {} } }],
        am_deletions: [], am_items: [], notif_dismissed: []
      },
      storage: {} // uploaded "files" as data URLs, keyed by path
    };
  }
  let DB;
  try { DB = JSON.parse(localStorage.getItem(LS_KEY)) || freshDB(); } catch (e) { DB = freshDB(); }
  if (!DB.tables) DB = freshDB();
  function persist() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(DB)); }
    catch (e) { console.warn("🧪 sandbox: browser storage is full — delete some pasted images or clear site data", e); }
  }
  persist();

  function rowsOf(name) { DB.tables[name] = DB.tables[name] || []; return DB.tables[name]; }
  function pkMatch(name, a, b) {
    if (name === "notif_dismissed") return a.user_id === b.user_id && a.notif_key === b.notif_key;
    return a.id === b.id;
  }

  // ---- query builder: supports exactly the patterns app.js uses ----
  function table(name) {
    const st = { op: "select", filters: [], inFilter: null, patch: null, rows: null, opts: null, single: false };
    function matches(row) {
      for (const f of st.filters) { if (row[f[0]] !== f[1]) return false; }
      if (st.inFilter && st.inFilter[1].indexOf(row[st.inFilter[0]]) < 0) return false;
      return true;
    }
    function exec() {
      const arr = rowsOf(name);
      if (st.op === "select") {
        const out = arr.filter(matches).map(function (r) { return JSON.parse(JSON.stringify(r)); });
        return Promise.resolve({ data: st.single ? (out[0] || null) : out, error: null });
      }
      if (st.op === "upsert") {
        const list = Array.isArray(st.rows) ? st.rows : [st.rows];
        list.forEach(function (row) {
          const cur = arr.find(function (r) { return pkMatch(name, r, row); });
          if (cur) { if (!(st.opts && st.opts.ignoreDuplicates)) Object.assign(cur, JSON.parse(JSON.stringify(row))); }
          else arr.push(JSON.parse(JSON.stringify(row)));
        });
        persist();
        return Promise.resolve({ data: list, error: null });
      }
      if (st.op === "update") {
        arr.forEach(function (r) { if (matches(r)) Object.assign(r, JSON.parse(JSON.stringify(st.patch))); });
        persist();
        return Promise.resolve({ data: null, error: null });
      }
      if (st.op === "delete") {
        DB.tables[name] = arr.filter(function (r) { return !matches(r); });
        persist();
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    }
    const api = {
      select: function () { st.op = "select"; return api; },
      order: function () { return api; },              // arrays keep insertion order — close enough locally
      eq: function (c, v) { st.filters.push([c, v]); return api; },
      in: function (c, vals) { st.inFilter = [c, vals]; return api; },
      maybeSingle: function () { st.single = true; return api; },
      upsert: function (rows, opts) { st.op = "upsert"; st.rows = rows; st.opts = opts; return api; },
      update: function (patch) { st.op = "update"; st.patch = patch; return api; },
      delete: function () { st.op = "delete"; return api; },
      then: function (res, rej) { return exec().then(res, rej); },
      catch: function (fn) { return exec().catch(fn); }
    };
    return api;
  }

  // ---- auth: auto-login as Sandbox Admin; any email/password also "works" ----
  function userFor(email) {
    const clean = String(email || "").trim().toLowerCase() || ADMIN.email;
    if (clean === ADMIN.email) return { id: ADMIN.id, email: clean, user_metadata: {} };
    let h = 0; for (let i = 0; i < clean.length; i++) h = (h * 31 + clean.charCodeAt(i)) >>> 0;
    return { id: "sandbox-u-" + h.toString(36), email: clean, user_metadata: {} };
  }
  function session() {
    const raw = localStorage.getItem("teamnotes-sandbox-user");
    const u = raw ? JSON.parse(raw) : userFor(ADMIN.email);
    return { user: u };
  }
  const auth = {
    getSession: function () { return Promise.resolve({ data: { session: localStorage.getItem("teamnotes-sandbox-out") ? null : session() }, error: null }); },
    onAuthStateChange: function (cb) {
      setTimeout(function () { try { cb("SIGNED_IN", localStorage.getItem("teamnotes-sandbox-out") ? null : session()); } catch (e) {} }, 0);
      return { data: { subscription: { unsubscribe: function () {} } } };
    },
    signInWithPassword: function (o) {
      const u = userFor(o && o.email);
      localStorage.setItem("teamnotes-sandbox-user", JSON.stringify(u));
      localStorage.removeItem("teamnotes-sandbox-out");
      return Promise.resolve({ data: { user: u, session: { user: u } }, error: null });
    },
    signUp: function (o) {
      const u = userFor(o && o.email);
      if (o && o.options && o.options.data && o.options.data.name) u.user_metadata = { name: o.options.data.name };
      localStorage.setItem("teamnotes-sandbox-user", JSON.stringify(u));
      localStorage.removeItem("teamnotes-sandbox-out");
      return Promise.resolve({ data: { user: u, session: { user: u } }, error: null });
    },
    signOut: function () { localStorage.setItem("teamnotes-sandbox-out", "1"); localStorage.removeItem("teamnotes-sandbox-user"); return Promise.resolve({ error: null }); },
    updateUser: function () { return Promise.resolve({ data: {}, error: null }); }
  };

  // ---- storage: "uploads" become data URLs kept in localStorage ----
  const storage = {
    from: function () {
      return {
        upload: function (path, blob) {
          return new Promise(function (resolve) {
            const r = new FileReader();
            r.onload = function (ev) { DB.storage[path] = ev.target.result; persist(); resolve({ data: { path: path }, error: null }); };
            r.onerror = function () { resolve({ data: null, error: { message: "sandbox read failed" } }); };
            r.readAsDataURL(blob);
          });
        },
        getPublicUrl: function (path) { return { data: { publicUrl: DB.storage[path] || "data:," } }; }
      };
    }
  };

  // ---- realtime: no server, no teammates. Presence shows just YOU so "Online now" still works ----
  function channel() {
    const tracked = {}, handlers = [];
    function fire() { handlers.forEach(function (h) { try { h(); } catch (e) {} }); }
    const ch = {
      on: function () { for (let i = 0; i < arguments.length; i++) { if (typeof arguments[i] === "function") handlers.push(arguments[i]); } return ch; },
      subscribe: function (cb) { if (cb) setTimeout(function () { try { cb("SUBSCRIBED"); } catch (e) {} }, 0); return ch; },
      track: function (obj) { if (obj && obj.id) tracked[obj.id] = [obj]; setTimeout(fire, 0); return Promise.resolve("ok"); }, // presence "sync" → you show as online
      untrack: function () { return Promise.resolve("ok"); },
      presenceState: function () { return tracked; },
      unsubscribe: function () { return Promise.resolve("ok"); }
    };
    return ch;
  }

  window.SUPABASE_URL = "sandbox://local";
  window.SUPABASE_KEY = "sandbox";
  window.sb = { from: table, auth: auth, storage: storage, channel: channel };

  // make it impossible to confuse this tab with the real app
  document.title = "🧪 Team Notes SANDBOX";
  const badge = document.createElement("div");
  badge.textContent = "🧪 SANDBOX — local only, nothing is shared";
  badge.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:99999;background:#7a4dd8;color:#fff;font:700 12px/1 system-ui;padding:8px 14px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.4);pointer-events:none;opacity:.92";
  document.body.appendChild(badge);
})();
