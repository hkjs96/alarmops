// PreToolUse check for read-only reviewer subagents. D-60, #294.
// Called by guard.mjs with the subagent's profile (agent_type → profile), or from agent frontmatter where that runs:
//   node "$CLAUDE_PROJECT_DIR/.claude/hooks/readonly-bash.mjs" <profile>
//   audit   read-only git and plain inspection (security, docs-auditor)
//   mutate  audit + exactly `node <project>/.claude/tools/mutate.mjs '<json>'` (pr-auditor)
//   verify  install, build, test and local run commands (verifier). node/npm run arbitrary code, so this profile only
//           refuses the obvious write commands; it does not guarantee "no writes".
// Exit 2 blocks the call; stderr is shown to the agent. Anything not recognised is blocked (fail-closed).
//
// audit/mutate do not pattern-match the raw text (quotes and backslashes let `-e''xec` become `-exec`, #301 review).
// They split the command into shell words the way bash would, refuse every character that bash would expand or treat
// specially outside quotes ($ ` \ * ? [ ] { } ( ) < ! # & and ~ at a word start or after = :), remove the quotes, and
// then check each command against a per-program allow list of options on the unquoted words.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const profile = process.argv[2] || 'audit';
function block(why) { process.stderr.write(`[readonly-bash:${profile}] blocked: ${why}\n`); process.exit(2); }
if (!['audit', 'mutate', 'verify'].includes(profile)) block('unknown profile');

let cmd = '';
try {
  cmd = JSON.parse(readFileSync(0, 'utf8'))?.tool_input?.command;
  if (typeof cmd !== 'string') throw new Error('no command');
} catch { block('hook input unreadable'); }

const HERE = dirname(fileURLToPath(import.meta.url));
const MUTATE_TOOL = resolve(HERE, '..', 'tools', 'mutate.mjs');
const PROJECT = resolve(HERE, '..', '..');


