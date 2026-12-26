// installer/page.mjs
// THE ONE TWEAK PAGE A NEW PERSON SEES BEFORE TWEAK (Ilya 2026-10-24: "the tweak sign in ... than
// login with wix user and the app show a installing loading progress bar while it loads, than show
// the teams welcome page"). Served on 127.0.0.1:5169 by installer/install.sh, in Tweak's brand look.
// 1. Sign in: GitHub's own sign-in with the account the person uses for Wix; the code is shown the
//    moment gh prints it. That account must be an active member of wix-private, else nothing more
//    is downloaded. Tweak's two repo invitations (the app and the teams) are accepted for them.
// 2. Progress: the installer writes ~/Tweak/install-progress.json; this page draws it as a bar.
// 3. Open: this same window turns into Tweak once Tweak answers. No second window and no Finder
//    window (2026-10-28, Dolev: Finder came to the front, the Tweak window hid behind it).
// The page is opened as Chrome's app window (open -na "Google Chrome" --args --app=<url>), never a
// tab, so the whole install looks like one app. Only GitHub's own page opens as a normal tab.
// Every failure names the next step. Node built-ins only: this runs before anything is installed.
// The words and the drawing are in page-html.mjs, beside this file.
// Public on purpose: no Wix code here.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { W, pageHtml, signinRefusal, TWEAK_URL, MOVE_URL } from './page-html.mjs';

export { pageHtml, signinRefusal, TWEAK_URL, MOVE_URL };

export const TWEAK_REPOS = ['wix-private/tweak-app', 'ilyasver/tweak-teams'];
export const CODE_RE = /[A-Z0-9]{4}-[A-Z0-9]{4}/;
const PORT = 5169;
const TWEAK_PORT = 5170;
export const GITHUB_URL = 'https://github.com/login/device';
const HOME = os.homedir();
const SIGNIN_FILE = path.join(HOME, 'Tweak', '.signin.json');
const PROGRESS_FILE = path.join(HOME, 'Tweak', 'install-progress.json');
const ghRun = (args, { input, env = process.env, onData } = {}) => new Promise((resolve) => {
  const child = spawn('gh', args, { env });
  let out = '';
  const take = (b) => { const s = String(b); out += s; onData?.(s); };
  child.stdout.on('data', take); child.stderr.on('data', take);
  if (input !== undefined) { child.stdin.write(input); child.stdin.end(); }
  child.on('close', (code) => resolve({ ok: code === 0, out }));
});

/** The commands that open this page: Chrome's app window first, then a Chrome tab, then the
 *  default browser. Each is tried only when the one before it failed. */
export const windowAttempts = (url) => [['-na', 'Google Chrome', '--args', `--app=${url}`], ['-a', 'Google Chrome', url], [url]];
export function openInstallerWindow(url, run = (args, cb) => execFile('open', args, cb)) {
  const tries = windowAttempts(url);
  const go = (i) => { if (i < tries.length) run(tries[i], (e) => { if (e) go(i + 1); }); };
  go(0);
}
/** GitHub's own device page: a normal Chrome tab (an app window would make it a pop-up), else the default browser. */
export function openTab(url, run = (args, cb) => execFile('open', args, cb)) {
  run(['-a', 'Google Chrome', url], (e) => { if (e) run([url], () => {}); });
}

/* Whether Tweak itself can be shown, from the launcher's status answer. The launcher answers 200 while
   the server behind it is still starting, so only its own word counts: phase "ready", or "other"
   (Tweak already served by another copy). Anything unreadable is not ready. */
