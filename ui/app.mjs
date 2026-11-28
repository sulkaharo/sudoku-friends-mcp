import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

/* globals drawBoard, conflicts, rulesText, units, COLOURS, M, CS, esc */

const $ = (sel) => document.querySelector(sel);
const LEVELS = ["beginner", "easy", "medium", "hard"];
const LEVEL_LABEL = { beginner: "Beginner", easy: "Easy", medium: "Medium", hard: "Hard" };
const AVATAR_SWATCHES = ["#5aa06a", "#3f86c6", "#d59a2c", "#c8513b", "#7a4fb0", "#2750c9", "#2e8b57", "#b85c38"];
const AVATAR_ICONS = ["🦊", "🦉", "🐙", "🐝", "🐢", "🦋", "🐧", "🦁", "🐼", "🐸", "🦄", "🐬"];

// Unified host bridge: uses ChatGPT Apps SDK (window.openai Skybridge) when hosted in
// ChatGPT, and @modelcontextprotocol/ext-apps (SEP-1865) when hosted in Antigravity or Claude.
function createOpenAIAdapter() {
  const adapter = {
    ontoolinput: null,
    ontoolresult: null,
    onhostcontextchanged: null,
    getHostCapabilities() {
      return {
        serverTools: typeof window.openai?.callTool === "function",
        openLinks: typeof window.openai?.openExternal === "function",
      };
    },
    getHostContext() {
      return { theme: window.openai?.theme || "light" };
    },
    async callServerTool({ name, arguments: args }) {
      const res = await window.openai.callTool(name, args || {});
      return res?.structuredContent ? res : { structuredContent: res };
    },
    async openLink({ url }) {
      if (typeof window.openai?.openExternal === "function") {
        await window.openai.openExternal({ href: url });
      }
    },
    async connect() {
      const deliver = () => {
        if (window.openai?.theme) adapter.onhostcontextchanged?.({ theme: window.openai.theme });
        const out = window.openai?.toolOutput;
        if (out?.puzzle) adapter.ontoolresult?.({ structuredContent: out });
        else if (out?.structuredContent?.puzzle) adapter.ontoolresult?.(out);
      };
      window.addEventListener("openai:set_globals", deliver);
      deliver();
    },
  };
  return adapter;
}

const app = typeof window.openai !== "undefined"
  ? createOpenAIAdapter()
  : new App({ name: "Sudoku & Friends", version: "0.2.0" }, {});

const state = {
  view: "journey", // journey | library | friends
  data: null,
  board: new Array(81).fill(0),
  corner: new Array(81).fill(0),
  centre: new Array(81).fill(0),
  colour: new Array(81).fill(0),
  sel: new Set(),
  cursor: 40,
  mode: "digit",
  undo: [],
  redo: [],
  wrong: new Set(),
  stepCells: [],
  hintLevel: 0,
  hintMsg: null,
  hintKind: null,
  elapsed: 0,
  startedAt: 0,
  solved: false,
  busy: false,
  // Journey + Social
  journeyData: null,
  socialData: null,
  socialNotice: null,
  socialError: null,
  chosenAvatar: 0,
};

let saveTimer = null;
let dragging = false;

const empty81 = () => new Array(81).fill(0);
const isGiven = (c) => !!state.data && state.data.puzzle.givens[c] > 0;
const digitAt = (c) => (state.data && state.data.puzzle.givens[c]) || state.board[c] || 0;
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const elapsedNow = () => state.elapsed + (state.startedAt ? (Date.now() - state.startedAt) / 1000 : 0);

function avatarBadge(avatarIndex, name = "") {
  const k = Math.max(0, avatarIndex | 0);
  const bg = AVATAR_SWATCHES[k % AVATAR_SWATCHES.length];
  const icon = AVATAR_ICONS[k % AVATAR_ICONS.length];
  return `<span class="av-badge" style="background:${bg}" title="${esc(name)}">${icon}</span>`;
}

function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

// ---------------------------------------------------------------- navigation
function setView(view, { refresh = true } = {}) {
  const v = view === "play" ? "library" : view;
  state.view = v;
  for (const btn of document.querySelectorAll(".nav-tab")) {
    btn.setAttribute("aria-selected", String(btn.dataset.view === v));
  }
  $("#view-journey").hidden = v !== "journey";
  $("#view-library").hidden = v !== "library";
  $("#view-friends").hidden = v !== "friends";

  if (refresh && v === "journey") loadJourney();
  if (refresh && v === "friends") loadSocial();
}

