import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(root + path, 'utf8').replaceAll('\r\n', '\n');
const files = read('harness/apply.sh').match(/^FILES="([^"]+)"$/m)[1].split(' ');
const applying = process.argv[2] === '--before-apply';
if (applying && (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT))
  throw Error('Run the reviewed installer outside Claude Code.');
for (const file of files) {
  if (!/^(agents|skills|hooks|tools|workflows)\/[\w-]+(\/SKILL)?\.(md|mjs|js)$/.test(file))
    throw Error('Unexpected path: ' + file);
  for (const base of ['harness', '.claude']) {
    let path = root + base;
    for (const part of file.split('/')) {
      if (!lstatSync(path).isDirectory()) throw Error('Unsafe directory: ' + path);
      path += '/' + part;
    }
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe file: ' + file);
  }
  const target = '.claude/' + file;
  if (read('harness/' + file) !== read(target)) {
    console.error('Runtime differs: ' + file);
    if (!applying) process.exitCode = 1;
  }
}
if (applying) execFileSync('git', ['diff', '--quiet', 'HEAD', '--', ...files.map(f => '.claude/' + f)], { cwd: root });
if (!process.exitCode) console.log('Checked ' + files.length + ' managed paths');
