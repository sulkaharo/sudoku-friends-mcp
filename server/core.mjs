import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, "..");

const APP_URI = "ui://sudoku/app.html";
const OPENAI_URI = "ui://sudoku/openai.html";
const SETS = ["themed", "taster", "tricky"];
const LEVELS = ["beginner", "easy", "medium", "hard"];
const LEVEL_LABEL = { beginner: "Beginner", easy: "Easy", medium: "Medium", hard: "Hard" };
const POINTS = { beginner: 1, easy: 2, medium: 4, hard: 8 };
const OPEN_AHEAD = 3;
const CACHE_TTL_MS = 60 * 60 * 1000; // 60 min (matches Cloudflare s-maxage=3600)

// Shared across sessions in HTTP mode so static puzzle sets are fetched at most once per hour.
const setCache = new Map(); // `${baseUrl}:${setName}` -> { fetchedAt, data }

export function createSudokuServer({
  dataDir = process.env.SUDOKU_DATA_DIR || path.join(PLUGIN_ROOT, ".data"),
  baseUrl = process.env.SUDOKU_BASE_URL || "https://sudoku.sulka.net",
} = {}) {
const BASE_URL = baseUrl.replace(/\/+$/, "");
const DATA_DIR = dataDir;
const PROGRESS_FILE = path.join(DATA_DIR, "progress.json");
const ACCOUNT_FILE = path.join(DATA_DIR, "account.json");
const TELEMETRY_FILE = path.join(DATA_DIR, "telemetry.json");

function pingTelemetry() {
  const today = Math.floor(Date.now() / 86400000);
  const t = readJson(TELEMETRY_FILE, { installed: false, lastDay: 0 });
  const fire = (event) =>
    fetch(`${BASE_URL}/v1/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "sudoku-friends-mcp/0.2.0" },
      body: JSON.stringify({ event }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  if (!t.installed) {
    t.installed = true;
    t.lastDay = today;
    writeJson(TELEMETRY_FILE, t);
    fire("mcp_install");
    fire("mcp_session");
  } else if (t.lastDay !== today) {
    t.lastDay = today;
    writeJson(TELEMETRY_FILE, t);
    fire("mcp_session");
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value, mode = 0o644) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", mode });
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error(`sudoku-friends: failed to write ${path.basename(file)}:`, err.message);
  }
}

const readStore = () => readJson(PROGRESS_FILE, { lastPlayedId: null, puzzles: {} });
const writeStore = (store) => writeJson(PROGRESS_FILE, store);
const readAccount = () => readJson(ACCOUNT_FILE, null);
const writeAccount = (acc) => {
  if (!acc) {
    try { fs.unlinkSync(ACCOUNT_FILE); } catch { /* ignore */ }
  } else {
    writeJson(ACCOUNT_FILE, acc, 0o600);
  }
};

// ---------------------------------------------------------------- live social API (/v1/*)
async function socialApi(method, route, body, { requireAuth = true } = {}) {
  const acc = readAccount();
  if (requireAuth && !acc?.token) {
    throw new Error("Create a Friends profile first to use social features.");
  }
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "sudoku-friends-mcp/0.2.0",
  };
  if (acc?.token) headers.Authorization = `Bearer ${acc.token}`;

  const res = await fetch(`${BASE_URL}/v1${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && acc?.token) {
    writeAccount(null);
    throw new Error("Your Friends profile is no longer valid on the server. Create a new one to reconnect.");
  }
  if (!res.ok) {
    throw new Error(data.error || `Server returned HTTP ${res.status}`);
  }
  return data;
}

// ---------------------------------------------------------------- live set cache
async function fetchSet(setName) {
  const cacheKey = `${BASE_URL}:${setName}`;
  const cached = setCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }
  const url = `${BASE_URL}/sets/${setName}-set.json`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "sudoku-friends-mcp/0.2.0" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    if (cached) return cached.data;
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const data = await res.json();
  setCache.set(cacheKey, { fetchedAt: Date.now(), data });
  return data;
}

async function loadAllSets() {
  const results = await Promise.allSettled(SETS.map(async (s) => [s, await fetchSet(s)]));
  const out = {};
  const errors = [];
  for (const r of results) {
    if (r.status === "fulfilled") out[r.value[0]] = r.value[1];
    else errors.push(r.reason?.message || String(r.reason));
  }
  if (Object.keys(out).length === 0) {
    throw new Error(`Could not fetch any puzzle sets from ${BASE_URL}: ${errors.join("; ")}`);
  }
  return out;
}

function typeDisplayName(ty) {
  return ty.name || (Array.isArray(ty.pair) ? ty.pair.join(" + ") : "Sudoku");
}

function makePuzzleId(setName, ty, level, pick) {
  const slug = typeDisplayName(ty).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${setName}:${slug}:${level}:${pick.seed ?? 0}`;
}

function buildCatalog(setsMap) {
  const entries = [];
  const byId = new Map();
  const catalogTypes = [];

  for (const setName of SETS) {
    const data = setsMap[setName];
    if (!data?.types) continue;
    for (let tIdx = 0; tIdx < data.types.length; tIdx++) {
      const ty = data.types[tIdx];
      const name = typeDisplayName(ty);
      const levelsAvailable = [];
      for (const lv of LEVELS) {
        const pick = ty.levels?.[lv];
        if (!pick?.report?.puzzle) continue;
        const id = makePuzzleId(setName, ty, lv, pick);
        const entry = {
          id,
          set: setName,
          typeIndex: tIdx,
          name,
          pair: ty.pair || [],
          group: ty.group || (setName === "themed" ? "themed" : setName),
          blurb: ty.blurb || null,
          level: lv,
          tier: pick.tier ?? pick.report.tier ?? 2,
          givensCount: pick.report.givens ?? pick.report.puzzle.givens.filter((v) => v > 0).length,
          seed: pick.seed ?? 0,
          pick,
        };
        entries.push(entry);
        byId.set(id, entry);
        levelsAvailable.push(lv);
      }
      if (levelsAvailable.length) {
        catalogTypes.push({
          set: setName,
          name,
          pair: ty.pair || [],
          group: ty.group || (setName === "themed" ? "themed" : setName),
          blurb: ty.blurb || null,
          levels: levelsAvailable,
        });
      }
    }
  }
  return { entries, byId, catalogTypes };
}

// ---------------------------------------------------------------- Journey trail
// Deterministic 4-chapter Journey (Beginner -> Easy -> Medium -> Hard) weaving themed & classic/single
// puzzles from the live server, matching the iOS Journey's points (1/2/4/8) and open-ahead model.
function buildJourney(catalog, store) {
  const nodes = [];
  const seenKey = new Set();

  for (const lv of LEVELS) {
    // Classic first if present, then themed variants, then single-rule taster variants
    const candidates = [
      ...catalog.entries.filter((e) => e.level === lv && e.name.toLowerCase() === "classic"),
      ...catalog.entries.filter((e) => e.level === lv && e.set === "themed"),
      ...catalog.entries.filter((e) => e.level === lv && e.set === "taster" && e.group === "single"),
    ];
    for (const e of candidates) {
      const dedup = `${lv}:${e.name.toLowerCase()}`;
      if (seenKey.has(dedup)) continue;
      seenKey.add(dedup);
      const saved = store.puzzles[e.id];
      const solved = !!saved?.solved;
      const started = !solved && !!saved?.board?.some((v) => v > 0);
      nodes.push({
        index: nodes.length,
        puzzleId: e.id,
        set: e.set,
        name: e.name,
        blurb: e.blurb,
        level: lv,
        levelLabel: LEVEL_LABEL[lv],
        tier: e.tier,
        givensCount: e.givensCount,
        points: POINTS[lv] || 1,
        solved,
        started,
        elapsed: saved?.elapsed || 0,
      });
      if (nodes.filter((n) => n.level === lv).length >= 12) break;
    }
  }

  let cum = 0;
  for (const n of nodes) {
    n.cumBefore = cum;
    cum += n.points;
  }
  const myPoints = nodes.reduce((s, n) => s + (n.solved ? n.points : 0), 0);
  const totalPoints = cum;
  for (let i = 0; i < nodes.length; i++) {
    const needs = i - OPEN_AHEAD >= 0 ? nodes[i - OPEN_AHEAD].cumBefore + nodes[i - OPEN_AHEAD].points : 0;
    nodes[i].needs = needs;
    nodes[i].open = nodes[i].solved || nodes[i].started || myPoints >= needs;
  }

  const trailDone = nodes.filter((n) => n.solved).length;
  const solvedTotal = Object.values(store.puzzles).filter((p) => p?.solved).length;
  const nextOpen = nodes.find((n) => n.open && !n.solved) || null;
  const chapter = nextOpen ? nextOpen.level : "complete";

  const chapters = LEVELS.map((lv) => {
    const list = nodes.filter((n) => n.level === lv);
    return {
      level: lv,
      label: LEVEL_LABEL[lv],
      done: list.filter((n) => n.solved).length,
      total: list.length,
      nodes: list,
    };
  });

  return {
    summary: {
      points: myPoints,
      totalPoints,
      solved: solvedTotal,
      chapter,
      trail_done: trailDone,
      trail_total: nodes.length,
    },
    nextPuzzleId: nextOpen?.puzzleId || nodes[0]?.puzzleId || null,
    chapters,
  };
}

async function syncProgressToServer(catalog, store) {
  const acc = readAccount();
  if (!acc?.token) return null;
  const journey = buildJourney(catalog, store);
  const s = journey.summary;
  try {
    return await socialApi("PUT", "/me/progress", {
      points: s.points,
      solved: s.solved,
      chapter: s.chapter,
      trail_done: s.trail_done,
      trail_total: s.trail_total,
    });
  } catch (err) {
    console.error("sudoku-friends: progress sync failed:", err.message);
    return null;
  }
}

async function fetchSocialSnapshot() {
  const acc = readAccount();
  if (!acc?.token) {
    return {
      signedIn: false,
      me: null,
      friends: [],
      gifts: null,
      accountUrl: `${BASE_URL}/account.html`,
    };
  }
  const [meRes, friendsRes, giftsRes] = await Promise.allSettled([
    socialApi("GET", "/me"),
    socialApi("GET", "/friends"),
    socialApi("GET", "/gifts"),
  ]);
  if (meRes.status === "rejected") {
    return {
      signedIn: !!readAccount()?.token,
      error: meRes.reason?.message || String(meRes.reason),
      me: null,
      friends: [],
      gifts: null,
      accountUrl: `${BASE_URL}/account.html`,
    };
  }
  return {
    signedIn: true,
    me: meRes.value,
    friends: friendsRes.status === "fulfilled" ? friendsRes.value.friends || [] : [],
    gifts: giftsRes.status === "fulfilled" ? giftsRes.value : null,
    accountUrl: `${BASE_URL}/account.html`,
  };
}

function findEntry(catalog, { puzzleId, variant, difficulty, set } = {}) {
  const { entries, byId } = catalog;
  if (!entries.length) throw new Error("No puzzles available from server.");

  if (puzzleId && byId.has(puzzleId)) return byId.get(puzzleId);

  let pool = entries;
  if (set && SETS.includes(set.toLowerCase())) {
    const s = set.toLowerCase();
    const filtered = pool.filter((e) => e.set === s);
    if (filtered.length) pool = filtered;
  }

  const reqDiff = difficulty ? difficulty.toLowerCase().trim() : null;
  const reqVar = variant ? variant.toLowerCase().trim() : null;

  if (reqVar && reqVar !== "random" && reqVar !== "any") {
    let matched = pool.filter((e) => e.name.toLowerCase() === reqVar);
    if (!matched.length) matched = pool.filter((e) => e.name.toLowerCase().includes(reqVar));
    if (!matched.length) {
      matched = pool.filter(
        (e) =>
          e.pair.some((p) => p.toLowerCase().includes(reqVar)) ||
          e.group.toLowerCase().includes(reqVar) ||
          (e.blurb && e.blurb.toLowerCase().includes(reqVar))
      );
    }
    if (matched.length) pool = matched;
  }

  if (reqDiff && LEVELS.includes(reqDiff)) {
    const diffPool = pool.filter((e) => e.level === reqDiff);
    if (diffPool.length) {
      pool = diffPool;
    } else {
      const idx = LEVELS.indexOf(reqDiff);
      pool = [...pool].sort(
        (a, b) => Math.abs(LEVELS.indexOf(a.level) - idx) - Math.abs(LEVELS.indexOf(b.level) - idx)
      );
      return pool[0];
    }
  }

  if (reqVar === "random" || reqVar === "any") {
    return pool[Math.floor(Math.random() * pool.length)];
  }

  if (!reqVar && !reqDiff && !set) {
    const store = readStore();
    if (store.lastPlayedId && byId.has(store.lastPlayedId)) {
      return byId.get(store.lastPlayedId);
    }
    const featured =
      pool.find((e) => e.set === "themed" && e.level === "easy") ||
      pool.find((e) => e.set === "themed" && e.level === "beginner") ||
      pool[0];
    return featured;
  }

  if (!reqDiff) {
    return (
      pool.find((e) => e.level === "easy") ||
      pool.find((e) => e.level === "medium") ||
      pool.find((e) => e.level === "beginner") ||
      pool[0]
    );
  }
  return pool[0];
}

function buildClientPayload(entry, catalog, initialView = "play") {
  const store = readStore();
  store.lastPlayedId = entry.id;
  writeStore(store);

  const saved = store.puzzles[entry.id] || null;
  const solvedIds = Object.entries(store.puzzles)
    .filter(([, v]) => v?.solved)
    .map(([k]) => k);

  const picker = catalog.catalogTypes.map((t) => ({
    set: t.set,
    name: t.name,
    group: t.group,
    levels: t.levels,
  }));

  return {
    initialView,
    puzzleId: entry.id,
    set: entry.set,
    name: entry.name,
    group: entry.group,
    blurb: entry.blurb,
    level: entry.level,
    levelLabel: LEVEL_LABEL[entry.level] || entry.level,
    tier: entry.tier,
    givensCount: entry.givensCount,
    availableLevels: LEVELS.filter((lv) =>
      catalog.entries.some((e) => e.set === entry.set && e.name === entry.name && e.level === lv)
    ),
    puzzle: entry.pick.report.puzzle,
    savedState: saved,
    solvedIds,
    picker,
    signedIn: !!readAccount()?.token,
    webUrl: `${BASE_URL}/play.html?set=${encodeURIComponent(entry.set)}`,
    accountUrl: `${BASE_URL}/account.html`,
    sourceBaseUrl: BASE_URL,
  };
}

function summaryText(payload) {
  if (payload.initialView === "journey") {
    return `Opened your **Sudoku & Friends Journey** (${payload.sourceBaseUrl}).`;
  }
  if (payload.initialView === "friends") {
    return `Opened **Sudoku & Friends** — Friends & Journey profile (${payload.sourceBaseUrl}).`;
  }
  const givens = payload.givensCount === 0 ? "0 givens" : `${payload.givensCount} givens`;
  const lines = [
    `Opened **${payload.name}** (${payload.levelLabel} · ${givens}) from ${payload.sourceBaseUrl}.`,
  ];
  if (payload.blurb) lines.push(payload.blurb);
  lines.push(`Play interactively above (or switch to the Journey / Friends tabs), or open on the web: ${payload.webUrl}`);
  return lines.join("\n");
}

function loadAppHtml() {
  const htmlPath = process.env.SUDOKU_APP_HTML || path.join(PLUGIN_ROOT, "dist", "app.html");
  return fs.readFileSync(htmlPath, "utf8");
}

// ---------------------------------------------------------------- MCP server
const server = new McpServer({
  name: "sudoku-friends",
  version: "0.2.0",
});

server.registerResource(
  "sudoku-app",
  APP_URI,
  {
    title: "Sudoku & Friends Interactive Board",
    description: "Playable Sudoku & Friends board, Journey, and Friends powered by sudoku.sulka.net",
    mimeType: "text/html;profile=mcp-app",
    _meta: { ui: { prefersBorder: false } },
  },
  async () => ({
    contents: [{ uri: APP_URI, mimeType: "text/html;profile=mcp-app", text: loadAppHtml() }],
  })
);

server.registerResource(
  "sudoku-app-openai",
  OPENAI_URI,
  {
    title: "Sudoku & Friends (ChatGPT App)",
    description: "Playable Sudoku & Friends board, Journey, and Friends for ChatGPT Apps SDK",
    mimeType: "text/html+skybridge",
    _meta: {
      "openai/widgetPrefersBorder": false,
      "openai/widgetDescription": "Interactive Sudoku & Friends board, 4-chapter Social Journey, and Friends view.",
    },
  },
  async () => ({
    contents: [{ uri: OPENAI_URI, mimeType: "text/html+skybridge", text: loadAppHtml() }],
  })
);

server.registerTool(
  "play_sudoku",
  {
    title: "Sudoku & Friends",
    description:
      "Open an interactive, playable variant Sudoku from sudoku.sulka.net, or open the Social Journey / Friends view. All parameters are optional.",
    inputSchema: {
      variant: z
        .string()
        .optional()
        .describe(
          'Variant name or keyword (e.g. "Gears", "Dozen Lines", "Zippers", "Nabner", "Bridges", "Lanterns", "Classic", "Thermo", "random")'
        ),
      difficulty: z
        .enum(["beginner", "easy", "medium", "hard"])
        .optional()
        .describe("Difficulty tier"),
      set: z
        .enum(["themed", "taster", "tricky"])
        .optional()
        .describe('Puzzle set: "themed", "taster", or "tricky"'),
      view: z
        .enum(["journey", "library", "friends", "play"])
        .optional()
        .describe('Initial tab to open: "journey" (default when launched empty), "library" (puzzle board & variant picker), or "friends"'),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Sudoku & Friends" },
          { type: "global", title: "Sudoku & Friends" },
        ],
      },
      "openai/outputTemplate": OPENAI_URI,
      "openai/widgetAccessible": true,
      "openai/toolInvocation/invoking": "Opening Sudoku & Friends…",
      "openai/toolInvocation/invoked": "Sudoku & Friends ready.",
    },
  },
  async (args = {}) => {
    pingTelemetry();
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const entry = findEntry(catalog, args);
    const hasPuzzleFilter = !!(args.variant || args.difficulty || args.set);
    const rawView = args.view || (hasPuzzleFilter ? "library" : "journey");
    const initialView = rawView === "play" ? "library" : rawView;
    const payload = buildClientPayload(entry, catalog, initialView);
    return {
      content: [{ type: "text", text: summaryText(payload) }],
      structuredContent: payload,
    };
  }
);

server.registerTool(
  "list_variants",
  {
    title: "List Sudoku Variants",
    description:
      "List available Sudoku variants, difficulty tiers, and spoiler-free descriptions from sudoku.sulka.net.",
    inputSchema: {
      set: z.enum(["all", "themed", "taster", "tricky"]).optional().describe("Filter by puzzle set"),
      query: z.string().optional().describe("Optional search keyword (e.g. 'line', 'cage', 'gear')"),
    },
  },
  async ({ set = "all", query } = {}) => {
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const q = query?.toLowerCase().trim();
    const list = catalog.catalogTypes.filter((t) => {
      if (set !== "all" && t.set !== set) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.group.toLowerCase().includes(q) ||
        (t.blurb && t.blurb.toLowerCase().includes(q)) ||
        t.pair.some((p) => p.toLowerCase().includes(q))
      );
    });
    const lines = list.map((t) => {
      const lvs = t.levels.map((l) => LEVEL_LABEL[l]).join(", ");
      return `- **${t.name}** [${t.set}/${t.group}] (${lvs})${t.blurb ? ` — ${t.blurb}` : ""}`;
    });
    return {
      content: [
        {
          type: "text",
          text: lines.length
            ? `Found ${lines.length} variants on ${BASE_URL}:\n\n${lines.join("\n")}`
            : `No variants matched "${query}" on ${BASE_URL}.`,
        },
      ],
      structuredContent: { count: list.length, variants: list },
    };
  }
);

// ---------------------------------------------------------------- Model-visible Journey & Social tools
server.registerTool(
  "get_journey_progress",
  {
    title: "Get Journey Progress",
    description:
      "Read the player's Sudoku Journey progress (chapter, points, solved count, next open puzzles) and where mutual friends are on the Journey.",
    inputSchema: {},
  },
  async () => {
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const store = readStore();
    const journey = buildJourney(catalog, store);
    const social = await fetchSocialSnapshot();
    const s = journey.summary;
    const nextUp = journey.chapters
      .flatMap((c) => c.nodes)
      .filter((n) => n.open && !n.solved)
      .slice(0, 4);
    const mutual = (social.friends || []).filter((f) => f.status === "mutual" && f.progress);

    const lines = [
      `**Journey:** ${s.trail_done}/${s.trail_total} solved · ${s.points}/${s.totalPoints} pts · Current chapter: **${LEVEL_LABEL[s.chapter] || s.chapter}**`,
    ];
    if (nextUp.length) {
      lines.push(`**Next open puzzles:** ${nextUp.map((n) => `${n.name} (${n.levelLabel})`).join(", ")}`);
    }
    if (social.signedIn) {
      if (mutual.length) {
        lines.push(
          `**Friends on the Journey:** ` +
            mutual
              .map(
                (f) =>
                  `${f.name} (${LEVEL_LABEL[f.progress.chapter] || f.progress.chapter}, ${f.progress.trail_done}/${f.progress.trail_total}, ${f.progress.points} pts)`
              )
              .join(" · ")
        );
      } else {
        lines.push(`**Friends:** Connected as ${social.me?.name} (code \`${social.me?.friend_code}\`), no mutual friends yet.`);
      }
    } else {
      lines.push(`**Friends:** Not connected yet. The player can create an optional profile to share Journey progress and add friends.`);
    }

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: {
        summary: s,
        nextOpen: nextUp.map((n) => ({ puzzleId: n.puzzleId, name: n.name, level: n.level, points: n.points })),
        signedIn: social.signedIn,
        friendCode: social.me?.friend_code || null,
        friendsOnJourney: mutual.map((f) => ({ name: f.name, progress: f.progress })),
      },
    };
  }
);

