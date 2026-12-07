// PreToolUse hook for read-only reviewer subagents (verifier, pr-auditor). D-60.
// The agent files say "do not modify files", but a prompt is advice; this hook enforces it.
// Usage (agent frontmatter):  node "$CLAUDE_PROJECT_DIR/.claude/hooks/readonly-bash.mjs" <profile>
//   audit   git read commands and plain inspection only (pr-auditor)
//   verify  audit + install, build, test and local run commands (verifier, pr-auditor); still no git writes, no file writes,
//           except inside a git worktree under the session scratchpad (/tmp/claude-*/.../scratchpad/...): see scratchOk() (#289)
// Exit 2 blocks the call; stderr is shown to the agent.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';

const profile = process.argv[2] || 'audit';
let cmd = '';
try { cmd = JSON.parse(readFileSync(0, 'utf8'))?.tool_input?.command ?? ''; } catch { block('hook input unreadable'); }

function block(why) { process.stderr.write(`[readonly-bash:${profile}] blocked: ${why}\n`); process.exit(2); }

// ---- scratchpad-only write rules (verify profile, #289) ----
// Mutation testing needs a throwaway worktree. These commands are allowed only when every path they touch
// resolves (realpath, no ".." segments) to a location below a scratchpad directory. Anything else falls through
// to the normal DENY list and allowlist below, i.e. is refused as before.
const SCRATCH_RE = /(^|\/)(tmp|temp)\/claude-[^/]+\/(.+\/)?scratchpad\/[^/]/i;

