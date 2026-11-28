import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "..", "..");

const boardJs = fs.readFileSync(path.join(REPO_ROOT, "web", "board.js"), "utf8");
const appCss = fs.readFileSync(path.join(PLUGIN_ROOT, "ui", "app.css"), "utf8");

const bundled = await esbuild.build({
  entryPoints: [path.join(PLUGIN_ROOT, "ui", "app.mjs")],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
  target: ["es2022"],
});

const appJs = bundled.outputFiles[0].text;
const escapeScript = (s) => s.replace(/<\/script>/gi, "<\\/script>");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sudoku &amp; Friends</title>
<style>
${appCss}
</style>
</head>
<body>
  <div id="loading" class="loading">
    <p id="loading-text">Fetching puzzle from sudoku.sulka.net…</p>
  </div>

  <div id="app-shell" class="shell" hidden>
    <nav id="top-nav" class="top-nav" role="tablist" aria-label="Sudoku &amp; Friends navigation">
      <button type="button" class="nav-tab" role="tab" data-view="journey" aria-selected="true">Journey</button>
      <button type="button" class="nav-tab" role="tab" data-view="library" aria-selected="false">Library</button>
      <button type="button" class="nav-tab" role="tab" data-view="friends" aria-selected="false">Friends</button>
    </nav>

    <div id="view-journey" class="view-panel">
      <div id="journey-body"></div>
      <div class="app-promo" id="journey-promo" hidden>
        <span>Play offline &amp; sync your Journey on iOS, Android &amp; Web</span>
        <button type="button" class="link-btn" id="btn-promo-site">sudoku.sulka.net ↗</button>
      </div>
    </div>

    <div id="view-library" class="view-panel" hidden>
      <header class="head">
        <div class="title-group">
          <h1 id="puzzle-name" class="title">Sudoku &amp; Friends</h1>
          <span id="tier-badge" class="badge" data-tier="2">Easy</span>
          <span id="givens-meta" class="meta"></span>
        </div>
        <span id="status-pill" class="meta" hidden></span>
        <span id="timer" class="timer">0:00</span>
      </header>

      <div class="switcher">
        <select id="variant-select" aria-label="Choose variant"></select>
        <div id="level-pills" class="lv-pills"></div>
        <button type="button" id="btn-random" class="icon-btn" title="Random puzzle">🎲</button>
      </div>

      <div id="solved-banner" class="solved-banner" hidden>Puzzle solved! Check your Journey tab or pick another variant.</div>

      <div class="main">
        <div class="board-card">
          <svg id="board" viewBox="0 0 660 660" tabindex="0" role="grid" aria-label="Sudoku board"></svg>
        </div>

        <div class="side">
          <div id="mode-bar" class="mode-bar" role="group" aria-label="Entry mode">
            <button type="button" class="mode-btn" data-mode="digit" aria-pressed="true">Digit</button>
            <button type="button" class="mode-btn" data-mode="corner" aria-pressed="false">Corner</button>
            <button type="button" class="mode-btn" data-mode="centre" aria-pressed="false">Centre</button>
            <button type="button" class="mode-btn" data-mode="colour" aria-pressed="false">Colour</button>
          </div>

          <div id="keypad" class="keypad mode-digit"></div>

          <div class="actions">
            <button type="button" id="btn-undo">Undo</button>
            <button type="button" id="btn-erase">Erase</button>
            <button type="button" id="btn-check">Check</button>
            <button type="button" id="btn-hint" class="accent">Hint</button>
          </div>

          <div id="hint-box" class="hint-box" hidden>
            <p id="hint-text"></p>
            <div class="hint-actions">
              <button type="button" id="btn-hint-more">Explain</button>
              <button type="button" id="btn-hint-close">Dismiss</button>
            </div>
          </div>

          <details class="rules-card" open>
            <summary>How to play</summary>
            <p id="rules-blurb" class="rules-blurb"></p>
            <div id="rules-guides"></div>
            <pre id="rules-full" class="rules-full"></pre>
          </details>

          <div class="foot">
            <span>Keys: 1–9, Shift corner, Alt centre</span>
            <span>
              <button type="button" id="btn-reset" class="link-btn">Reset</button>
              ·
              <button type="button" id="btn-web" class="link-btn" hidden>Also on Web · iOS · Android</button>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div id="view-friends" class="view-panel" hidden>
      <div id="friends-body"></div>
    </div>
  </div>

<script>
${escapeScript(boardJs)}
</script>
<script>
${escapeScript(appJs)}
</script>
</body>
</html>
`;

const distDir = path.join(PLUGIN_ROOT, "dist");
fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, "app.html");
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KB)`);