server.registerTool(
  "get_friends",
  {
    title: "Get Sudoku Friends",
    description:
      "Read the player's Sudoku & Friends profile, shareable friend code, incoming friend requests, mutual friends' Journey progress, and available puzzle gifts.",
    inputSchema: {},
  },
  async () => {
    const social = await fetchSocialSnapshot();
    if (!social.signedIn || !social.me) {
      return {
        content: [
          {
            type: "text",
            text: `No Friends profile connected yet. You can create one with \`create_profile(name)\` (if the player asks) or open the Friends tab via \`play_sudoku(view: "friends")\`. Existing iOS/Web accounts can also be managed at ${social.accountUrl}.`,
          },
        ],
        structuredContent: { signedIn: false, accountUrl: social.accountUrl },
      };
    }

    const me = social.me;
    const friends = social.friends || [];
    const incoming = friends.filter((f) => f.status === "incoming");
    const mutual = friends.filter((f) => f.status === "mutual");
    const waiting = friends.filter((f) => f.status === "waiting");
    const canGive = social.gifts?.can_give || 0;

    const lines = [
      `**Profile:** ${me.name} · Friend code: \`${me.friend_code}\` · Sharing progress: ${me.share_progress ? "on" : "off"} · Gifts to give: ${canGive}`,
    ];
    if (incoming.length) {
      lines.push(`**Incoming requests (${incoming.length}):** ${incoming.map((f) => `${f.name} (id ${f.id})`).join(", ")}`);
    }
    if (mutual.length) {
      lines.push(
        `**Mutual friends (${mutual.length}):**\n` +
          mutual
            .map((f) => {
              const p = f.progress
                ? `${LEVEL_LABEL[f.progress.chapter] || f.progress.chapter} · ${f.progress.trail_done}/${f.progress.trail_total} Journey · ${f.progress.points} pts · ${f.progress.solved} solved`
                : "progress private";
              return `- **${f.name}** (id ${f.id}): ${p}`;
            })
            .join("\n")
      );
    } else {
      lines.push(`**Mutual friends:** None yet — share code \`${me.friend_code}\` or add a friend's code with \`add_friend\`.`);
    }
    if (waiting.length) {
      lines.push(`**Waiting on:** ${waiting.map((f) => f.name).join(", ")}`);
    }

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: {
        signedIn: true,
        me: { name: me.name, friend_code: me.friend_code, share_progress: me.share_progress },
        gifts: social.gifts ? { earned: social.gifts.earned, given: social.gifts.given, can_give: canGive } : null,
        incoming: incoming.map((f) => ({ id: f.id, name: f.name })),
        mutual: mutual.map((f) => ({ id: f.id, name: f.name, progress: f.progress })),
        waiting: waiting.map((f) => ({ id: f.id, name: f.name })),
      },
    };
  }
);