// ---------------------------------------------------------------- board helpers
function peersOf(c) {
  const out = new Set();
  const p = state.data?.puzzle;
  if (!p) return out;
  for (const u of units(p)) if (u.includes(c)) u.forEach((x) => out.add(x));
  for (const cl of p.clues || []) {
    if (cl.type === "cage" && cl.cells.includes(c)) cl.cells.forEach((x) => out.add(x));
  }
  out.delete(c);
  return out;
}

function snap() {
  return JSON.stringify([state.board, state.corner, state.centre, state.colour]);
}

function restoreSnap(s) {
  const [b, co, ce, cl] = JSON.parse(s);
  state.board = b;
  state.corner = co;
  state.centre = ce;
  state.colour = cl;
}

function scheduleSave() {
  if (!state.data) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const d = state.data;
    if (!d) return;
    app
      .callServerTool({
        name: "app_save_progress",
        arguments: {
          puzzleId: d.puzzleId,
          board: state.board,
          corner: state.corner,
          centre: state.centre,
          colour: state.colour,
          elapsed: Math.round(elapsedNow()),
          solved: state.solved,
        },
      })
      .catch(() => {});
  }, 180);
}

function loadPayload(payload) {
  if (!payload?.puzzle) return;
  state.data = payload;
  const saved = payload.savedState;
  state.board = saved?.board?.length === 81 ? [...saved.board] : empty81();
  state.corner = saved?.corner?.length === 81 ? [...saved.corner] : empty81();
  state.centre = saved?.centre?.length === 81 ? [...saved.centre] : empty81();
  state.colour = saved?.colour?.length === 81 ? [...saved.colour] : empty81();
  state.elapsed = saved?.elapsed || 0;
  state.solved = !!saved?.solved;
  state.startedAt = state.solved ? 0 : Date.now();
  state.sel = new Set();
  state.cursor = 40;
  state.undo = [];
  state.redo = [];
  state.wrong = new Set();
  state.stepCells = [];
  state.hintLevel = 0;
  state.hintMsg = null;
  state.hintKind = null;
  state.busy = false;

  $("#loading").hidden = true;
  $("#app-shell").hidden = false;
  renderChrome();
  renderBoard();
  renderHintBox();
  setView(payload.initialView || "library", { refresh: (payload.initialView || "library") !== "library" });
}

function renderChrome() {
  const d = state.data;
  if (!d) return;
  $("#puzzle-name").textContent = d.name;
  const badge = $("#tier-badge");
  badge.textContent = d.levelLabel;
  badge.dataset.tier = String(d.tier || 2);
  $("#givens-meta").textContent =
    d.givensCount === 0 ? "0 givens" : `${d.givensCount} given${d.givensCount === 1 ? "" : "s"}`;

  const sel = $("#variant-select");
  if (Array.isArray(d.picker) && d.picker.length) {
    const groups = { themed: [], taster: [], tricky: [] };
    for (const item of d.picker) (groups[item.set] ||= []).push(item);
    const labels = { themed: "Themed", taster: "Taster (80)", tricky: "Tricky" };
    sel.innerHTML = Object.entries(groups)
      .filter(([, arr]) => arr.length)
      .map(
        ([s, arr]) =>
          `<optgroup label="${labels[s] || s}">${arr
            .map((t) => {
              const val = `${t.set}::${t.name}`;
              const selected = t.set === d.set && t.name === d.name ? " selected" : "";
              return `<option value="${esc(val)}"${selected}>${esc(t.name)}</option>`;
            })
            .join("")}</optgroup>`
      )
      .join("");
  }

  const lvBar = $("#level-pills");
  const avail = d.availableLevels || [d.level];
  lvBar.innerHTML = LEVELS.filter((lv) => avail.includes(lv))
    .map(
      (lv) =>
        `<button type="button" class="lv-pill" data-lv="${lv}" aria-pressed="${lv === d.level}">${LEVEL_LABEL[lv]}</button>`
    )
    .join("");

  const blurbEl = $("#rules-blurb");
  blurbEl.textContent = d.blurb || "";
  blurbEl.hidden = !d.blurb;
  const guidesEl = $("#rules-guides");
  if (guidesEl) guidesEl.innerHTML = typeof ruleExamplesHtml === "function" ? ruleExamplesHtml(d.puzzle) : "";
  $("#rules-full").textContent = rulesText({ puzzle: d.puzzle });

  const webBtn = $("#btn-web");
  const promo = $("#journey-promo");
  const caps = app.getHostCapabilities();
  webBtn.hidden = !(caps?.openLinks && d.webUrl);
  if (promo) promo.hidden = !(caps?.openLinks && d.sourceBaseUrl);

  $("#solved-banner").hidden = !state.solved;
  renderModeButtons();
  renderKeypad();
  updateTimer();
}

function renderModeButtons() {
  for (const btn of document.querySelectorAll(".mode-btn")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.mode === state.mode));
  }
}

