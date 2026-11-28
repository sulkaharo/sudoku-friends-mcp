import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const child = spawn(path.join(PLUGIN_ROOT, "bin", "sudoku-server"), [
  `--data-dir=${path.join(PLUGIN_ROOT, ".test-data")}`,
], {
  env: { ...process.env, SUDOKU_BASE_URL: process.env.SUDOKU_BASE_URL || "https://sudoku.sulka.net" },
  stdio: ["pipe", "pipe", "inherit"],
});

let buf = "";
const pending = new Map();
let nextId = 1;

child.stdout.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const init = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "0.1.0" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  console.log("server:", init.serverInfo, "caps:", Object.keys(init.capabilities));

  const tools = await rpc("tools/list");
  console.log("tools:", tools.tools.map((t) => ({ name: t.name, meta: t._meta })));

  const resources = await rpc("resources/list");
  console.log("resources:", resources.resources.map((r) => ({ uri: r.uri, mimeType: r.mimeType })));

  const htmlRes = await rpc("resources/read", { uri: "ui://sudoku/app.html" });
  console.log("html bytes:", Buffer.byteLength(htmlRes.contents[0].text, "utf8"), "mime:", htmlRes.contents[0].mimeType);

  const play = await rpc("tools/call", { name: "play_sudoku", arguments: { variant: "Gears", difficulty: "medium" } });
  const sc = play.structuredContent;
  console.log("play_sudoku:", {
    puzzleId: sc.puzzleId,
    name: sc.name,
    level: sc.level,
    givens: sc.givensCount,
    pickerCount: sc.picker.length,
    hasSolutionLeak: "solution" in sc || "path" in sc,
    sourceBaseUrl: sc.sourceBaseUrl,
  });
  console.log("content text:", play.content[0].text);

  const hint = await rpc("tools/call", {
    name: "app_get_hint",
    arguments: { puzzleId: sc.puzzleId, board: new Array(81).fill(0), hintLevel: 1 },
  });
  console.log("hint L1:", hint.structuredContent);

  const check = await rpc("tools/call", {
    name: "app_check_board",
    arguments: { puzzleId: sc.puzzleId, board: new Array(81).fill(0) },
  });
  console.log("check:", check.structuredContent);

  const journey = await rpc("tools/call", { name: "app_get_journey", arguments: {} });
  const j = journey.structuredContent.journey;
  console.log("journey:", {
    summary: j.summary,
    chapters: j.chapters.map((c) => `${c.label}:${c.done}/${c.total}`),
  });

  const social = await rpc("tools/call", { name: "app_social_state", arguments: {} });
  console.log("social:", { signedIn: social.structuredContent.signedIn, accountUrl: social.structuredContent.accountUrl });

  const modelJourney = await rpc("tools/call", { name: "get_journey_progress", arguments: {} });
  console.log("model get_journey_progress:\n" + modelJourney.content[0].text);

  const modelFriends = await rpc("tools/call", { name: "get_friends", arguments: {} });
  console.log("model get_friends:\n" + modelFriends.content[0].text);

  const coachHint = await rpc("tools/call", { name: "get_puzzle_hint", arguments: { level: 1 } });
  console.log("model get_puzzle_hint L1:\n" + coachHint.content[0].text);
} finally {
  child.kill();
}
