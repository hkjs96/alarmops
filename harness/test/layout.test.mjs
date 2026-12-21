import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(root + path, 'utf8');
const settings = JSON.parse(read('.claude/settings.json'));

test('Claude definitions and harness executables have one owner each', () => {
  const agents = ['backend','console','docs-auditor','infra','pr-auditor','qa-ux','security','verifier'];
  for (const name of [...agents, 'persona-check', 'spec-check']) {
    const path = agents.includes(name) ? 'agents/' + name + '.md' : 'skills/' + name + '/SKILL.md';
    assert.equal(read('.claude/' + path).split(/\r?\n/)[1], 'name: ' + name);
    assert.equal(existsSync(root + 'harness/' + path), false);
  }
  assert.ok(read('.claude/workflows/dev-process.js').includes('dev-process'));
  assert.ok(!existsSync(root + 'harness/workflows/dev-process.js'));
  for (const file of ['hooks/guard.mjs','hooks/readonly-bash.mjs','tools/mutate.mjs']) {
    assert.ok(existsSync(root + 'harness/' + file));
    assert.ok(!existsSync(root + '.claude/' + file));
  }
});

test('configured project and agent hooks resolve without copying files', () => {
  const guard = 'harness/hooks/guard.mjs';
  assert.ok(settings.hooks.PreToolUse.some(r => r.hooks.some(h => h.command === 'node "$CLAUDE_PROJECT_DIR/' + guard + '"')));
  for (const area of ['.claude','harness/hooks','harness/tools'])
    for (const op of ['Edit','Write']) assert.ok(settings.permissions.deny.includes(op + '(./' + area + '/**)'));
  for (const [agent, profile] of [['pr-auditor','mutate'],['verifier','verify']])
    assert.ok(read('.claude/agents/' + agent + '.md').includes('node "$CLAUDE_PROJECT_DIR/harness/hooks/readonly-bash.mjs" ' + profile));
  assert.ok(read('.claude/agents/pr-auditor.md').includes('harness/tools/mutate.mjs'));
  for (const [tool_name, tool_input, status] of [
    ['Bash', { command: 'git status' }, 0],
    ['Bash', { command: 'git push origin main' }, 2],
    ['Edit', { file_path: guard }, 2],
  ]) {
    const result = spawnSync(process.execPath, [guard], {
      cwd: root, input: JSON.stringify({ tool_name, tool_input }), timeout: 15000
    });
    assert.equal(result.status, status);
  }
});