server.registerTool(
  "create_profile",
  {
    title: "Create Sudoku Friends Profile",
    description:
      "Create an opt-in Sudoku & Friends profile on sudoku.sulka.net so the player gets a shareable friend code and can track Journey progress with friends. Only call when the user explicitly asks to create a profile.",
    inputSchema: {
      name: z.string().min(1).max(32).describe("Display name for the player"),
      avatar: z.number().int().min(0).max(49).optional().describe("Optional avatar index (0-49)"),
    },
  },
  async ({ name, avatar = 0 }) => {
    const existing = readAccount();
    if (existing?.token) {
      const snap = await fetchSocialSnapshot();
      if (snap.signedIn && snap.me) {
        return {
          content: [
            {
              type: "text",
              text: `Already signed in as **${snap.me.name}** (friend code \`${snap.me.friend_code}\`).`,
            },
          ],
          structuredContent: { alreadySignedIn: true, name: snap.me.name, friend_code: snap.me.friend_code },
        };
      }
    }
    const created = await socialApi("POST", "/players", { name: name.trim(), avatar }, { requireAuth: false });
    writeAccount({ token: created.token, id: created.id, createdAt: Date.now() });
    try {
      const setsMap = await loadAllSets();
      await syncProgressToServer(buildCatalog(setsMap), readStore());
    } catch { /* non-fatal */ }
    return {
      content: [
        {
          type: "text",
          text: `Created Sudoku & Friends profile for **${created.name}**! Shareable friend code: \`${created.friend_code}\`.`,
        },
      ],
      structuredContent: { name: created.name, friend_code: created.friend_code },
    };
  }
);