function renderKeypad() {
  const kp = $("#keypad");
  kp.className = `keypad mode-${state.mode}`;
  kp.innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    .map((d) => {
      if (state.mode === "colour") {
        return `<button type="button" data-d="${d}" title="Colour ${d}"><span class="sw" style="background:${COLOURS[d - 1]}"></span></button>`;
      }
      return `<button type="button" data-d="${d}">${d}</button>`;
    })
    .join("");
}

function renderBoard() {
  const d = state.data;
  if (!d) return;
  const bad = conflicts(d.puzzle, digitAt);
  $("#board").innerHTML = drawBoard({
    puzzle: d.puzzle,
    digitAt,
    isGiven,
    colour: state.colour,
    corner: state.corner,
    centre: state.centre,
    sel: state.sel,
    cursor: state.cursor,
    stepCells: state.stepCells,
    wrong: state.wrong,
    sight: new Set(),
    bad,
    pen: null,
  });
}

function renderHintBox() {
  const box = $("#hint-box");
  if (!state.hintMsg) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.className = `hint-box ${state.hintKind === "mistake" ? "bad" : state.hintKind === "solved" ? "good" : ""}`;
  $("#hint-text").textContent = state.hintMsg;
  const moreBtn = $("#btn-hint-more");
  moreBtn.hidden = !(state.hintKind === "hint" && state.hintLevel < 3);
  if (state.hintLevel === 1) moreBtn.textContent = "Explain";
  else if (state.hintLevel === 2) moreBtn.textContent = "Reveal";
}

function updateTimer() {
  $("#timer").textContent = fmtTime(elapsedNow());
}

setInterval(() => {
  if (state.data && !state.solved && state.startedAt && state.view === "library") updateTimer();
}, 1000);

// ---------------------------------------------------------------- mutations
function mutate(fn) {
  if (!state.data || state.solved) return;
  const before = snap();
  fn();
  if (snap() !== before) {
    state.undo.push(before);
    if (state.undo.length > 300) state.undo.shift();
    state.redo = [];
    state.wrong.clear();
    state.stepCells = [];
    state.hintLevel = 0;
    state.hintMsg = null;
    state.hintKind = null;
    renderHintBox();
    scheduleSave();
    maybeAutoCheckSolved();
  }
  renderBoard();
}

function maybeAutoCheckSolved() {
  for (let i = 0; i < 81; i++) if (!digitAt(i)) return;
  if (conflicts(state.data.puzzle, digitAt).size > 0) return;
  runCheck(true);
}

function enterDigit(d, modeOverride) {
  const mode = modeOverride || state.mode;
  const cells = [...state.sel];
  if (!cells.length) return;
  mutate(() => {
    if (mode === "digit") {
      const editable = cells.filter((c) => !isGiven(c));
      if (!editable.length) return;
      const allSame = editable.every((c) => state.board[c] === d);
      for (const c of editable) {
        state.board[c] = allSame ? 0 : d;
        if (!allSame) {
          for (const q of peersOf(c)) {
            state.corner[q] &= ~(1 << d);
            state.centre[q] &= ~(1 << d);
          }
        }
      }
    } else {
      const arr = mode === "corner" ? state.corner : mode === "centre" ? state.centre : state.colour;
      const targets = mode === "colour" ? cells : cells.filter((c) => !digitAt(c));
      if (!targets.length) return;
      const allHave = targets.every((c) => arr[c] & (1 << d));
      for (const c of targets) arr[c] = allHave ? arr[c] & ~(1 << d) : arr[c] | (1 << d);
    }
  });
}

function eraseCells() {
  const cells = [...state.sel];
  if (!cells.length) return;
  mutate(() => {
    const withDigit = cells.filter((c) => !isGiven(c) && state.board[c]);
    if (withDigit.length) { withDigit.forEach((c) => (state.board[c] = 0)); return; }
    const withMarks = cells.filter((c) => state.corner[c] || state.centre[c]);
    if (withMarks.length) {
      withMarks.forEach((c) => { state.corner[c] = 0; state.centre[c] = 0; });
      return;
    }
    cells.forEach((c) => (state.colour[c] = 0));
  });
}

function doUndo() {
  if (!state.undo.length || state.solved) return;
  state.redo.push(snap());
  restoreSnap(state.undo.pop());
  state.wrong.clear();
  state.stepCells = [];
  scheduleSave();
  renderBoard();
}

function doRedo() {
  if (!state.redo.length || state.solved) return;
  state.undo.push(snap());
  restoreSnap(state.redo.pop());
  state.wrong.clear();
  state.stepCells = [];
  scheduleSave();
  renderBoard();
}