// ---------------------------------------------------------------- audit / mutate
function strictCheck(raw) {
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(raw)) block('control character');
  // mutate: the one extra command. One single-quoted argument, no quote or line break inside: bash expands nothing.
  if (profile === 'mutate') {
    const m = /^node ([^\s'"]+) '([^'\r\n]*)'$/.exec(raw.trim());
    if (m) {
      if (m[1] === MUTATE_TOOL) return;
      block(`mutate tool must be called as: node ${MUTATE_TOOL} '<json>'`);
    }
  }
  let cmds;
  try { cmds = tokenize(raw); } catch (e) { block(e.message); }
  for (const words of cmds) {
    const why = checkCommand(words);
    if (why) block(`"${words.join(' ').slice(0, 60)}": ${why}`);
  }
}

// Returns a list of commands, each a list of unquoted words. Separators: newline ; | || &&.
// Redirections allowed: [12]>/dev/null, [12]>&[12] (no other > or <).
function tokenize(s) {
  const cmds = [];
  let words = [];
  let cur = null; // current word, null = between words
  const endWord = () => { if (cur !== null) words.push(cur); cur = null; };
  const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
  const WORDCH = /[A-Za-z0-9_\-.,/:=@%+^~]/;
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) throw new Error('unclosed quote');
      cur = (cur ?? '') + s.slice(i + 1, j); i = j + 1; continue;
    }
    if (c === '"') {
      const j = s.indexOf('"', i + 1);
      if (j < 0) throw new Error('unclosed quote');
      const inner = s.slice(i + 1, j);
      if (/[$`\\!]/.test(inner)) throw new Error('$, `, \\ or ! inside double quotes');
      cur = (cur ?? '') + inner; i = j + 1; continue;
    }
    if (c === ' ' || c === '\t') { endWord(); i++; continue; }
    if (c === '\n' || c === ';') { endCmd(); i++; continue; }
    if (c === '|') { endCmd(); i += s[i + 1] === '|' ? 2 : 1; continue; }
    if (c === '&') {
      if (s[i + 1] === '&') { endCmd(); i += 2; continue; }
      throw new Error('& (background or &>) is not allowed');
    }
    if (c === '>') {
      if (cur !== null && !/^[12]$/.test(cur)) throw new Error('redirection must be separated by a space');
      cur = null;
      const m = /^>(\/dev\/null|&[12])(?=[\s;|&]|$)/.exec(s.slice(i));
      if (!m) throw new Error('redirection into a file');
      i += m[0].length; continue;
    }
    if (WORDCH.test(c)) {
      if (c === '~' && (cur === null || /[=:]$/.test(cur))) throw new Error('~ expansion');
      cur = (cur ?? '') + c; i++; continue;
    }
    throw new Error(`character ${JSON.stringify(c)} is not allowed outside quotes`);
  }
  endCmd();
  return cmds;
}

// `.env` only where it starts a path segment, so `git grep process.env` still works.
// Checked on every word, and on each piece after = or : and after a short option (`-O/x`), because option values
// are paths too (`--contents=/etc/shadow`, #301 2nd review).
const SECRET = /(^|\/)\.git\/(config|credentials)|\/credentials(\.json)?$|(^|\/)\.env(?!\.example$)|\.env\.(local|prod|production|dev|development)$|(^|\/)\.(aws|ssh|gnupg|npmrc|netrc|pgpass|git-credentials|docker|kube|claude\.json|bash_history|zsh_history|gitconfig)(\/|$)|\.config\/(gh|gcloud)|(^|\/)proc(\/|$)|\.claude\/remote|^\/run\/|id_rsa|id_ed25519|\.(pem|pfx|p12|key)$/i;
// Allowed absolute roots: the project and Claude's own scratch folders (not all of /tmp: other programs and the
// mutate tool's throwaway worktrees live there).
const TMP_OWN = `/tmp/claude-${typeof process.getuid === 'function' ? process.getuid() : 'x'}`;
const rootOk = (p) => [PROJECT, TMP_OWN].some((r) => p === r || p.startsWith(`${r}/`));
function pathProblem(w) {
  const pieces = [w, ...w.split(/[=:]/)];
  if (/^-[A-Za-z]+./.test(w)) pieces.push(w.replace(/^-[A-Za-z]+/, ''));
  // `.git//config`, `.git/./config` 도 같은 파일이다: 겹 슬래시·`./`를 접은 사본도 본다(#301 4차 권고).
  for (const x of [...pieces]) pieces.push(x.replace(/\/(\.?\/)+/g, '/').replace(/^(\.\/)+/, ''));
  for (const x of pieces) {
    if (SECRET.test(x)) return 'secret path';
    if (x.split('/').includes('..')) return '.. in a path';
    if (x.startsWith('/') && !rootOk(x)) return `absolute path outside ${PROJECT} and ${TMP_OWN}`;
  }
  return null;
}

// --name[=v] is refused when name is a prefix of a dangerous long option (git and GNU accept unique abbreviations).
const abbrevOf = (word, names) => {
  if (!word.startsWith('--') || word === '--') return false;
  const n = word.slice(2).split('=')[0];
  return names.some((d) => d.startsWith(n));
};

const GIT_READ = new Set(['log', 'show', 'diff', 'status', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file', 'merge-base', 'blame', 'shortlog', 'describe', 'grep']);
// Long options that write, run programs, or read files outside the repository's tracked content.
const GIT_DANGER = ['output', 'output-directory', 'upload-pack', 'receive-pack', 'exec', 'ext-diff', 'textconv', 'open-files-in-pager', 'paginate', 'filters', 'update-head-ok',
  'contents', 'ignore-revs-file', 'no-index', 'untracked', 'orderfile', 'exclude-from', 'file', 'no-exclude-standard'];
const BRANCH_FLAGS = new Set(['--list', '--show-current', '-a', '-r', '-v', '-vv', '--all', '--remotes']);
const FIND_OK = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-type', '-maxdepth', '-mindepth', '-newer', '-mtime', '-mmin', '-size', '-empty', '-print', '-print0', '-not', '-o', '-or', '-a', '-and', '-regex', '-iregex', '-prune', '!', '(', ')']);
const SORT_SHORT = /^-[bfhnrsuVMz]+$/;
const SORT_LONG = new Set(['--unique', '--reverse', '--numeric-sort', '--human-numeric-sort', '--version-sort', '--ignore-case', '--stable']);

function checkCommand(w) {
  for (const x of w) { const p = pathProblem(x); if (p) return `${p} (${x})`; }
  const [prog, ...args] = w;
  // Programs that open their arguments as files: refuse any word that looks like an env file (prod.env, .env.x).
  if (['cat', 'head', 'tail', 'wc', 'cut', 'grep', 'sort'].includes(prog) && args.some((a) => /\.env(?!\.example$)/i.test(a))) return 'env file';
  switch (prog) {
    case 'git': return checkGit(args);
    case 'cat': case 'head': case 'wc': case 'ls': case 'cut': case 'echo':
      return null;
    case 'tail':
      return args.some((a) => /^-[A-Za-z0-9]*[fF]/.test(a) || abbrevOf(a, ['follow', 'retry'])) ? 'tail -f' : null;
    case 'grep':
      // No recursion: a recursive grep reads untracked files such as .env without naming them. Use `git grep`.
      return args.some((a) => /^-[A-Za-z0-9]*[rRdDf]/.test(a) || abbrevOf(a, ['recursive', 'dereference-recursive', 'directories', 'devices', 'file', 'exclude-from']))
        ? 'grep -r/-d/-f (use git grep for searching the repository)' : null;
    case 'pwd': case 'true':
      return args.length ? 'takes no arguments' : null;
    case 'cd':
      return args.length === 1 && !args[0].startsWith('-') ? null : 'cd takes one path';
    case 'find': {
      for (const a of args) if ((a.startsWith('-') || ['!', '(', ')'].includes(a)) && !FIND_OK.has(a)) return `find ${a} is not allowed`;
      return null;
    }
    case 'sort': {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-k' || a === '-t') { i++; continue; }
        if (/^-[kt]./.test(a) || /^--(key|field-separator)=/.test(a) || SORT_SHORT.test(a) || SORT_LONG.has(a)) continue;
        if (a.startsWith('-') && a !== '-') return `sort ${a} is not allowed`;
      }
      return null;
    }
    default:
      return 'not on the list';
  }
}

function checkGit(args) {
  let i = 0;
  if (args[0] === '-C') { if (!args[1] || args[1].startsWith('-')) return 'git -C needs a path'; i = 2; }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (rest.some((a) => abbrevOf(a, GIT_DANGER))) return 'git option that writes, runs programs or reads outside the repository';
  if (rest.some((a) => /^-O/.test(a))) return 'git -O';
  if (sub === 'grep' && rest.some((a) => /^-[A-Za-z0-9]*f/.test(a))) return 'git grep -f';
  // Options that read a file named by the caller (revs file, exclude patterns file).
  if (sub === 'blame' && rest.some((a) => /^-[A-Za-z0-9]*S/.test(a))) return 'git blame -S';
  if (sub === 'ls-files' && rest.some((a) => /^-[A-Za-z0-9]*[Xx]/.test(a))) return 'git ls-files -X/-x';
  if (GIT_READ.has(sub)) return null;
  if (sub === 'branch') {
    for (let j = 0; j < rest.length; j++) {
      if (BRANCH_FLAGS.has(rest[j])) continue;
      if ((rest[j] === '--contains' || rest[j] === '--merged') && rest[j + 1]) { j++; continue; }
      return `git branch ${rest[j]} is not allowed`;
    }
    return null;
  }
  if (sub === 'fetch') {
    const r = rest[0] === '-q' ? rest.slice(1) : rest;
    if (r.length === 0 || (r[0] === 'origin' && r.length <= 2 && (r.length === 1 || /^\w[\w./-]*$/.test(r[1])))) return null;
    return 'only `git fetch [-q] origin [<branch or sha>]`';
  }
  return `git ${sub ?? ''} is not on the list`;
}

// ---------------------------------------------------------------- verify (unchanged rules + separators)
function verifyCheck(c) {
  const DENY = [
    /(^|[^<>&0-9])>{1,2}\s*[^&\s]/, /\$\(|`|<\(|>\(/,
    /\btee\b/, /\b(rm|mv|cp|chmod|chown|ln|truncate|dd)\b/, /\bsed\b[^|]*\s-i\b/, /\bperl\b[^|]*\s-i\b/,
    /\bgit\s+(push|commit|reset|rebase|merge|cherry-pick|revert|tag|branch\s+-[dDmM]|stash|clean|restore|am|apply|config)\b/,
    /\bgh\s+(pr|issue|release|repo|workflow|api)\b/, /\b(aws|sam|vercel|terraform|kubectl)\b/,
    /\bprisma\s+(db|migrate)\b/, /\bcurl\b[^|]*\s-(X|d|F|T)\b/, /\b(npm|pnpm|yarn)\s+(publish|version)\b/,
    /\.env\b/, /~\/\.aws|\$HOME\/\.aws/,
  ];
  for (const re of DENY) if (re.test(c)) block(`matches ${re}`);
  const AUDIT = /^(git\s+(fetch|log|show|diff|status|rev-parse|ls-files|ls-tree|cat-file|merge-base|branch(\s+--?(list|show-current|a|r|v))*)\b|cat|head|tail|wc|ls|grep|rg|find|sort|uniq|cut|awk|jq|echo|printf|pwd|test|\[)\b/;
  const VERIFY = /^(npm\s+(ci|test|run|exec)|npx|node|pnpm\s+(i|install|test|run)|python3?|pytest|pip\s+install|cfn-lint|sam\s+validate|curl|sleep|timeout|kill|docker\s+(compose\s+)?(up|run|ps|logs|exec)|psql)\b/;
  for (let seg of c.split(/&&|\|\||;|\||\r|\n|(?<![>&])&(?![>&])/)) {
    seg = seg.trim().replace(/^\(+|\)+$/g, '').replace(/^(\w+=\S*\s+)+/, '');
    if (!seg) continue;
    if (!AUDIT.test(seg) && !VERIFY.test(seg)) block(`"${seg.slice(0, 60)}" is not on the verify list`);
  }
}

// Run last so every constant above is initialised. Any exception blocks (exit 1 would be a non-blocking hook error).
try {
  if (profile === 'verify') verifyCheck(cmd); else strictCheck(cmd);
} catch (e) { block(`check failed: ${e?.message ?? e}`); }
process.exit(0);
