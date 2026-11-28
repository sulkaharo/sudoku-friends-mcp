# Sudoku & Friends — MCP App (Antigravity · Claude · ChatGPT)

Play handcrafted classic and variant Sudokus from [sudoku.sulka.net](https://sudoku.sulka.net) directly inside **Antigravity**, **Claude Desktop**, **Claude.ai**, and **ChatGPT** — complete with an interactive SVG board, spoiler-free visual **How to Play** mini-boards, a 4-chapter **Social Journey**, **Friends**, and verified, hallucination-free coaching hints.

## Features
- **95+ handcrafted puzzle variants** fetched live from `sudoku.sulka.net` (Classic, Killer, Thermo, Arrows, German Whispers, Gears, Dozen Lines, Zippers, Nabner, Modular, Lockout, Bridges, Lanterns, Square-Sum Lines, Square Chains, and more).
- **Interactive MCP App board** (`ui://sudoku/app.html` & `ui://sudoku/openai.html`): click/drag selection, keyboard entry (`1–9`, `Shift+1–9` corner marks, `Alt+1–9` centre marks), colour shading, undo/redo, live conflict checking, and light/dark theme support.
- **Journey · Library · Friends navigation:** track your 4-chapter Journey, create an opt-in Friends profile (`XXXX-XXXX` friend code), and see mutual friends on the trail.
- **Hallucination-free coaching (`get_puzzle_hint`):** ask your agent for a nudge when stuck — backed by the server's verified human solve path without ever leaking the full solution.

## Install

### Antigravity
Install directly from the **Antigravity Marketplace** (*Sudoku & Friends*), or clone into `~/.gemini/config/plugins/sudoku-friends` and run `npm ci --omit=dev`.

### Claude Desktop (one-click `.mcpb`)
1. Download `sudoku-friends.mcpb` from [GitHub Releases](https://github.com/sulkaharo/sudoku-friends-mcp/releases/latest).
2. Double-click the `.mcpb` file (or drag it into **Claude Desktop → Settings → Extensions**).

### Claude.ai & ChatGPT (Remote MCP)
Add the Streamable HTTP endpoint as a Custom Connector / Developer Mode App:
```text
https://sudoku.sulka.net/mcp
```

## Privacy
Puzzle state stays local in your client data directory. Friends profiles are strictly opt-in via [sudoku.sulka.net/privacy](https://sudoku.sulka.net/privacy). No cookies or third-party trackers.

## License
MIT
