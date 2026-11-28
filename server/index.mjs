import os from "node:os";
import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSudokuServer } from "./core.mjs";

function parseDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data-dir=")) return arg.slice("--data-dir=".length);
  }
  if (process.env.SUDOKU_DATA_DIR) return process.env.SUDOKU_DATA_DIR;
  // Default persistent user data dir (works cleanly for Claude Desktop .mcpb too)
  return path.join(os.homedir(), ".config", "sudoku-friends-mcp");
}

const server = createSudokuServer({
  dataDir: parseDataDir(),
  baseUrl: process.env.SUDOKU_BASE_URL || "https://sudoku.sulka.net",
});

const transport = new StdioServerTransport();
await server.connect(transport);