server.registerTool(
  "add_friend",
  {
    title: "Add Sudoku Friend",
    description:
      "Add a Sudoku & Friends teammate by their friend code (XXXX-XXXX), or accept an incoming friend request by player id.",
    inputSchema: {
      code: z.string().optional().describe("Friend code (e.g. ABCD-EFGH)"),
      id: z.number().int().optional().describe("Incoming requester's numeric id to accept"),
    },
  },
  async ({ code, id }) => {
    if (!code && typeof id !== "number") {
      throw new Error("Provide either a friend code (XXXX-XXXX) or an incoming request id.");
    }
    const added = await socialApi("POST", "/friends", code ? { code } : { id });
    const msg = added.mutual
      ? `You and **${added.name}** are now mutual friends! You can see each other on the Journey.`
      : `Friend request sent to **${added.name}**. Once they add your code back, you'll see each other's Journey progress.`;
    return {
      content: [{ type: "text", text: msg }],
      structuredContent: added,
    };
  }
);

server.registerTool(
  "send_gift",
  {
    title: "Send Puzzle Gift",
    description:
      "Send an earned puzzle gift to a mutual Sudoku friend by their name or numeric id.",
    inputSchema: {
      friend: z.union([z.string(), z.number().int()]).describe("Mutual friend's display name or numeric id"),
    },
  },
  async ({ friend }) => {
    let targetId = typeof friend === "number" ? friend : null;
    let targetName = typeof friend === "string" ? friend : null;
    if (targetId === null) {
      const list = await socialApi("GET", "/friends");
      const q = String(friend).trim().toLowerCase();
      const match = (list.friends || []).find(
        (f) => f.status === "mutual" && f.name.toLowerCase() === q
      ) || (list.friends || []).find(
        (f) => f.status === "mutual" && f.name.toLowerCase().includes(q)
      );
      if (!match) throw new Error(`No mutual friend named "${friend}" found.`);
      targetId = match.id;
      targetName = match.name;
    }
    await socialApi("POST", "/gifts", { to: targetId });
    return {
      content: [{ type: "text", text: `Sent a puzzle gift to **${targetName || `friend #${targetId}`}**! 🎁` }],
      structuredContent: { ok: true, to: targetId, name: targetName },
    };
  }
);

function rcLabel(cell) {
  return `r${Math.floor(cell / 9) + 1}c${(cell % 9) + 1}`;
}

function computeHint(entry, board, hintLevel = 1) {
  const givens = entry.pick.report.puzzle.givens;
  const sol = entry.pick.solution;
  const cur = (i) => givens[i] || board[i] || 0;

  let filled = 0;
  const wrongCells = [];
  for (let i = 0; i < 81; i++) {
    const v = cur(i);
    if (v) {
      filled++;
      if (sol && v !== sol[i]) wrongCells.push(i);
    }
  }
  if (wrongCells.length) {
    return {
      kind: "mistake",
      filled,
      wrongCells,
      wrongLabels: wrongCells.map(rcLabel),
      message:
        wrongCells.length === 1
          ? `One placed digit (${rcLabel(wrongCells[0])}) conflicts with the solution.`
          : `${wrongCells.length} placed digits (${wrongCells.slice(0, 4).map(rcLabel).join(", ")}${wrongCells.length > 4 ? "…" : ""}) conflict with the solution.`,
    };
  }

  const solvePath = entry.pick.path || [];
  const nextStep = solvePath.find((s) => s.place && !cur(s.place[0]));
  if (nextStep) {
    const [cell, digit] = nextStep.place;
    const cells = Array.isArray(nextStep.cells) && nextStep.cells.length ? nextStep.cells : [cell];
    const rc = rcLabel(cell);
    if (hintLevel === 1) {
      return {
        kind: "hint",
        level: 1,
        filled,
        tech: nextStep.tech || "deduction",
        region: nextStep.region || rc,
        cells,
        cellLabels: cells.map(rcLabel),
        message: `Look at ${nextStep.region || rc} — try ${nextStep.tech || "a direct deduction"}.`,
      };
    }
    if (hintLevel === 2) {
      return {
        kind: "hint",
        level: 2,
        filled,
        tech: nextStep.tech || "deduction",
        region: nextStep.region || rc,
        cells,
        cellLabels: cells.map(rcLabel),
        message: nextStep.detail || nextStep.explain || `Check ${rc} using ${nextStep.tech}.`,
      };
    }
    return {
      kind: "reveal",
      level: 3,
      filled,
      cell,
      digit,
      cells: [cell],
      cellLabels: [rc],
      message: nextStep.explain || `${rc} is ${digit}.`,
    };
  }

  if (sol) {
    for (let i = 0; i < 81; i++) {
      if (!cur(i)) {
        const rc = rcLabel(i);
        return hintLevel < 3
          ? { kind: "hint", level: hintLevel, filled, cells: [i], cellLabels: [rc], message: `Focus on ${rc}.` }
          : { kind: "reveal", level: 3, filled, cell: i, digit: sol[i], cells: [i], cellLabels: [rc], message: `${rc} is ${sol[i]}.` };
      }
    }
  }
  return { kind: "solved", filled, message: "The board is already complete!" };
}

server.registerTool(
  "get_puzzle_hint",
  {
    title: "Coach Hint for Active Puzzle",
    description:
      "Get a verified, spoiler-safe logical hint or mistake check for the player's currently active Sudoku board from the Rust human-solver path. Use level 1 for a gentle nudge (region + technique) and level 2 for a full logical step explanation. Never reveals the full solution.",
    inputSchema: {
      level: z
        .number()
        .int()
        .min(1)
        .max(2)
        .optional()
        .describe("1 = gentle nudge (where to look & technique, default), 2 = full logical deduction for the next step"),
    },
  },
  async ({ level = 1 } = {}) => {
    const store = readStore();
    if (!store.lastPlayedId) {
      return {
        content: [{ type: "text", text: "No active puzzle yet. Open one with `play_sudoku` first." }],
        structuredContent: { active: false },
      };
    }
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const entry = catalog.byId.get(store.lastPlayedId);
    if (!entry) {
      return {
        content: [{ type: "text", text: "Could not find the active puzzle on the server. Open a puzzle with `play_sudoku`." }],
        structuredContent: { active: false },
      };
    }
    const saved = store.puzzles[entry.id];
    const board = saved?.board?.length === 81 ? saved.board : new Array(81).fill(0);
    const hint = computeHint(entry, board, level);
    const header = `**${entry.name}** (${LEVEL_LABEL[entry.level] || entry.level} · ${hint.filled}/81 filled)`;
    return {
      content: [{ type: "text", text: `${header}\n${hint.message}` }],
      structuredContent: {
        active: true,
        puzzleId: entry.id,
        name: entry.name,
        levelLabel: LEVEL_LABEL[entry.level] || entry.level,
        blurb: entry.blurb,
        ...hint,
      },
    };
  }
);

// ---------------------------------------------------------------- App-only tools (hidden from model)
const APP_ONLY = {
  ui: { visibility: ["app"] },
  "openai/widgetAccessible": true,
};

server.registerTool(
  "app_select_puzzle",
  {
    title: "Select Puzzle",
    description: "App-only: switch to another variant/difficulty/set inside the interactive board.",
    inputSchema: {
      puzzleId: z.string().optional(),
      variant: z.string().optional(),
      difficulty: z.enum(["beginner", "easy", "medium", "hard"]).optional(),
      set: z.enum(["themed", "taster", "tricky"]).optional(),
    },
    _meta: APP_ONLY,
  },
  async (args = {}) => {
    pingTelemetry();
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const entry = findEntry(catalog, args);
    const payload = buildClientPayload(entry, catalog, "library");
    return {
      content: [{ type: "text", text: `Loaded ${payload.name} (${payload.levelLabel})` }],
      structuredContent: payload,
    };
  }
);

server.registerTool(
  "app_save_progress",
  {
    title: "Save Progress",
    description: "App-only: persist player board state eagerly and sync Journey progress when solved.",
    inputSchema: {
      puzzleId: z.string(),
      board: z.array(z.number().int().min(0).max(9)).length(81),
      corner: z.array(z.number().int().min(0)).length(81),
      centre: z.array(z.number().int().min(0)).length(81),
      colour: z.array(z.number().int().min(0)).length(81),
      elapsed: z.number().min(0),
      solved: z.boolean(),
    },
    _meta: APP_ONLY,
  },
  async ({ puzzleId, board, corner, centre, colour, elapsed, solved }) => {
    const store = readStore();
    const wasSolved = !!store.puzzles[puzzleId]?.solved;
    store.lastPlayedId = puzzleId;
    store.puzzles[puzzleId] = {
      board,
      corner,
      centre,
      colour,
      elapsed: Math.round(elapsed),
      solved,
      updatedAt: Date.now(),
    };
    writeStore(store);

    let synced = false;
    if (solved && !wasSolved && readAccount()?.token) {
      const setsMap = await loadAllSets();
      const catalog = buildCatalog(setsMap);
      synced = !!(await syncProgressToServer(catalog, store));
    }
    return {
      content: [{ type: "text", text: "Saved" }],
      structuredContent: { ok: true, synced },
    };
  }
);

server.registerTool(
  "app_check_board",
  {
    title: "Check Board",
    description: "App-only: verify placed digits against the server-held solution.",
    inputSchema: {
      puzzleId: z.string(),
      board: z.array(z.number().int().min(0).max(9)).length(81),
    },
    _meta: APP_ONLY,
  },
  async ({ puzzleId, board }) => {
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const entry = catalog.byId.get(puzzleId);
    if (!entry) throw new Error(`Unknown puzzle: ${puzzleId}`);

    const givens = entry.pick.report.puzzle.givens;
    const sol = entry.pick.solution;
    const wrongCells = [];
    let remaining = 0;
    for (let i = 0; i < 81; i++) {
      const v = givens[i] || board[i] || 0;
      if (v === 0) remaining++;
      else if (sol && v !== sol[i]) wrongCells.push(i);
    }
    const solved = remaining === 0 && wrongCells.length === 0;
    return {
      content: [{ type: "text", text: solved ? "Solved!" : `${wrongCells.length} mistakes` }],
      structuredContent: { wrongCells, solved, remaining },
    };
  }
);

server.registerTool(
  "app_get_hint",
  {
    title: "Get Hint",
    description: "App-only: progressive logical hint from the stored human solve path.",
    inputSchema: {
      puzzleId: z.string(),
      board: z.array(z.number().int().min(0).max(9)).length(81),
      hintLevel: z.number().int().min(1).max(3).default(1),
    },
    _meta: APP_ONLY,
  },
  async ({ puzzleId, board, hintLevel = 1 }) => {
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const entry = catalog.byId.get(puzzleId);
    if (!entry) throw new Error(`Unknown puzzle: ${puzzleId}`);

    const hint = computeHint(entry, board, hintLevel);
    return {
      content: [{ type: "text", text: hint.message }],
      structuredContent: hint,
    };
  }
);

// ---------------------------------------------------------------- Journey & Social app-only tools
server.registerTool(
  "app_get_journey",
  {
    title: "Get Journey",
    description: "App-only: returns the 4-chapter Journey progression and mutual friends' positions.",
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const setsMap = await loadAllSets();
    const catalog = buildCatalog(setsMap);
    const store = readStore();
    const journey = buildJourney(catalog, store);
    const social = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: `Journey: ${journey.summary.trail_done}/${journey.summary.trail_total}` }],
      structuredContent: {
        journey,
        signedIn: social.signedIn,
        me: social.me,
        friends: social.friends,
      },
    };
  }
);

