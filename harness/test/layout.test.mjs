import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
test('Claude agent and skill identifiers still resolve from the checkout', () => {
  for (const dir of ['agents', 'skills']) {
    for (const item of readdirSync(root + '.claude/' + dir)) {
      const name = item.replace(/\.md$/, '');
      const path = dir === 'agents' ? item : item + '/SKILL.md';
      const text = readFileSync(root + '.claude/' + dir + '/' + path, 'utf8');
      assert.equal(text.split(/\r?\n/)[1], 'name: ' + name);
    }
  }
});

test('the configured Claude runtime guard allows status and blocks main pushes and hook edits', () => {
  const settings = JSON.parse(readFileSync(root + '.claude/settings.json', 'utf8'));
  const guard = '.claude/hooks/guard.mjs';
  assert.ok(settings.hooks.PreToolUse.some(rule => rule.hooks.some(h => h.command?.includes(guard))));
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
test('all managed Claude components are listed and match the runtime', () => {
  const files = readFileSync(root + 'harness/apply.sh', 'utf8').match(/^FILES="([^"]+)"$/m)[1].split(' ');
  const components = ['agents', 'hooks', 'tools', 'skills', 'workflows'];
  for (const dir of ['harness', '.claude']) {
    const actual = components.flatMap(part => readdirSync(root + dir + '/' + part, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => (entry.parentPath + '/' + entry.name)
        .replaceAll('\\', '/').split('/' + dir + '/').at(-1)));
    assert.deepEqual(actual.sort(), [...files].sort());
  }
  execFileSync(process.execPath, ['harness/setup/check.mjs'], { cwd: root });
});
