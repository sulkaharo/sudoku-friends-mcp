import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createSudokuServer, PLUGIN_ROOT } from "./core.mjs";

const HOST = process.env.MCP_HOST || "127.0.0.1";
const PORT = Number(process.env.MCP_PORT || 8788);
const BASE_URL = process.env.SUDOKU_BASE_URL || "https://sudoku.sulka.net";
const DATA_ROOT = process.env.SUDOKU_DATA_DIR || path.join(PLUGIN_ROOT, ".http-data");

// Active MCP sessions: sessionId -> { server, transport, lastSeen }
const sessions = new Map();
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of sessions.entries()) {
    if (s.lastSeen < cutoff) {
      s.transport.close().catch(() => {});
      sessions.delete(id);
    }
  }
}, 15 * 60 * 1000).unref();

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

const httpServer = http.createServer(async (req, res) => {
  setCors(res);
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === "/health" || url.pathname === "/mcp/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, sessions: sessions.size, baseUrl: BASE_URL }));
    return;
  }

  if (url.pathname !== "/mcp") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. MCP endpoint is at /mcp." }));
    return;
  }

  try {
    const sid = req.headers["mcp-session-id"];
    if (typeof sid === "string" && sessions.has(sid)) {
      const entry = sessions.get(sid);
      entry.lastSeen = Date.now();
      await entry.transport.handleRequest(req, res);
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Missing or expired Mcp-Session-Id. Send an initialize POST first." }));
      return;
    }

    // Create a new stateful MCP session
    const sessionId = randomUUID();
    const sessionDir = path.join(DATA_ROOT, "sessions", sessionId);
    const server = createSudokuServer({ dataDir: sessionDir, baseUrl: BASE_URL });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => sessionId,
    });
    transport.onclose = () => {
      sessions.delete(sessionId);
    };
    await server.connect(transport);
    sessions.set(sessionId, { server, transport, lastSeen: Date.now() });
    await transport.handleRequest(req, res);
  } catch (err) {
    console.error("sudoku-friends HTTP MCP error:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message || "Internal server error" }));
    }
  }
});

httpServer.listen(PORT, HOST, () => {
  console.log(`sudoku-friends MCP HTTP listening on http://${HOST}:${PORT}/mcp (source: ${BASE_URL})`);
});