export function tweakReady(statusCode, bodyText) {
  if (statusCode !== 200) return false;
  try { const s = JSON.parse(String(bodyText ?? '')); return s?.phase === 'ready' || (s?.phase === 'other' && Boolean(s?.other)); } catch { return false; }
}
export function readProgress(file = PROGRESS_FILE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
/** What "copy a problem report" puts on the clipboard: what stopped, and the end of the install's log. */
export function problemReport(progress, log = path.join(HOME, 'Tweak', 'install.log')) {
  let tail = '';
  try { tail = fs.readFileSync(log, 'utf8').split('\n').slice(-80).join('\n'); } catch { /* no log yet */ }
  return `Tweak install: ${progress?.failed ?? progress?.label ?? 'stopped'}\n\n${tail}`;
}

/** Sign in (unless `already`), find the Wix account, accept Tweak's invitations. */
export async function signinSteps({ gh = ghRun, onCode, onAccounts, onName, already = false }) {
  if (!already) {
    let shown = false;
    const r = await gh(['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'], {
      input: '\n',
      onData: (chunk) => { const code = chunk.match(CODE_RE)?.[0]; if (code && !shown) { shown = true; onCode?.(code); } },
    });
    if (!r.ok) return { ok: false, sentence: W.notDone };
  }
  const status = await gh(['auth', 'status', '--hostname', 'github.com']);
  const accounts = [...status.out.matchAll(/account (\S+)/g)].map((m) => m[1]);
  /* The active account, for a sign-in gh holds as a GH_TOKEN setting: gh cannot hand that one out by name. */
  const active = status.out.match(/account (\S+)[^\n]*\n\s*- Active account: true/)?.[1] ?? null;
  let wixAccount = null;
  let tok = '';
  let sso = false;
  for (const a of accounts) {
    const byName = await gh(['auth', 'token', '--hostname', 'github.com', '--user', a]);
    const t = (byName.ok ? byName : a === active ? await gh(['auth', 'token', '--hostname', 'github.com']) : byName).out.trim();
    const m = await gh(['api', 'user/memberships/orgs/wix-private', '--jq', '.state'], { env: { ...process.env, GH_TOKEN: t } });
    if (m.out.trim() === 'active') { wixAccount = a; tok = t; break; }
    if (!m.ok && /HTTP 403|SAML/.test(m.out)) sso = true;   // a member who has not allowed this sign-in for Wix yet
  }
  if (!wixAccount) { onAccounts?.(accounts); return { ok: false, sentence: sso ? W.sso : W.notWix }; }
  const asWix = { env: { ...process.env, GH_TOKEN: tok } };
  const inv = await gh(['api', 'user/repository_invitations'], asWix);
  let list = []; try { list = JSON.parse(inv.out || '[]'); } catch { list = []; }
  for (const i of list) if (TWEAK_REPOS.includes(i.repository?.full_name)) await gh(['api', '-X', 'PATCH', `user/repository_invitations/${i.id}`], asWix);
  /* The first name greets the person while Tweak installs. Without one the headline is plain: a login is never shown as a name. */
  if (onName) onName((await gh(['api', 'user', '--jq', '.name // ""'], asWix)).out.trim());
  return { ok: true, wixAccount };
}

/** How long Tweak may take to answer after the install's last step before the install counts as failed at "ready". */
export const READY_LIMIT_MS = 10 * 60_000;

/**
 * The end of an install, as the installer's reports say it: "finished" the first time Tweak answers after the last
 * step, with the wait for it as the "ready" step; "failed" at "ready" when it has not answered within READY_LIMIT_MS,
 * with the launcher's last phase and failure word. Each is said once. `failAtReady` false: an install that never starts
 * Tweak (TWEAK_INSTALL_NO_OPEN, a lab) is never called failed for it. Pure: `tell(name, fields)` sends.
 */
export function installEnd(tell, now = () => Date.now(), { failAtReady = true } = {}) {
  let openAt = null;
  let said = false;
  return ({ open, up, phase, failure }) => {
    if (said || !open) return;
    openAt ??= now();
    if (up) { said = true; tell('install step', { step: 'ready', ms: now() - openAt }); tell('install finished', {}); }
    else if (failAtReady && now() - openAt > READY_LIMIT_MS) { said = true; tell('install failed', { step: 'ready', ...(phase ? { phase } : {}), ...(failure ? { reason: failure } : {}) }); }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  /* The installer's reports (installer/telemetry.mjs), loaded on the first report and again later while it is missing:
     install.sh downloads it in the background, and a page from an install.sh that never does still runs. Never
     awaited; never throws. */
  let sender;
  const tell = (name, fields) => { void (sender ??= import('./telemetry.mjs').catch(() => { sender = undefined; return null; })).then((m) => m?.tellInstall(name, fields)).catch(() => {}); };
  const endOfInstall = installEnd(tell, undefined, { failAtReady: !process.env.TWEAK_INSTALL_NO_OPEN });
  let state = { phase: 'code', code: '' };
  /* Whether Tweak answers yet: the window moves to Tweak only then, so it never lands on an error page. */
  let tweakUp = false;
  let launcher = {};
  setInterval(() => {
    const r = http.get({ host: '127.0.0.1', port: TWEAK_PORT, path: '/__launcher/status', timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        tweakUp = tweakReady(res.statusCode, body);
        try { const j = JSON.parse(body); launcher = { phase: typeof j?.phase === 'string' ? j.phase : null, failure: typeof j?.failure === 'string' ? j.failure : null }; } catch { /* not the launcher */ }
      });
    });
    r.on('error', () => { tweakUp = false; }); r.on('timeout', () => r.destroy());
    endOfInstall({ open: Boolean(readProgress()?.open), up: tweakUp, ...launcher });
  }, 1000);
  const current = () => (state.phase === 'progress' ? { ...state, progress: readProgress(), tweakUp } : state);
  const server = http.createServer((req, res) => {
    if (req.url === '/state') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(current())); return; }
    if (req.url === '/github' && req.method === 'POST') {
      openTab(GITHUB_URL);
      if (state.phase === 'code') state = { ...state, opened: true };
      /* "Tweak goes on by itself": once the person pressed to allow it, ask again until GitHub says yes. */
      else if (state.phase === 'failed' && state.kind === 'sso') void untilAllowed();
      res.end('{}'); return;
    }
    if (req.url === '/again' && req.method === 'POST') { state = { phase: 'code', code: '' }; void run({ tryAlready: false }); res.end('{}'); return; }
    if (req.url === '/report') { res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end(problemReport(readProgress())); return; }
    res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(pageHtml(current()));
  }).listen(PORT, '127.0.0.1', () => { if (!process.env.TWEAK_INSTALL_NO_WINDOW) openInstallerWindow(`http://127.0.0.1:${PORT}`); void run({ tryAlready: true }); });
  let name = '';
  let accounts = [];
  const listen = { onName: (n) => { name = n; }, onAccounts: (a) => { accounts = a; } };
  const signedIn = (r) => {
    state = { phase: 'progress', login: r.wixAccount, ...(name ? { name } : {}) };
    fs.mkdirSync(path.dirname(SIGNIN_FILE), { recursive: true });
    fs.writeFileSync(SIGNIN_FILE, JSON.stringify(r), { mode: 0o600 });
  };
  let asking = false;
  async function untilAllowed() {
    if (asking) return;
    asking = true;
    for (let i = 0; i < 100 && state.phase === 'failed' && state.kind === 'sso'; i++) {
      await new Promise((ok) => setTimeout(ok, 4000));
      if (state.phase !== 'failed') break;
      const r = await signinSteps({ already: true, ...listen });
      if (r.ok && state.phase === 'failed') signedIn(r);
    }
    asking = false;
  }
  async function run({ tryAlready }) {
    fs.rmSync(SIGNIN_FILE, { force: true });
    let code = '';
    const onCode = (c) => { code = c; state = { phase: 'code', code }; };
    /* The person pasted the line again: gh may already be signed in with an active wix-private
       member. Use that and skip GitHub's device sign-in. "Sign in again" always runs the full one. */
    let r = tryAlready ? await signinSteps({ already: true, onCode, ...listen }) : { ok: false };
    if (!r.ok) r = await signinSteps({ onCode, ...listen });
    if (!r.ok) {
      const kind = signinRefusal(r.sentence);
      state = { phase: 'failed', sentence: r.sentence, kind, ...(code ? { code } : {}), ...(kind === 'not-wix' && accounts.length ? { accounts } : {}) };
      tell('install signin refused', { reason: kind });
      return;
    }
    signedIn(r);
  }
  /* Stop a minute after Tweak answered. After an hour it stops only once the install has gone quiet for 15 minutes
     (2026-10-29 council: a slow sign-in plus a slow install closed the window mid-install). */
  setInterval(() => { if (readProgress()?.open && tweakUp) setTimeout(() => process.exit(0), 60_000); }, 5000);
  const started = Date.now();
  setInterval(() => { let moved = 0; try { moved = fs.statSync(PROGRESS_FILE).mtimeMs; } catch { /* no install yet */ } if (Date.now() - started > 3_600_000 && Date.now() - moved > 15 * 60_000) process.exit(0); }, 60_000);
  process.on('SIGTERM', () => { server.close(); process.exit(0); });
}
