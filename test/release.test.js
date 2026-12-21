'use strict';
// What the release workflow must keep: nothing is published after a test that failed. Nobody sees a mistake here until a
// release is made, because GitHub runs that workflow only then.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const flow = name => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

test('the release job stops at the first command that fails, and publishes last', () => {
  const s = flow('build-desktop.yml'), job = s.slice(s.indexOf('\n  windows:\n'));
  // PowerShell, what a step on Windows gets without this, goes on after a failed command and counts only the last one
  assert.match(job, /\n    defaults:\n      run:\n        shell: bash\n/);
  assert.ok(!/shell: (?!bash$)/m.test(job), 'no step has another shell');
  assert.ok(!/continue-on-error|\|\| true|if: (always|failure)/.test(job), 'no step goes on after a failure');
  const at = ['npm test', 'python -m unittest discover', 'electron-builder', 'tools/ui/packaged.js', 'gh release create'].map(x => job.indexOf(x));
  assert.ok(at.every(i => i > 0), 'the tests, the build, the check of the built app and the release are there');
  assert.deepEqual(at, at.slice().sort((a, b) => a - b), 'in that order');
});

test('the release waits for the whole Test workflow, pictures and walk included', () => {
  const s = flow('build-desktop.yml'), tests = flow('test.yml');
  assert.match(s, /\n  test:\n    uses: \.\/\.github\/workflows\/test\.yml\n/);
  assert.match(s, /\n  windows:\n    needs: test\n/);
  assert.match(tests, /\n  workflow_call:/);
  for (const x of ['npm test', 'python -m unittest discover', 'tools/ui/shots.js', 'tools/ui/walk.js']) assert.ok(tests.includes('run: ' + x) || tests.includes('node ' + x), x);
});

test('the app is pointed at the folder the daily parser update writes to', () => {
  const s = flow('build-desktop.yml');
  assert.match(s, /UPDATE_BASE: https:\/\/raw\.githubusercontent\.com\/\$\{\{ github\.repository \}\}\/\$\{\{ github\.event\.repository\.default_branch \}\}\/replay\n/);
  assert.match(s, /updateBase:process\.env\.UPDATE_BASE/);
  assert.match(flow('update-replay-parser.yml'), /build_bundle\.py \S+ replay\n/);
});
