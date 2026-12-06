// Run with: node --test
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const COLLECT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'collect.mjs');

let n = 0;
const user = (content, timestamp, extra = {}) =>
  JSON.stringify({ type: 'user', uuid: `u${++n}`, sessionId: 's1', cwd: '/w/projA', timestamp, message: { role: 'user', content }, ...extra });
const assistant = (id, content, timestamp, extra = {}) =>
  JSON.stringify({
    type: 'assistant', sessionId: 's1', timestamp, ...extra,
    message: { id, model: 'm1', role: 'assistant', content, usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 5 } },
  });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-'));
  fs.mkdirSync(path.join(dir, 'projA', 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projA', 's1.jsonl'), [
    user('Fix this!', '2026-03-01T02:10:00'),
    user('fix this', '2026-03-02T02:20:00', { uuid: 'dup' }),
    user('fix this.', '2026-03-03T14:00:00'),
    user('WHY', '2026-03-03T14:05:00'),
    user('why??', '2026-03-05T10:00:00'),
    user('아니 왜 안 돼ㅠㅠ', '2026-03-05T10:00:10'),
    user('아니면 말고', '2026-03-05T10:00:20'), // "아니면" is not an "아니" opener
    user('please </script><b>x</b> thanks', '2026-03-05T10:01:00'),
    user('please </script><b>x</b> thanks', '2026-03-05T10:01:30'),
    user('fix this', '2026-03-02T02:20:00', { uuid: 'dup' }), // replayed line from a resumed session
    user('fix this', '2025-03-02T02:20:00'), // other year
    user('[Request interrupted by user]', '2026-03-05T10:02:00'),
    user('<command-name>/clear</command-name>', '2026-03-05T10:03:00'),
    user([{ type: 'tool_result', tool_use_id: 't', content: 'fix this' }], '2026-03-05T10:04:00'),
    user('meta', '2026-03-05T10:04:00', { isMeta: true }),
    assistant('m1', [{ type: 'text', text: 'You’re absolutely right! Good catch.' }], '2026-03-05T10:05:00'),
    assistant('m1', [{ type: 'tool_use', name: 'Bash', input: {} }], '2026-03-05T10:05:01'), // same response, second line
    assistant('m2', [{ type: 'tool_use', name: 'mcp__notion__search', input: {} }], '2026-03-05T10:06:00'),
    'not json',
    '{broken',
  ].join('\n'));
  fs.writeFileSync(
    path.join(dir, 'projA', 's1', 'subagents', 'a.jsonl'),
    assistant('m3', [{ type: 'tool_use', name: 'Read', input: {} }, { type: 'text', text: "You're absolutely right" }], '2026-03-05T10:07:00', { isSidechain: true }),
  );
  return dir;
}

test('aggregates a year of transcripts', () => {
  const dir = fixture();
  const out = path.join(dir, 'out.html');
  const json = path.join(dir, 'out.json');
  execFileSync('node', [COLLECT, '--dir', dir, '--year', '2026', '--out', out, '--json', json]);
  const d = JSON.parse(fs.readFileSync(json, 'utf8'));

  assert.equal(d.totals.prompts, 9);
  assert.equal(d.totals.interrupts, 1);
  assert.equal(d.totals.replies, 3);
  assert.equal(d.totals.toolCalls, 3);
  assert.equal(d.totals.activeDays, 4);
  assert.equal(d.streak, 3);
  assert.deepEqual(d.topPrompts, [
    { text: 'fix this', count: 3 },
    { text: 'why', count: 2 },
    { text: 'please </script><b>x</b> thanks', count: 2 },
  ]);
  assert.deepEqual(d.mostSent, { text: 'fix this', count: 3, peakHour: 2 });
  // Subagent chatter doesn't count toward Claude's catchphrases.
  assert.deepEqual(d.catchphrases, [{ text: "You're absolutely right", count: 1 }, { text: 'Good catch', count: 1 }]);
  assert.deepEqual(d.tokens, { input: 30, output: 300, cacheRead: 3000, cacheWrite: 15 });
  assert.deepEqual(d.manners, { please: 2, thanks: 2, swears: 0, ani: 1, punct: 1, emote: 1 });
  assert.deepEqual(d.slashCommands, [{ name: '/clear', count: 1 }]);
  assert.ok(d.tools.some((t) => t.name === 'mcp__notion'));

  // Prompt text must not be able to break out of the inline <script>.
  const html = fs.readFileSync(out, 'utf8');
  assert.ok(!html.includes('</script><b>'));
  assert.ok(html.includes('\\u003c/script>\\u003cb>'));
});

test('exits non-zero when the year has no prompts', () => {
  const dir = fixture();
  const res = spawnSync('node', [COLLECT, '--dir', dir, '--year', '2024', '--out', path.join(dir, 'x.html')]);
  assert.equal(res.status, 1);
  assert.match(String(res.stderr), /No prompts found for 2024/);
  assert.ok(!fs.existsSync(path.join(dir, 'x.html')));
});