// ---------------------------------------------------------------- server actions (Play)
async function switchPuzzle(args) {
  if (state.busy) return;
  state.busy = true;
  $("#status-pill").textContent = "Loading…";
  $("#status-pill").hidden = false;
  try {
    const res = await app.callServerTool({ name: "app_select_puzzle", arguments: args });
    if (res?.structuredContent) loadPayload(res.structuredContent);
  } catch (err) {
    state.hintKind = "mistake";
    state.hintMsg = `Could not load puzzle: ${err.message || err}`;
    renderHintBox();
  } finally {
    state.busy = false;
    $("#status-pill").hidden = true;
  }
}

async function runCheck(silentIfNotSolved = false) {
  if (!state.data || state.busy) return;
  state.busy = true;
  try {
    const res = await app.callServerTool({
      name: "app_check_board",
      arguments: { puzzleId: state.data.puzzleId, board: state.board },
    });
    const out = res?.structuredContent;
    if (!out) return;
    state.wrong = new Set(out.wrongCells || []);
    if (out.solved) {
      state.solved = true;
      state.elapsed = elapsedNow();
      state.startedAt = 0;
      state.hintKind = "solved";
      state.hintMsg = `Solved in ${fmtTime(state.elapsed)}!`;
      $("#solved-banner").hidden = false;
      scheduleSave();
    } else if (out.wrongCells?.length) {
      state.hintKind = "mistake";
      state.hintMsg =
        out.wrongCells.length === 1
          ? "1 cell doesn't match the solution (highlighted in red)."
          : `${out.wrongCells.length} cells don't match the solution (highlighted in red).`;
    } else if (!silentIfNotSolved) {
      state.hintKind = "good";
      state.hintMsg = `All placed digits look good! ${out.remaining} cells left.`;
    }
    renderBoard();
    renderHintBox();
  } catch (err) {
    if (!silentIfNotSolved) {
      state.hintKind = "mistake";
      state.hintMsg = `Check failed: ${err.message || err}`;
      renderHintBox();
    }
  } finally {
    state.busy = false;
  }
}

async function runHint(level) {
  if (!state.data || state.busy) return;
  state.busy = true;
  try {
    const res = await app.callServerTool({
      name: "app_get_hint",
      arguments: { puzzleId: state.data.puzzleId, board: state.board, hintLevel: level },
    });
    const out = res?.structuredContent;
    if (!out) return;
    if (out.kind === "mistake") {
      state.wrong = new Set(out.wrongCells || []);
      state.stepCells = [];
      state.hintLevel = 0;
      state.hintKind = "mistake";
      state.hintMsg = out.message;
    } else if (out.kind === "reveal" && typeof out.cell === "number" && out.digit) {
      state.wrong.clear();
      state.stepCells = [out.cell];
      state.sel = new Set([out.cell]);
      state.cursor = out.cell;
      if (!isGiven(out.cell)) {
        state.undo.push(snap());
        state.board[out.cell] = out.digit;
        for (const q of peersOf(out.cell)) {
          state.corner[q] &= ~(1 << out.digit);
          state.centre[q] &= ~(1 << out.digit);
        }
        scheduleSave();
      }
      state.hintLevel = 3;
      state.hintKind = "reveal";
      state.hintMsg = out.message;
      maybeAutoCheckSolved();
    } else {
      state.wrong.clear();
      state.stepCells = out.cells || [];
      state.hintLevel = out.level || level;
      state.hintKind = out.kind || "hint";
      state.hintMsg = out.message;
    }
    renderBoard();
    renderHintBox();
  } catch (err) {
    state.hintKind = "mistake";
    state.hintMsg = `Hint failed: ${err.message || err}`;
    renderHintBox();
  } finally {
    state.busy = false;
  }
}

// ---------------------------------------------------------------- Journey view
async function loadJourney() {
  const body = $("#journey-body");
  if (!state.journeyData) body.innerHTML = `<p class="muted-pad">Loading Journey…</p>`;
  try {
    const res = await app.callServerTool({ name: "app_get_journey", arguments: {} });
    if (res?.structuredContent) {
      state.journeyData = res.structuredContent;
      renderJourney();
    }
  } catch (err) {
    body.innerHTML = `<p class="err-msg">Could not load Journey: ${esc(err.message || err)}</p>`;
  }
}

