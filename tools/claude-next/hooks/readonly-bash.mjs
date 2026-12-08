// PreToolUse check for read-only reviewer subagents. D-60, #294.
// Called by guard.mjs with the subagent's profile (agent_type → profile), or from agent frontmatter where that runs:
//   node "$CLAUDE_PROJECT_DIR/.claude/hooks/readonly-bash.mjs" <profile>
//   audit   git read commands and plain inspection only (security, docs-auditor)
//   mutate  audit + exactly `node <project>/.claude/tools/mutate.mjs '<json>'` (pr-auditor: red check and mutation test
//           in a throwaway worktree; the tool runs the PR's tests, which are arbitrary code, like CI does)
//   verify  audit + install, build, test and local run commands (verifier). node/npm run arbitrary code, so this
//           profile does not guarantee "no writes"; it only refuses the obvious write commands.
// Exit 2 blocks the call; stderr is shown to the agent. Anything not recognised is blocked (fail-closed).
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

// mutate: the one extra command. Everything after the path is a single single-quoted argument with no quote or
// line break inside, so the shell expands nothing in it. The path must be this checkout's .claude/tools/mutate.mjs.
const MUTATE_TOOL = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'mutate.mjs');
if (profile === 'mutate') {
  const m = /^node ([^\s'"]+) '([^'\r\n]*)'$/.exec(cmd.trim());
  if (m) {
    if (m[1] === MUTATE_TOOL) process.exit(0);
    block(`mutate tool must be called as: node ${MUTATE_TOOL} '<json>'`);
  }
}

// Refused in every profile.
const DENY = [
  [/\$\(|`|<\(|>\(/, 'command or process substitution'],
  [/\btee\b/, 'tee'], [/\b(rm|mv|cp|chmod|chown|ln|truncate|dd|touch|mkdir|install|rsync)\b/, 'file write command'],
  [/\bsed\b[^|]*\s-i/, 'sed -i'], [/\bperl\b[^|]*\s-\w*i/, 'perl -i'],
  [/\bgit\s+(push|commit|reset|rebase|merge|cherry-pick|revert|tag|stash|clean|restore|am|apply|config|checkout|switch|worktree|update-ref|notes|gc|prune)\b/, 'git write'],
  [/\bgit\s+-c\b/, 'git -c'], [/--output\b/, '--output'], [/--(upload|receive)-pack\b|--exec\b/, 'git program option'],
  [/\bgh\s+(pr|issue|release|repo|workflow|api)\b/, 'gh'], [/\b(aws|sam|vercel|terraform|kubectl)\b/, 'cloud CLI'],
  [/\bprisma\s+(db|migrate)\b/, 'prisma db/migrate'], [/\bcurl\b[^|]*\s-(X|d|F|T|o|O)\b/, 'curl write'],
  [/\b(npm|pnpm|yarn)\s+(publish|version)\b/, 'publish'],
  [/\.env\b/, '.env'], [/~\/\.aws|\$HOME\/\.aws/, '~/.aws'],
];
for (const [re, why] of DENY) if (re.test(cmd)) block(why);

// Redirection: only N>&M, >&-, and >/dev/null. `<` (reading) is fine.
for (const m of cmd.matchAll(/>{1,2}\|?\s*(\S*)/g)) {
  const t = m[1];
  const ok = t.startsWith('&') ? /^&(\d+|-)(?![^;|&)])/.test(t) : t.split(/[;|&)]/)[0] === '/dev/null';
  if (!ok) block(`redirection into a file (${m[0].trim().slice(0, 30)})`);
}

const GIT_READ = /^git(\s+-C\s+[^\s-]\S*)?\s+(fetch|log|show|diff|status|rev-parse|rev-list|ls-files|ls-tree|cat-file|merge-base|blame|shortlog|describe)\b/;
const GIT_BRANCH = /^git(\s+-C\s+[^\s-]\S*)?\s+branch(\s+(--list|--show-current|-a|-r|-v|-vv|--all|--remotes|--contains\s+\S+|--merged\s+\S+))*$/;
const PLAIN = /^(cat|head|tail|wc|ls|grep|rg|find|sort|cut|jq|echo|printf|pwd|test|true|\[)\b|^cd(\s+\S+)?$/;
const VERIFY = /^(npm\s+(ci|test|run|exec)|npx|node|pnpm\s+(i|install|test|run)|python3?|pytest|pip\s+install|cfn-lint|sam\s+validate|curl|sleep|timeout|kill|docker\s+(compose\s+)?(up|run|ps|logs|exec)|psql)\b/;

function segmentAllowed(seg) {
  if (/^find\b/.test(seg) && /\s-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)\b/.test(seg)) return 'find action that writes or runs';
  if (/^sort\b/.test(seg) && /\s(-[a-zA-Z]*o|--compress-program)/.test(seg)) return 'sort -o / --compress-program';
  if (/^rg\b/.test(seg) && /\s--pre\b/.test(seg)) return 'rg --pre';
  if (GIT_READ.test(seg) || GIT_BRANCH.test(seg) || PLAIN.test(seg)) return null;
  if (profile === 'verify' && VERIFY.test(seg)) return null;
  return 'not on the list';
}

// Split on every shell separator, including a lone `&` (not `&&`, `>&`, `&>`) and CR.
for (let seg of cmd.split(/&&|\|\||;|\||\r|\n|(?<![>&])&(?![>&])/)) {
  seg = seg.trim().replace(/^\(+|\)+$/g, '').trim();
  if (!seg) continue;
  if (/^\w+=/.test(seg)) {
    if (profile !== 'verify') block(`environment assignment "${seg.slice(0, 40)}"`);
    seg = seg.replace(/^(\w+=\S*\s+)+/, '');
  }
  const why = segmentAllowed(seg);
  if (why) block(`"${seg.slice(0, 60)}": ${why} (${profile})`);
}
process.exit(0);
