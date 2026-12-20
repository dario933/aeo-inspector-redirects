'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { audit, coverage, MAX_BYTES } = require('../src/audit');
const example = file => readFileSync(join(__dirname, '..', 'examples', file), 'utf8');

test('sample produces actionable, ordered findings on original lines', () => {
  const result = audit(example('migration.csv'));
  assert.equal(result.records, 11);
  assert.equal(result.direct, 5);
  assert.deepEqual(result.counts, { blank: 1, conflict: 1, loop: 2, chain: 1, homepage: 3 });
  assert.deepEqual(result.findings.map(f => f.line), [3, 5, 6, 7, 8, 9, 10, 12]);
  assert.deepEqual(coverage(result, example('old-urls.txt')).findings.map(f => f.line), [3, 4, 5]);
});
test('quotes, BOM, spaces, CRLF and extra columns work', () => {
  const result = audit('\uFEFFOld URL,New URL,note\r\n"/eat,drink", /dining, "He said ""yes"""\r\n');
  assert.equal(result.direct, 1);
  assert.ok(result.covered.has('/eat,drink'));
  assert.equal(result.errors, 0);
});
test('invalid syntax and unsafe URLs give errors rather than false passes', () => {
  const r = audit('/a,"/b\n/www,//another\n/data,mailto:info@example.org\n/f#old,/z\n/q,https://a:b@example.org\n/p\n/b,/foo bar');
  assert.deepEqual(r.counts, { csv: 1, target: 4, source: 1, blank: 1 });
  assert.equal(r.direct, 0);
});
test('detect same-page anchors, indirect cycles and paths that feed them', () => {
  const result = audit('/a,/b\n/b,/a\n/c,/a\n/d,/d#anchor\n/e,/f\n/f,/g');
  assert.deepEqual(result.counts, { loop: 4, chain: 1 });
  assert.equal(result.direct, 1);
});
test('routing comparison preserves path case, slash, query and origin', () => {
  assert.equal(audit('/a,/A\n/a/,/a?q=2\n/a?q=3,/b').direct, 3);
  const r = audit('https://old.example/a,https://new.example/a\nhttps://new.example/a,https://new.example/b');
  assert.deepEqual(r.counts, { chain: 1 });
  assert.equal(coverage(r, '/a').errors, 1);
});
test('one origin resolves relative paths, ambiguous origins rejected', () => {
  assert.equal(audit('/a,https://EXAMPLE.org:443/b\n/b,/c').counts.chain, 1);
  assert.throws(() => audit('/a,https://old.example/b\n/b,https://new.example/c'), /Multiple origins/);
});
test('conflicting routes and upstream rules require review while duplicates are warned', () => {
  const r = audit('/a,/b\n/b,/c\n/b,/d\n/e,/f\n/e,/f');
  assert.deepEqual(r.counts, { conflict: 1, ambiguous: 1, duplicate: 1 });
  assert.deepEqual([...r.covered], ['/e']);
  assert.equal(r.direct, 1);
});
test('homepage threshold is by distinct source and destination origin', () => {
  assert.deepEqual(audit('/a,/\n/b,/\n/b,/').counts, { duplicate: 1 });
  assert.equal(audit('/a,/\n/b,/\n/c,/').counts.homepage, 3);
  assert.equal(audit('https://a.example/a,https://a.example/\nhttps://a.example/b,https://a.example/\nhttps://b.example/c,https://b.example/').warnings, 0);
});
test('broken links down a chain do not count as coverage', () => {
  const map = audit('/a,/b\n/b,\n/c,/d\n/d,/bad%input\n/d,/valid-alternative');
  assert.equal(map.counts.ambiguous, 2);
  assert.equal(map.direct, 0);
  assert.equal(coverage(map, '/a\n/b\n/c\n/d').counts.uncovered, 4);
});
test('invalid, empty and oversized input is rejected', () => {
  assert.throws(() => audit('from,to\n'), /at least one/);
  assert.throws(() => audit('/foo,\x00'), /UTF-8/);
  assert.throws(() => audit('x'.repeat(MAX_BYTES + 1)), /MiB/);
  assert.throws(() => audit('/a,/b\n'.repeat(20001)), /20,000/);
  assert.throws(() => coverage(audit('/a,/b'), ''), /at least one/);
});
test('long chains avoid recursion and cap displayed findings while counting all', () => {
  const input = Array.from({ length: 20000 }, (_, i) => '/' + i + ',/' + (i + 1)).join('\n');
  const out = audit(input);
  assert.equal(out.direct, 1);
  assert.equal(out.counts.chain, 19999);
  assert.equal(out.findings.length, 300);
  assert.equal(out.omitted, 19699);
});
