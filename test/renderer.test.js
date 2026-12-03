// The page runs under a content policy with no inline scripts and no <style> blocks
// (src/main/main.js). These checks catch markup that would be silently blocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'src', 'renderer');
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const scripts = fs.readdirSync(DIR).filter(f => f.endsWith('.js')).map(f => [f, fs.readFileSync(path.join(DIR, f), 'utf8')]);

test('index.html has no inline scripts or style blocks', () => {
  for (const tag of html.match(/<script\b[^>]*>/g) || []) assert.match(tag, /\ssrc="/, tag);
  assert.doesNotMatch(html, /<style\b/);
});

test('every file index.html loads exists', () => {
  const refs = [...html.matchAll(/\s(?:src|href)="([^":#]+)"/g)].map(m => m[1]);
  assert.ok(refs.length >= 4);
  for (const ref of refs) assert.ok(fs.existsSync(path.join(DIR, ref)), ref);
});

test('no inline event handlers or javascript: links in markup', () => {
  for (const [name, text] of [['index.html', html], ...scripts]) {
    assert.doesNotMatch(text, /<[a-z][^>]*\son[a-z]+\s*=\s*["'`$]/i, name);
    assert.doesNotMatch(text, /javascript:/i, name);
    assert.doesNotMatch(text, /<style\b/i, name);
  }
});