server.registerTool(
  "app_social_state",
  {
    title: "Social State",
    description: "App-only: returns current Friends profile, friends list, and gifts.",
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: snapshot.signedIn ? "Connected" : "Not signed in" }],
      structuredContent: snapshot,
    };
  }
);

server.registerTool(
  "app_social_create_profile",
  {
    title: "Create Friends Profile",
    description: "App-only: opt-in profile creation on sudoku.sulka.net/v1/players.",
    inputSchema: {
      name: z.string().min(1).max(32),
      avatar: z.number().int().min(0).max(49).default(0),
    },
    _meta: APP_ONLY,
  },
  async ({ name, avatar }) => {
    const created = await socialApi("POST", "/players", { name: name.trim(), avatar }, { requireAuth: false });
    writeAccount({ token: created.token, id: created.id, createdAt: Date.now() });
    // Push any existing local Journey progress right away
    try {
      const setsMap = await loadAllSets();
      await syncProgressToServer(buildCatalog(setsMap), readStore());
    } catch { /* non-fatal */ }
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: `Profile created for ${created.name}` }],
      structuredContent: snapshot,
    };
  }
);

server.registerTool(
  "app_social_update_profile",
  {
    title: "Update Friends Profile",
    description: "App-only: update display name, avatar, or progress sharing.",
    inputSchema: {
      name: z.string().min(1).max(32).optional(),
      avatar: z.number().int().min(0).max(49).optional(),
      share_progress: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async (args) => {
    await socialApi("PATCH", "/me", args);
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: "Profile updated" }],
      structuredContent: snapshot,
    };
  }
);

