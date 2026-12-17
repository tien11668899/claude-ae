// Claude Bridge for Premiere Pro - the CEP panel half of claude-ae's Premiere support.
//
// Polls <root>/.spool/pr for <id>.cmd.json files written by the claude-ae MCP server, runs each
// through ClaudePR.run (jsx/PremiereBridge.jsx, loaded by the manifest's ScriptPath) and writes
// <id>.res.json. heartbeat.json is refreshed every second, also while Premiere is busy with a
// long command, because this panel runs in its own process.
(function () {
  'use strict';
  const fs = require('fs');
  const path = require('path');

  const VERSION = '0.1.0';
  const TICK_MS = 80;
  const BEAT_MS = 1000;
  const PROJECT_MS = 3000;

  // The installed extension is a junction to <root>/pr, so resolve it back to the repository.
  const page = decodeURIComponent(location.pathname).replace(/^\/(?=[A-Za-z]:)/, '');
  const prDir = fs.realpathSync(path.dirname(page));
  const root = path.dirname(prDir);
  const spool = path.join(root, '.spool', 'pr');
  const jsxPath = path.join(prDir, 'jsx', 'PremiereBridge.jsx');
  fs.mkdirSync(path.join(spool, 'frames'), { recursive: true });

  const stateEl = document.getElementById('state');
  const logEl = document.getElementById('log');
  let busy = false;
  let op = null;
  let project = '';
  let handled = 0;
  let lastProject = 0;

  function show(line) {
    const lines = logEl.textContent ? logEl.textContent.split('\n') : [];
    lines.unshift(new Date().toLocaleTimeString() + '  ' + line);
    logEl.textContent = lines.slice(0, 40).join('\n');
  }

  function setState(text, on) {
    stateEl.textContent = text;
    stateEl.className = on ? 'on' : 'off';
  }

  // Non-ASCII is escaped so the script text reaches ExtendScript unchanged in any code page.
  function literal(v) {
    return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  }

  function evalScript(script) {
    return new Promise((resolve) => window.__adobe_cep__.evalScript(script, resolve));
  }

  function writeAtomic(file, text) {
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
  }

  function beat() {
    try {
      writeAtomic(path.join(spool, 'heartbeat.json'), JSON.stringify({
        time: Date.now(), busy, op, project, host: 'Premiere Pro', version: VERSION, handled,
      }));
    } catch (e) {
      show('heartbeat failed: ' + e.message);
    }
  }

  async function refreshProject() {
    lastProject = Date.now();
    const p = await evalScript('typeof ClaudePR === "undefined" ? "" : ClaudePR.projectPath()');
    if (typeof p === 'string' && p !== 'EvalScript error.') project = p;
  }

  function parseResult(out) {
    if (out === undefined || out === null || out === 'EvalScript error.') {
      return { ok: false, error: 'ExtendScript failed to run the command. Try pr_reload_bridge, or reopen the Claude Bridge panel.' };
    }
    try {
      return JSON.parse(out);
    } catch (e) {
      return { ok: false, error: 'Unreadable answer from ExtendScript: ' + String(out).slice(0, 300) };
    }
  }

  async function reload() {
    const out = await evalScript('$.evalFile(' + literal(jsxPath.replace(/\\/g, '/')) + '); ClaudePR.version');
    if (out === 'EvalScript error.') return { ok: false, error: 'PremiereBridge.jsx failed to load' };
    return { ok: true, result: { reloaded: out, jsx: jsxPath } };
  }

  async function tick() {
    if (busy) return;
    let files;
    try {
      files = fs.readdirSync(spool).filter((f) => f.endsWith('.cmd.json')).sort();
    } catch (e) {
      return;
    }
    if (!files.length) {
      if (Date.now() - lastProject > PROJECT_MS) refreshProject();
      return;
    }
    const file = path.join(spool, files[0]);
    let cmd;
    try {
      cmd = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.unlinkSync(file);
    } catch (e) {
      return; // the server cancelled it meanwhile
    }
    busy = true;
    op = cmd.op;
    beat();
    setState('Running ' + cmd.op + '...', true);
    const started = Date.now();
    let res;
    try {
      res = cmd.op === 'reload'
        ? await reload()
        : parseResult(await evalScript('ClaudePR.run(' + literal(cmd.op) + ',' + literal(cmd.args || {}) + ')'));
    } catch (e) {
      res = { ok: false, error: String((e && e.message) || e) };
    }
    res.id = cmd.id;
    try {
      writeAtomic(path.join(spool, cmd.id + '.res.json'), JSON.stringify(res));
    } catch (e) {
      show('cannot write result: ' + e.message);
    }
    handled++;
    busy = false;
    op = null;
    beat();
    setState('Running  -  ' + handled + ' commands', true);
    show(cmd.op + (res.ok ? '' : '  FAILED: ' + res.error) + '  (' + (Date.now() - started) + ' ms)');
  }

  setState('Running', true);
  show('spool ' + spool);
  beat();
  refreshProject();
  setInterval(beat, BEAT_MS);
  setInterval(tick, TICK_MS);
})();
