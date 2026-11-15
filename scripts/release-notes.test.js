const test = require('node:test');
const assert = require('node:assert/strict');
const {CURRENT_VERSION, RELEASE_NOTES, getReleaseNotes} = require('./release-notes-1.18.0.js');

test('la versión actual coincide con la nota más reciente', () => {
  assert.equal(getReleaseNotes()[0].version, CURRENT_VERSION);
});

test('las notas se ordenan de la versión más reciente a la más antigua', () => {
  const versions = getReleaseNotes().map(({version}) => version);

  const parsed = versions.map(version => version.split('.').map(Number));
  for (let i = 1; i < parsed.length; i++) {
    const left = parsed[i - 1];
    const right = parsed[i];
    assert.ok(left[0] > right[0] || (left[0] === right[0] && (left[1] > right[1] || (left[1] === right[1] && left[2] > right[2]))));
  }
});

test('cada versión tiene fecha ISO y al menos una mejora', () => {
  RELEASE_NOTES.forEach(({version, date, changes}) => {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(changes.length > 0);
  });
});
