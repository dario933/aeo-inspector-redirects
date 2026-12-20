'use strict';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 20000;
const MAX_FINDINGS = 300;

function lines(text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('Choose a file of 2 MiB or less.');
  if (/[\x00\uFFFD]/u.test(text)) throw new Error('Save the file as plain UTF-8 text and try again.');
  const rows = text.replace(/^\uFEFF/u, '').split(/\r\n?|\n/);
  if (rows.length > MAX_ROWS + 2) throw new Error('Use at most 20,000 records per file.');
  return rows;
}

// A redirect is one physical line so each diagnostic lands on the original row.
function csv(line) {
  const values = [];
  let i = 0;
  while (true) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    let value = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i === line.length) return null;
        if (line[i] !== '"') value += line[i++];
        else if (line[++i] === '"') { value += '"'; i++; }
        else break;
      }
      while (line[i] === ' ' || line[i] === '\t') i++;
      if (i < line.length && line[i] !== ',') return null;
    } else {
      const next = line.indexOf(',', i);
      const end = next === -1 ? line.length : next;
      value = line.slice(i, end);
      if (value.includes('"')) return null;
      i = end;
    }
    values.push(value.trim());
    if (i === line.length) return values;
    if (values.length === 64) return null;
    i++;
  }
}

function urlParts(value, source) {
  if (!value || /[\s\\\x00-\x1f\x7f]|%(?![a-f0-9]{2})/iu.test(value) || (source && value.includes('#'))) return null;
  const relative = /^\/(?!\/)/.test(value);
  if (!relative && !/^https?:\/\/[^/?#]/i.test(value)) return null;
  try {
    const url = new URL(value, 'https://relative.invalid');
    if (url.username || url.password) return null;
    return { origin: relative ? '' : url.origin, path: url.pathname + url.search };
  } catch { return null; }
}

function collector() {
  const findings = [];
  const counts = {};
  let errors = 0, warnings = 0;
  function report(line, kind, message, severity = 'error') {
    counts[kind] = (counts[kind] || 0) + 1;
    if (severity === 'error') errors++;
    else warnings++;
    if (findings.length < MAX_FINDINGS) findings.push({ line, kind, message, severity });
  }
  function result() {
    findings.sort((a, b) => a.line - b.line);
    return { errors, warnings, counts, findings, omitted: errors + warnings - findings.length };
  }
  return { report, result };
}

function audit(text) {
  const { report, result } = collector();
  const entries = [];
  const origins = new Set();
  let records = 0, hasPaths = false, firstRow = true;
  for (const [index, line] of lines(text).entries()) {
    if (!line.trim()) continue;
    const n = index + 1;
    const cols = csv(line);
    const header = firstRow && cols && /^(source|from|old)([ _-]?url)?$/i.test(cols[0]) &&
      /^(destination|target|to|new)([ _-]?url)?$/i.test(cols[1] || '');
    firstRow = false;
    if (header) continue;
    if (++records > MAX_ROWS) throw new Error('Use at most 20,000 records per file.');
    if (!cols) {
      report(n, 'csv', 'Fix CSV quoting. Use one row per redirect and no more than 64 columns.');
      continue;
    }
    const from = urlParts(cols[0], true);
    const to = urlParts(cols[1], false);
    if (!from) report(n, 'source', 'Enter a root-relative path or HTTP(S) URL without a fragment in column 1.');
    if (!cols[1]) report(n, 'blank', 'Add the destination in column 2 or review removal of this source.');
    else if (!to) report(n, 'target', 'Use a root-relative path or an HTTP(S) destination without credentials.');
    if (!from) continue;
    for (const part of [from, to]) {
      if (!part) continue;
      if (part.origin) origins.add(part.origin);
      else hasPaths = true;
    }
    entries.push({ n, from, to });
  }
  if (!records) throw new Error('Enter at least one redirect row.');
  if (origins.size > 1 && hasPaths) {
    throw new Error('Multiple origins found. Use absolute URLs throughout to resolve ambiguous paths.');
  }
  const defaultOrigin = origins.size === 1 ? [...origins][0] : '';
  const key = part => (part.origin || defaultOrigin) + part.path;
  const sources = new Map();
  const conflicts = new Set();
  for (const { n, from, to } of entries) {
    const id = key(from);
    // Blank or malformed rules cannot be counted as a valid end of an upstream chain.
    if (!to) {
      conflicts.add(id);
      continue;
    }
    const dest = key(to);
    const first = sources.get(id);
    if (!first) sources.set(id, { n, dest, home: to.path === '/' && from.path !== '/' });
    else if (dest !== first.dest) {
      conflicts.add(id);
      report(n, 'conflict', 'Different target from line ' + first.n + '. Choose one destination.');
    } else report(n, 'duplicate', 'Same mapping as line ' + first.n + '. Keep one rule.', 'warning');
  }
  for (const id of conflicts) sources.delete(id);

  // Each resolved source has one outgoing edge. Memoize suffixes, including failures.
  const states = new Map();
  for (const start of sources.keys()) {
    if (states.has(start)) continue;
    let id = start;
    const path = [], seen = new Map();
    while (sources.has(id) && !states.has(id) && !seen.has(id)) {
      seen.set(id, path.length);
      path.push(id);
      id = sources.get(id).dest;
    }
    const cycle = seen.get(id);
    const end = states.get(id) || (cycle !== undefined ? 'loop' : conflicts.has(id) ? 'ambiguous' : 'ok');
    for (const item of path) states.set(item, end);
  }
  let direct = 0;
  const homes = new Map();
  const covered = new Set();
  for (const [id, { n, dest, home }] of sources) {
    const next = sources.get(dest);
    if (states.get(id) === 'loop') {
      report(n, 'loop', id === dest ? 'Remove this self-redirect.' :
        'This route reaches a loop. Follow line ' + next.n + ' and choose a final destination.');
    } else if (states.get(id) === 'ambiguous') {
      report(n, 'ambiguous', 'Resolve the invalid or conflicting destination further along this route.');
    } else {
      covered.add(id);
      if (next) report(n, 'chain', 'Destination redirects on line ' + next.n + '. Point directly to the final page.', 'warning');
      else direct++;
      if (home) {
        if (!homes.has(dest)) homes.set(dest, []);
        homes.get(dest).push(n);
      }
    }
  }
  for (const rows of homes.values()) {
    if (rows.length >= 3) {
      for (const n of rows) report(n, 'homepage', rows.length + ' pages point to one homepage. Check for a relevant replacement.', 'warning');
    }
  }
  return { records, direct, covered, defaultOrigin, originCount: origins.size, ...result() };
}

function coverage(map, oldText) {
  const { report, result } = collector();
  let records = 0;
  for (const [i, line] of lines(oldText).entries()) {
    if (!line.trim()) continue;
    if (++records > MAX_ROWS) throw new Error('Use at most 20,000 records per file.');
    const part = urlParts(line.trim(), true);
    if (!part || (!part.origin && map.originCount > 1) || (part.origin && map.originCount === 0)) {
      report(i + 1, 'source', 'Use one old URL per line. Use paths for a path-only map and absolute URLs for multiple origins.');
    } else if (!map.covered.has((part.origin || map.defaultOrigin) + part.path)) {
      report(i + 1, 'uncovered', 'No complete mapping found. Confirm this URL stays unchanged, add a redirect, or document retirement.', 'warning');
    }
  }
  if (!records) throw new Error('Enter at least one old URL.');
  return { records, ...result() };
}

module.exports = { audit, coverage, MAX_BYTES };