function renderJourney() {
  const data = state.journeyData;
  if (!data?.journey) return;
  const { journey, signedIn, friends = [] } = data;
  const s = journey.summary;

  const mutualWithProgress = friends.filter((f) => f.status === "mutual" && f.progress);
  const byChapter = {};
  for (const f of mutualWithProgress) {
    const ch = f.progress.chapter || "beginner";
    (byChapter[ch] ||= []).push(f);
  }

  const socialBanner = signedIn
    ? mutualWithProgress.length
      ? `<div class="j-friends-strip">
          <span class="j-strip-label">Friends on the Journey:</span>
          ${mutualWithProgress
            .map(
              (f) =>
                `<span class="j-friend-chip">${avatarBadge(f.avatar, f.name)}<b>${esc(f.name)}</b><span>${esc(
                  LEVEL_LABEL[f.progress.chapter] || f.progress.chapter
                )} · ${f.progress.trail_done}/${f.progress.trail_total}</span></span>`
            )
            .join("")}
        </div>`
      : `<div class="j-friends-strip muted">Connected to Friends — <button type="button" class="link-btn" data-goto="friends">add a friend code</button> to see friends on the map.</div>`
    : `<div class="j-friends-strip muted">Want to race friends along the Journey? <button type="button" class="link-btn" data-goto="friends">Join Sudoku &amp; Friends</button></div>`;

  const chaptersHtml = journey.chapters
    .map((ch) => {
      const pct = ch.total ? Math.round((ch.done / ch.total) * 100) : 0;
      const chFriends = byChapter[ch.level] || [];
      const friendsHere = chFriends.length
        ? `<div class="ch-friends">${chFriends
            .map((f) => `<span class="ch-friend">${avatarBadge(f.avatar, f.name)}${esc(f.name)}</span>`)
            .join("")}</div>`
        : "";
      const nodesHtml = ch.nodes
        .map((n) => {
          const cls = n.solved ? "solved" : n.started ? "started" : n.open ? "open" : "locked";
          const mark = n.solved ? "✓" : n.started ? "●" : n.open ? `+${n.points}` : `🔒 ${n.needs}pt`;
          const isCurrent = state.data?.puzzleId === n.puzzleId;
          return `<button type="button" class="j-node ${cls}${isCurrent ? " current" : ""}" data-pid="${esc(
            n.puzzleId
          )}" ${n.open ? "" : "disabled"} title="${esc(n.blurb || n.name)}">
            <span class="j-node-name">${esc(n.name)}</span>
            <span class="j-node-meta">${mark}</span>
          </button>`;
        })
        .join("");

      return `<section class="j-chapter">
        <div class="j-ch-head">
          <div class="j-ch-title">
            <span class="badge" data-tier="${LEVELS.indexOf(ch.level) + 1}">${esc(ch.label)}</span>
            <span class="meta">${ch.done}/${ch.total} solved</span>
          </div>
          ${friendsHere}
        </div>
        <div class="j-bar"><span style="width:${pct}%"></span></div>
        <div class="j-grid">${nodesHtml}</div>
      </section>`;
    })
    .join("");

  $("#journey-body").innerHTML = `
    <div class="j-hero">
      <div>
        <div class="j-hero-title">${s.trail_done} of ${s.trail_total} Journey puzzles solved</div>
        <div class="meta">${s.points} / ${s.totalPoints} points · Current chapter: ${esc(
          LEVEL_LABEL[s.chapter] || s.chapter
        )}</div>
      </div>
      ${
        journey.nextPuzzleId
          ? `<button type="button" class="primary-btn" data-pid="${esc(journey.nextPuzzleId)}">Continue Journey</button>`
          : ""
      }
    </div>
    ${socialBanner}
    ${chaptersHtml}
  `;
}

// ---------------------------------------------------------------- Friends view
async function loadSocial() {
  const body = $("#friends-body");
  if (!state.socialData) body.innerHTML = `<p class="muted-pad">Connecting to sudoku.sulka.net…</p>`;
  try {
    const res = await app.callServerTool({ name: "app_social_state", arguments: {} });
    if (res?.structuredContent) {
      state.socialData = res.structuredContent;
      state.socialError = res.structuredContent.error || null;
      renderFriends();
    }
  } catch (err) {
    state.socialError = err.message || String(err);
    renderFriends();
  }
}

async function runSocialTool(name, args = {}) {
  state.socialError = null;
  state.socialNotice = null;
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.structuredContent) {
      state.socialData = res.structuredContent;
      state.socialNotice = res.structuredContent.notice || null;
      renderFriends();
    }
  } catch (err) {
    state.socialError = err.message || String(err);
    renderFriends();
  }
}