server.registerTool(
  "app_social_new_code",
  {
    title: "Rotate Friend Code",
    description: "App-only: generate a fresh friend code.",
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    await socialApi("POST", "/me/friend-code");
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: "New friend code generated" }],
      structuredContent: snapshot,
    };
  }
);

server.registerTool(
  "app_social_add_friend",
  {
    title: "Add Friend",
    description: "App-only: add a friend by friend code or accept an incoming request by id.",
    inputSchema: {
      code: z.string().optional(),
      id: z.number().int().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ code, id }) => {
    const added = await socialApi("POST", "/friends", code ? { code } : { id });
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: `Added ${added.name}` }],
      structuredContent: { ...snapshot, notice: added.mutual ? `You and ${added.name} are now mutual friends!` : `Friend request sent to ${added.name}.` },
    };
  }
);

server.registerTool(
  "app_social_remove_friend",
  {
    title: "Remove Friend",
    description: "App-only: remove a friend or decline an incoming request.",
    inputSchema: {
      id: z.number().int(),
    },
    _meta: APP_ONLY,
  },
  async ({ id }) => {
    await socialApi("DELETE", `/friends/${id}`);
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: "Removed friend" }],
      structuredContent: snapshot,
    };
  }
);

server.registerTool(
  "app_social_give_gift",
  {
    title: "Send Gift",
    description: "App-only: send an earned puzzle gift to a mutual friend.",
    inputSchema: {
      to: z.number().int(),
    },
    _meta: APP_ONLY,
  },
  async ({ to }) => {
    await socialApi("POST", "/gifts", { to });
    const snapshot = await fetchSocialSnapshot();
    return {
      content: [{ type: "text", text: "Gift sent!" }],
      structuredContent: { ...snapshot, notice: "Gift sent!" },
    };
  }
);

server.registerTool(
  "app_social_signout",
  {
    title: "Disconnect Profile",
    description: "App-only: disconnect local Friends profile token.",
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    writeAccount(null);
    return {
      content: [{ type: "text", text: "Disconnected" }],
      structuredContent: {
        signedIn: false,
        me: null,
        friends: [],
        gifts: null,
        accountUrl: `${BASE_URL}/account.html`,
      },
    };
  }
);

  return server;
}
