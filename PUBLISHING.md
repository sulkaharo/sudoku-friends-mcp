# Publishing Sudoku & Friends (Antigravity & Claude)

This directory is a single shared MCP App bundle that targets **three** surfaces from the same codebase (`server/core.mjs` + `dist/app.html`):

---

## 1. Antigravity Marketplace
All required files are already in place:
- `plugin.json` (name, displayName, Marketplace discovery description, logo, suggestedPrompts)
- `mcp_config.json` + `bin/sudoku-server`
- `skills/sudoku/SKILL.md` + `rules/AGENTS.md`
- `dist/app.html` (self-contained MCP App UI, ~386 KB)

**Steps to publish:**
1. Make sure `npm run build` has been run and `dist/app.html` is fresh.
2. Exclude local dev artifacts (`.data/`, `.test-data/`, `.http-data/`).
3. Submit the `plugin/sudoku-friends/` repository/folder to the Antigravity Marketplace submission process (or share the repo URL for direct plugin installation).
4. For local testing, sync to `~/.gemini/config/plugins/sudoku-friends/`.

---

## 2. Claude Desktop (`.mcpb` Desktop Extension)
`manifest.json` follows the **MCPB v0.3** spec and runs the exact same stdio server (`server/index.mjs`) + interactive MCP App UI (`dist/app.html`).

**Steps to package & share:**
```bash
cd plugin/sudoku-friends
npm run build
npm run pack:mcpb
```
This produces `sudoku-friends.mcpb`:
- **Direct install:** Users double-click `sudoku-friends.mcpb` or drag it into Claude Desktop (Settings → Extensions).
- **Claude Desktop Extensions Directory:** Submit `sudoku-friends.mcpb` (and link your public repo + `https://sudoku.sulka.net/privacy`) through Anthropic's Desktop Extensions submission form.

*(You can also test it in Claude Desktop immediately without packing by adding `node /Users/sulka/dev/sudoku/plugin/sudoku-friends/server/index.mjs` to `claude_desktop_config.json`.)*

---

## 3. Claude.ai / Claude Connectors Directory (Remote MCP App)
`server/http.mjs` exposes the exact same MCP server and interactive `ui://sudoku/app.html` over **Streamable HTTP** (`POST/GET/DELETE /mcp`, plus `/health`).

**Steps to deploy on `sudoku.sulka.net`:**
1. Run `server/http.mjs` as a systemd service on your droplet (e.g. `MCP_HOST=127.0.0.1 MCP_PORT=8788 SUDOKU_BASE_URL=https://sudoku.sulka.net SUDOKU_DATA_DIR=/var/lib/sudoku-mcp node server/http.mjs`).
2. Add a Caddy reverse-proxy rule on `sudoku.sulka.net`:
   ```caddy
   handle /mcp* {
     reverse_proxy 127.0.0.1:8788
   }
   ```
   *(Make sure Cloudflare's Cache Rule excludes `/mcp*`, just like `/v1/*`.)*
3. **Test as a Custom Connector in Claude.ai:** Settings → Connectors → Add custom connector → `https://sudoku.sulka.net/mcp`.
4. **Submit to the Claude Connectors Directory:** Once verified as a Custom Connector (with your `/privacy` page and OAuth 2.1 if you want persistent cross-session user accounts on Claude.ai), submit `https://sudoku.sulka.net/mcp` via Anthropic's Connectors Directory review portal.

---

## 4. OpenAI / ChatGPT Apps Directory (Skybridge MCP App)
The exact same `server/http.mjs` endpoint (`https://sudoku.sulka.net/mcp`) and `dist/app.html` bundle now also expose OpenAI Apps SDK metadata:
- Resource `ui://sudoku/openai.html` with `mimeType: "text/html+skybridge"`
- `_meta["openai/outputTemplate"]` + `_meta["openai/widgetAccessible"]: true`
- Automatic `window.openai` Skybridge adapter in `ui/app.mjs` (falls back to `@modelcontextprotocol/ext-apps` on Antigravity & Claude)

**Steps to test & publish in ChatGPT:**
1. Deploy `server/http.mjs` behind Caddy at `https://sudoku.sulka.net/mcp` (same single deployment as Claude.ai!).
2. In ChatGPT (**Settings → Apps & Connectors → Developer Mode → Create**), point to `https://sudoku.sulka.net/mcp` to test the live interactive Sudoku board, Journey, and Friends inline in ChatGPT.
3. Submit the verified app (with your `https://sudoku.sulka.net/privacy` URL and icon) through the OpenAI ChatGPT Apps Directory submission portal.