function renderFriends() {
  const body = $("#friends-body");
  const d = state.socialData;
  const caps = app.getHostCapabilities();
  const canOpenLinks = !!caps?.openLinks;

  const alerts =
    (state.socialError ? `<div class="f-alert bad">${esc(state.socialError)}</div>` : "") +
    (state.socialNotice ? `<div class="f-alert good">${esc(state.socialNotice)}</div>` : "");

  if (!d || !d.signedIn || !d.me) {
    const avatarPicker = AVATAR_ICONS.map(
      (ico, idx) =>
        `<button type="button" class="av-pick" data-av="${idx}" aria-pressed="${idx === state.chosenAvatar}" style="background:${
          AVATAR_SWATCHES[idx % AVATAR_SWATCHES.length]
        }">${ico}</button>`
    ).join("");

    body.innerHTML = `
      ${alerts}
      <div class="f-card">
        <h2 class="f-h">Join Sudoku &amp; Friends</h2>
        <p class="meta">Create an optional profile to share your Journey progress, add teammates by friend code, and send puzzle gifts.</p>
        <form id="create-profile-form" class="f-form">
          <label class="f-label">Display name
            <input id="profile-name-input" type="text" maxlength="32" placeholder="e.g. Alex" required />
          </label>
          <div class="f-label">Avatar
            <div class="av-grid">${avatarPicker}</div>
          </div>
          <div class="f-row">
            <button type="submit" class="primary-btn">Create Profile</button>
            ${
              canOpenLinks && d?.accountUrl
                ? `<button type="button" class="icon-btn" id="btn-web-account">Link existing iOS/Web account</button>`
                : ""
            }
          </div>
        </form>
      </div>
    `;
    return;
  }

  const me = d.me;
  const friends = d.friends || [];
  const gifts = d.gifts || {};
  const canGive = gifts.can_give || 0;
  const incoming = friends.filter((f) => f.status === "incoming");
  const mutual = friends.filter((f) => f.status === "mutual");
  const waiting = friends.filter((f) => f.status === "waiting");

  const incomingHtml = incoming.length
    ? `<div class="f-card">
        <h3 class="f-sub">Friend requests (${incoming.length})</h3>
        ${incoming
          .map(
            (f) => `<div class="f-item">
              <div class="f-who">${avatarBadge(f.avatar, f.name)}<b>${esc(f.name)}</b></div>
              <div class="f-row">
                <button type="button" class="primary-btn sm" data-accept="${f.id}">Accept</button>
                <button type="button" class="icon-btn sm" data-remove="${f.id}">Decline</button>
              </div>
            </div>`
          )
          .join("")}
      </div>`
    : "";

  const mutualHtml = mutual.length
    ? mutual
        .map((f) => {
          const prog = f.progress
            ? `${LEVEL_LABEL[f.progress.chapter] || f.progress.chapter} · ${f.progress.trail_done}/${
                f.progress.trail_total
              } Journey · ${f.progress.points} pts · ${f.progress.solved} solved`
            : "Progress private";
          return `<div class="f-item">
            <div class="f-who">
              ${avatarBadge(f.avatar, f.name)}
              <div>
                <b>${esc(f.name)}</b>
                <div class="meta">${esc(prog)}</div>
              </div>
            </div>
            <div class="f-row">
              ${
                canGive > 0
                  ? `<button type="button" class="icon-btn sm" data-gift="${f.id}" title="Send a puzzle gift">🎁 Gift</button>`
                  : ""
              }
              <button type="button" class="icon-btn sm" data-remove="${f.id}" title="Remove friend">×</button>
            </div>
          </div>`;
        })
        .join("")
    : `<p class="meta">No mutual friends yet. Share your code above or enter a friend's code!</p>`;

  const waitingHtml = waiting.length
    ? `<div class="f-waiting">
        <span class="meta">Waiting for: ${waiting.map((f) => esc(f.name)).join(", ")}</span>
      </div>`
    : "";

  body.innerHTML = `
    ${alerts}
    <div class="f-card">
      <div class="f-profile-head">
        <div class="f-who">
          ${avatarBadge(me.avatar, me.name)}
          <div>
            <b>${esc(me.name)}</b>
            <div class="meta">Friend code: <code class="f-code">${esc(me.friend_code)}</code></div>
          </div>
        </div>
        <div class="f-row">
          <button type="button" class="icon-btn sm" id="btn-copy-code">Copy</button>
          <button type="button" class="icon-btn sm" id="btn-new-code" title="Generate new friend code">New code</button>
        </div>
      </div>
      <div class="f-profile-meta">
        <label class="f-toggle">
          <input type="checkbox" id="chk-share-progress" ${me.share_progress ? "checked" : ""} />
          Share Journey progress with mutual friends
        </label>
        <span class="meta">Gifts to give: <b>${canGive}</b></span>
      </div>
    </div>

    <div class="f-card">
      <h3 class="f-sub">Add a friend</h3>
      <form id="add-friend-form" class="f-row">
        <input id="friend-code-input" type="text" placeholder="XXXX-XXXX" maxlength="12" required />
        <button type="submit" class="primary-btn sm">Add</button>
      </form>
    </div>

    ${incomingHtml}

    <div class="f-card">
      <div class="f-profile-head">
        <h3 class="f-sub">Friends (${mutual.length})</h3>
        <button type="button" class="link-btn" id="btn-refresh-friends">Refresh</button>
      </div>
      ${mutualHtml}
      ${waitingHtml}
    </div>

    <div class="foot">
      <span>Synced with sudoku.sulka.net</span>
      <span>
        ${
          canOpenLinks && d.accountUrl
            ? `<button type="button" class="link-btn" id="btn-web-account">Web account</button> · `
            : ""
        }
        <button type="button" class="link-btn" id="btn-signout">Disconnect</button>
      </span>
    </div>
  `;
}