function realish(p) {
  // realpath of the deepest existing ancestor + the not-yet-existing tail (worktree add target)
  let cur = p; const tail = [];
  for (;;) {
    try { return join(realpathSync(cur), ...tail.reverse()).replace(/\\/g, '/'); } catch {
      const up = dirname(cur);
      if (up === cur) return null;
      tail.push(basename(cur)); cur = up;
    }
  }
}
function scratchPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return false;           // absolute only: a relative path depends on an unknown cwd
  if (/[\\*?\[\]$~`]/.test(p) || p.split('/').includes('..')) return false;  // no globs, variables, backslashes, ".."
  const real = realish(p);
  return !!real && SCRATCH_RE.test(real);
}

// quote-aware split into segments and words
function splitSegments(c) {
  const segs = []; let cur = ''; let q = null;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) { cur += ch; if (ch === q) q = null; else if (q === '"' && ch === '\\') cur += c[++i] ?? ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '\\') { cur += ch + (c[++i] ?? ''); continue; }
    if (ch === ';' || ch === '\n') { segs.push(cur); cur = ''; continue; }
    if ((ch === '&' || ch === '|') && c[i + 1] === ch) { segs.push(cur); cur = ''; i++; continue; }
    if (ch === '|') { segs.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (q) return null;                       // unbalanced quote: do not guess
  segs.push(cur);
  return segs;
}
function words(seg) {
  const out = []; let cur = ''; let has = false; let q = null;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (q) { if (ch === q) q = null; else if (q === '"' && ch === '\\' && i + 1 < seg.length) cur += seg[++i]; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < seg.length) { cur += seg[++i]; has = true; continue; }
    if (/\s/.test(ch)) { if (has || cur) { out.push(cur); cur = ''; has = false; } continue; }
    if (ch === '&') return null;            // background job
    cur += ch; has = true;
  }
  if (has || cur) out.push(cur);
  return out;
}

const SED_WRITE = [
  /s([^\w\s\\])(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[0-9gpiImM]*[we]/,  // s///w file, s///e
  /(^|[;{}\n])\s*[\d,$]*\s*[wWeR]\s*\S/,                                         // w file, e cmd
];
const PERL_BAD = /\b(system|exec|open|sysopen|unlink|qx|eval|require|do|fork|rename|mkdir|rmdir|kill|glob|opendir|socket|chmod|chown|syscall|print\s*\{?\s*(STDERR|STDOUT)?\s*\w*\s*>)\b|`|s[{(\[<]/;
const PERL_E_FLAG = /s([^\w\s\\])(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[a-df-z]*e/;

function scratchOk(seg) {
  if (/[`<>]|\$\(|\$\{/.test(seg)) return false;
  const t = words(seg);
  if (!t || !t.length) return false;
  // git worktree add|remove|prune
  if (t[0] === 'git' && t[1] === 'worktree') {
    const a = t.slice(3);
    if (t[2] === 'prune') return a.every((x) => /^(-n|-v|--dry-run|--verbose)$/.test(x));
    if (t[2] === 'remove') {
      const pos = a.filter((x) => !/^(-f|--force)$/.test(x));
      return pos.length === 1 && !pos[0].startsWith('-') && scratchPath(pos[0]);
    }
    if (t[2] === 'add') {
      const pos = a.filter((x) => !/^(--detach|-f|--force|--no-checkout|-q|--quiet)$/.test(x));
      return pos.length >= 1 && pos.length <= 2 && pos.every((x) => !x.startsWith('-')) && scratchPath(pos[0]);
    }
    return false;
  }
  // git -C <scratch path> apply | checkout -- . | diff | status
  if (t[0] === 'git' && t[1] === '-C') {
    if (!scratchPath(t[2])) return false;
    const [sub, ...a] = t.slice(3);
    if (sub === 'checkout') return a.length === 2 && a[0] === '--' && a[1] === '.';
    if (sub === 'status') return a.every((x) => x.startsWith('-'));
    if (sub === 'diff') return a.every((x) => !/^--o/.test(x));            // --output writes a file
    if (sub === 'apply') return a.length > 0 && a.every((x) => x === '-' || /^-(p\d+|R|v|q)$/.test(x) || /^--(check|stat|numstat|summary|reverse|ignore-whitespace|ignore-space-change|unidiff-zero|recount|reject|whitespace=\w+)$/.test(x) || !x.startsWith('-'));
    return false;
  }
  // sed -i on files inside the scratchpad
  if (t[0] === 'sed') {
    let inplace = false; let script = null; const files = [];
    for (let i = 1; i < t.length; i++) {
      const x = t[i];
      if (x === '-e') { script = (script ?? '') + '\n' + (t[++i] ?? ''); }
      else if (/^(-i\S*|--in-place(=\S*)?)$/.test(x)) inplace = true;
      else if (/^-[Ernsuz]+$/.test(x)) continue;
      else if (x.startsWith('-')) return false;
      else if (script === null) script = x;
      else files.push(x);
    }
    if (!inplace || script === null || !files.length) return false;
    if (SED_WRITE.some((re) => re.test(script))) return false;
    return files.every(scratchPath);
  }
  // perl -i -pe on files inside the scratchpad
  if (t[0] === 'perl') {
    let inplace = false; let script = null; const files = [];
    for (let i = 1; i < t.length; i++) {
      const x = t[i];
      if (/^-[pnla]*i(\.[A-Za-z0-9]+)?$/.test(x)) { inplace = true; }
      else if (/^-[pnla]*e$/.test(x)) { script = (script ?? '') + '\n' + (t[++i] ?? ''); }
      else if (/^-[pnla]+$/.test(x)) continue;
      else if (x.startsWith('-')) return false;
      else files.push(x);
    }
    if (!inplace || script === null || !files.length) return false;
    if (PERL_BAD.test(script) || PERL_E_FLAG.test(script)) return false;
    return files.every(scratchPath);
  }
  return false;
}

function withoutScratchSegments(c) {
  const segs = splitSegments(c);
  if (!segs) return c;
  const keep = segs.filter((sg) => sg.trim() && !scratchOk(sg.trim()));
  return keep.length === segs.filter((sg) => sg.trim()).length ? c : keep.join(' ; ');
}
const rest = profile === 'verify' ? withoutScratchSegments(cmd) : cmd;

// Anything that writes files or changes state outside the checkout is refused in every profile.
const DENY = [
  /(^|[^<>&0-9])>{1,2}\s*[^&\s]/,                 // redirection into a file (2>&1 is allowed)
  /\btee\b/, /\b(rm|mv|cp|chmod|chown|ln|truncate|dd)\b/, /\bsed\b[^|]*\s-i\b/, /\bperl\b[^|]*\s-i\b/,
  /\bgit\s+(push|commit|reset|rebase|merge|cherry-pick|revert|tag|branch\s+-[dDmM]|stash|clean|restore|am|apply|config)\b/,
  /\bgh\s+(pr|issue|release|repo|workflow|api)\b/, /\b(aws|sam|vercel|terraform|kubectl)\b/,
  /\bprisma\s+(db|migrate)\b/, /\bcurl\b[^|]*\s-(X|d|F|T)\b/, /\b(npm|pnpm|yarn)\s+(publish|version)\b/,
  /\.env\b/, /~\/\.aws|\$HOME\/\.aws/,
];
for (const re of DENY) if (re.test(rest)) block(`matches ${re}`);

// Each segment of a compound command must start with an allowed program.
const AUDIT = /^(git\s+(fetch|log|show|diff|status|rev-parse|ls-files|ls-tree|cat-file|merge-base|branch(\s+--?(list|show-current|a|r|v))*|checkout\s+--detach)\b|cat|head|tail|wc|ls|grep|rg|find|sort|uniq|cut|awk|jq|echo|printf|pwd|test|\[)\b/;
const VERIFY = /^(npm\s+(ci|test|run|exec)|npx|node|pnpm\s+(i|install|test|run)|python3?|pytest|pip\s+install|cfn-lint|sam\s+validate|curl|sleep|timeout|kill|docker\s+(compose\s+)?(up|run|ps|logs|exec)|psql)\b/;
const allowed = profile === 'verify' ? [AUDIT, VERIFY] : [AUDIT];

for (const seg of rest.split(/&&|\|\||;|\||\n/).map((s) => s.trim().replace(/^\(+|\)+$/g, '').replace(/^(\w+=\S*\s+)+/, ''))) {
  if (!seg) continue;
  if (!allowed.some((re) => re.test(seg))) block(`"${seg.slice(0, 60)}" is not on the ${profile} list`);
}
process.exit(0);