// ---------------------------------------------------------------- pointer & keyboard
function cellFromEvent(e) {
  const svg = $("#board");
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const q = pt.matrixTransform(ctm.inverse());
  const col = Math.floor((q.x - M) / CS);
  const row = Math.floor((q.y - M) / CS);
  return row >= 0 && row < 9 && col >= 0 && col < 9 ? row * 9 + col : null;
}

const svgEl = $("#board");
svgEl.addEventListener("pointerdown", (e) => {
  const c = cellFromEvent(e);
  if (c === null) return;
  e.preventDefault();
  svgEl.focus({ preventScroll: true });
  dragging = true;
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    if (state.sel.has(c) && state.sel.size > 1) state.sel.delete(c);
    else state.sel.add(c);
  } else {
    state.sel = new Set([c]);
  }
  state.cursor = c;
  renderBoard();
});

svgEl.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const c = cellFromEvent(e);
  if (c !== null && !state.sel.has(c)) {
    state.sel.add(c);
    state.cursor = c;
    renderBoard();
  }
});

window.addEventListener("pointerup", () => {
  dragging = false;
});

window.addEventListener("keydown", (e) => {
  if (!state.data || state.view !== "library") return;
  if (e.target && ["SELECT", "INPUT", "TEXTAREA"].includes(e.target.tagName)) return;

  const key = e.key;
  if (key >= "1" && key <= "9") {
    e.preventDefault();
    const override = e.shiftKey ? "corner" : e.altKey || e.ctrlKey ? "centre" : null;
    enterDigit(Number(key), override);
    return;
  }
  const shifted = "!@#$%^&*(".indexOf(key);
  if (shifted >= 0) {
    e.preventDefault();
    enterDigit(shifted + 1, "corner");
    return;
  }
  if (key === "Backspace" || key === "Delete" || key === "0") {
    e.preventDefault();
    eraseCells();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) doRedo();
    else doUndo();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && key.toLowerCase() === "y") {
    e.preventDefault();
    doRedo();
    return;
  }
  const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (moves[key]) {
    e.preventDefault();
    const [dr, dc] = moves[key];
    const r = (Math.floor(state.cursor / 9) + dr + 9) % 9;
    const c = ((state.cursor % 9) + dc + 9) % 9;
    const next = r * 9 + c;
    if (e.shiftKey) state.sel.add(next);
    else state.sel = new Set([next]);
    state.cursor = next;
    renderBoard();
  }
});

// Top nav
$("#top-nav").addEventListener("click", (e) => {
  const btn = e.target.closest(".nav-tab");
  if (!btn) return;
  setView(btn.dataset.view);
});

// Play controls
$("#variant-select").addEventListener("change", (e) => {
  const [set, variant] = e.target.value.split("::");
  switchPuzzle({ set, variant, difficulty: state.data?.level });
});
$("#level-pills").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-lv]");
  if (!btn || !state.data) return;
  switchPuzzle({ set: state.data.set, variant: state.data.name, difficulty: btn.dataset.lv });
});
$("#btn-random").addEventListener("click", () => {
  switchPuzzle({ variant: "random", difficulty: state.data?.level });
});
$("#mode-bar").addEventListener("click", (e) => {
  const btn = e.target.closest(".mode-btn");
  if (!btn) return;
  state.mode = btn.dataset.mode;
  renderModeButtons();
  renderKeypad();
});
$("#keypad").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-d]");
  if (!btn) return;
  enterDigit(Number(btn.dataset.d));
});
$("#btn-erase").addEventListener("click", eraseCells);
$("#btn-undo").addEventListener("click", doUndo);
$("#btn-check").addEventListener("click", () => runCheck(false));
$("#btn-hint").addEventListener("click", () => runHint(1));
$("#btn-hint-more").addEventListener("click", () => runHint(Math.min(3, (state.hintLevel || 1) + 1)));
$("#btn-hint-close").addEventListener("click", () => {
  state.hintMsg = null;
  state.hintLevel = 0;
  state.stepCells = [];
  renderHintBox();
  renderBoard();
});
$("#btn-web").addEventListener("click", () => {
  if (state.data?.webUrl) app.openLink({ url: state.data.webUrl }).catch(() => {});
});
$("#btn-promo-site")?.addEventListener("click", () => {
  if (state.data?.sourceBaseUrl) app.openLink({ url: state.data.sourceBaseUrl }).catch(() => {});
});
$("#btn-reset").addEventListener("click", () => {
  if (!state.data) return;
  state.undo.push(snap());
  state.board = empty81();
  state.corner = empty81();
  state.centre = empty81();
  state.colour = empty81();
  state.wrong.clear();
  state.stepCells = [];
  state.solved = false;
  state.elapsed = 0;
  state.startedAt = Date.now();
  state.hintMsg = null;
  $("#solved-banner").hidden = true;
  scheduleSave();
  renderBoard();
  renderHintBox();
  updateTimer();
});

// Journey interactions
$("#journey-body").addEventListener("click", (e) => {
  const gotoBtn = e.target.closest("[data-goto]");
  if (gotoBtn) {
    setView(gotoBtn.dataset.goto);
    return;
  }
  const nodeBtn = e.target.closest("[data-pid]");
  if (nodeBtn && !nodeBtn.disabled) {
    switchPuzzle({ puzzleId: nodeBtn.dataset.pid });
  }
});

// Friends interactions
$("#friends-body").addEventListener("click", (e) => {
  const avBtn = e.target.closest(".av-pick");
  if (avBtn) {
    state.chosenAvatar = Number(avBtn.dataset.av);
    for (const b of document.querySelectorAll(".av-pick")) {
      b.setAttribute("aria-pressed", String(Number(b.dataset.av) === state.chosenAvatar));
    }
    return;
  }
  if (e.target.closest("#btn-copy-code")) {
    const code = state.socialData?.me?.friend_code;
    if (code && navigator.clipboard) {
      navigator.clipboard.writeText(code).then(() => {
        state.socialNotice = `Copied ${code} to clipboard.`;
        renderFriends();
      }).catch(() => {});
    }
    return;
  }
  if (e.target.closest("#btn-new-code")) {
    runSocialTool("app_social_new_code");
    return;
  }
  if (e.target.closest("#btn-refresh-friends")) {
    loadSocial();
    return;
  }
  if (e.target.closest("#btn-signout")) {
    runSocialTool("app_social_signout");
    return;
  }
  if (e.target.closest("#btn-web-account")) {
    const url = state.socialData?.accountUrl || state.data?.accountUrl;
    if (url) app.openLink({ url }).catch(() => {});
    return;
  }
  const acceptBtn = e.target.closest("[data-accept]");
  if (acceptBtn) {
    runSocialTool("app_social_add_friend", { id: Number(acceptBtn.dataset.accept) });
    return;
  }
  const removeBtn = e.target.closest("[data-remove]");
  if (removeBtn) {
    runSocialTool("app_social_remove_friend", { id: Number(removeBtn.dataset.remove) });
    return;
  }
  const giftBtn = e.target.closest("[data-gift]");
  if (giftBtn) {
    runSocialTool("app_social_give_gift", { to: Number(giftBtn.dataset.gift) });
  }
});

$("#friends-body").addEventListener("change", (e) => {
  if (e.target.id === "chk-share-progress") {
    runSocialTool("app_social_update_profile", { share_progress: e.target.checked });
  }
});

$("#friends-body").addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "create-profile-form") {
    const name = $("#profile-name-input").value.trim();
    if (name) runSocialTool("app_social_create_profile", { name, avatar: state.chosenAvatar });
  } else if (e.target.id === "add-friend-form") {
    const code = $("#friend-code-input").value.trim();
    if (code) runSocialTool("app_social_add_friend", { code });
  }
});

// ---------------------------------------------------------------- MCP App lifecycle
app.ontoolinput = ({ arguments: args }) => {
  if (!state.data) {
    const label =
      args?.view === "journey"
        ? "Loading your Sudoku Journey…"
        : args?.view === "friends"
        ? "Loading Sudoku & Friends…"
        : args?.variant
        ? `Loading ${args.variant}…`
        : "Fetching puzzle from sudoku.sulka.net…";
    $("#loading-text").textContent = label;
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent?.puzzle) {
    loadPayload(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

async function boot() {
  try {
    await app.connect();
    applyTheme(app.getHostContext());
  } catch (err) {
    $("#loading-text").textContent = `Could not connect to host: ${err.message || err}`;
  }
}

boot();
