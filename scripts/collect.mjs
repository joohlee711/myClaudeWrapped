#!/usr/bin/env node
// Claude Code Wrapped — collector.
// Reads your local Claude Code transcripts (~/.claude/projects/**/*.jsonl),
// aggregates a year of stats, and writes a self-contained my-wrapped.html.
// Zero dependencies. Nothing leaves your machine.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    year: new Date().getFullYear(),
    all: false,
    dir: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'),
    out: 'my-wrapped.html',
    json: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--year') args.year = Number(next());
    else if (a === '--all') args.all = true;
    else if (a === '--dir') args.dir = path.resolve(next());
    else if (a === '--out') args.out = next();
    else if (a === '--json') args.json = next();
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/collect.mjs [options]

  --year <yyyy>   Year to wrap (default: current year)
  --all           Ignore the year filter and wrap everything
  --dir <path>    Transcript directory (default: ~/.claude/projects)
  --out <file>    Standalone HTML output (default: my-wrapped.html)
  --json <file>   Also write the raw stats as JSON`);
      process.exit(0);
    } else fail(`Unknown option: ${a}`);
  }
  if (!Number.isInteger(args.year)) fail('--year must be a number like 2026');
  return args;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
  }
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const top = (map, n) =>
  [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);

// Things Claude says a lot. Matched case-insensitively against assistant text.
const CATCHPHRASES = [
  ["You're absolutely right", /you(?:'|’)re absolutely right/gi],
  ["You're right", /you(?:'|’)re right/gi],
  ['Good catch', /good catch/gi],
  ['Great question', /great question/gi],
  ['I see the issue', /i see the (?:issue|problem)/gi],
  ['Let me fix that', /let me fix (?:that|this)/gi],
  ['Perfect!', /\bperfect!/gi],
  ['맞아요', /맞아요|맞습니다|맞아[,.! ]/g],
];

const PLEASE = /\b(?:please|pls|plz)\b|부탁|주세요|줄래/i;
const THANKS = /\b(?:thanks|thank you|thx|ty)\b|고마워|고맙|감사|땡큐/i;
// Korean-style venting: opening with "아니", stacked ??/!!, and ㅠㅠ/ㅋㅋ.
const ANI = /^아니(?![가-힣])/;
const PUNCT = /[?!？！]{2,}/;
const EMOTE = /[ㅠㅜ]{2,}|[ㅋㅎ]{2,}/;
const SWEARS = /\b(?:fuck\w*|shit\w*|wtf|damn\w*|crap|bullshit|ffs)\b|씨발|시발|ㅅㅂ|ㅆㅂ|젠장|미친|ㅁㅊ/i;

function promptText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  if (content.some((b) => b && b.type === 'tool_result')) return null;
  const text = content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
  return text || null;
}

// Collapse a prompt to a comparable form: no file mentions, case, or trailing punctuation.
function normalize(text) {
  return text
    .replace(/@"[^"]*"|@\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.!?~\s]+$/u, '');
}

async function collect(args) {
  const files = [...walk(args.dir)];
  if (!files.length) fail(`No transcripts found in ${args.dir}`);

  const sessions = new Map(); // id -> {first, last, prompts}
  const projects = new Map();
  const days = new Map();
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  const months = new Array(12).fill(0);
  const tools = new Map();
  const models = new Map();
  const promptCounts = new Map(); // normalized -> {count, display, hours[]}
  const openers = new Map();
  const slashCommands = new Map();
  const phrases = new Map();
  const seenMessages = new Set();
  const seenPrompts = new Set();
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const manners = { please: 0, thanks: 0, swears: 0, ani: 0, punct: 0, emote: 0 };
  let prompts = 0;
  let promptChars = 0;
  let interrupts = 0;
  let toolCalls = 0;
  let replies = 0;
  let longestPrompt = 0;

  for (const file of files) {
    const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line || line[0] !== '{') continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if ((o.type !== 'user' && o.type !== 'assistant') || !o.message || !o.timestamp) continue;
      const when = new Date(o.timestamp);
      if (Number.isNaN(when.getTime())) continue;
      if (!args.all && when.getFullYear() !== args.year) continue;

      if (o.type === 'assistant') {
        const m = o.message;
        const content = Array.isArray(m.content) ? m.content : [];
        for (const b of content) {
          if (b.type === 'tool_use' && b.name) {
            // Group MCP tools by server so one chatty connector reads as one entry.
            const name = b.name.startsWith('mcp__') ? b.name.split('__').slice(0, 2).join('__') : b.name;
            bump(tools, name);
            toolCalls++;
          } else if (b.type === 'text' && b.text && !o.isSidechain) {
            for (const [label, re] of CATCHPHRASES) {
              const hits = b.text.match(re);
              if (hits) bump(phrases, label, hits.length);
            }
          }
        }
        // One API response is split across several lines that repeat the same usage.
        if (m.id && !seenMessages.has(m.id)) {
          seenMessages.add(m.id);
          replies++;
          if (m.model && m.model !== '<synthetic>') bump(models, m.model);
          const u = m.usage || {};
          tokens.input += u.input_tokens || 0;
          tokens.output += u.output_tokens || 0;
          tokens.cacheRead += u.cache_read_input_tokens || 0;
          tokens.cacheWrite += u.cache_creation_input_tokens || 0;
        }
        continue;
      }

      if (o.isSidechain || o.isMeta) continue;
      const raw = promptText(o.message.content);
      if (!raw) continue;
      const text = raw.trim();
      if (text.startsWith('[Request interrupted by user')) {
        interrupts++;
        continue;
      }
      const slash = text.match(/<command-name>\s*(\/[^<\s]+)/);
      if (slash) {
        bump(slashCommands, slash[1]);
        continue;
      }
      if (!text || text.startsWith('<') || text.startsWith('Caveat:')) continue;
      // Resumed or forked sessions replay earlier lines under the same uuid.
      if (o.uuid) {
        if (seenPrompts.has(o.uuid)) continue;
        seenPrompts.add(o.uuid);
      }

      prompts++;
      promptChars += text.length;
      longestPrompt = Math.max(longestPrompt, text.length);
      hours[when.getHours()]++;
      weekdays[when.getDay()]++;
      months[when.getMonth()]++;
      bump(days, dayKey(when));
      if (o.cwd) bump(projects, o.cwd);
      if (o.sessionId) {
        const s = sessions.get(o.sessionId) || { first: when, last: when, prompts: 0 };
        if (when < s.first) s.first = when;
        if (when > s.last) s.last = when;
        s.prompts++;
        sessions.set(o.sessionId, s);
      }

      if (PLEASE.test(text)) manners.please++;
      if (THANKS.test(text)) manners.thanks++;
      if (SWEARS.test(text)) manners.swears++;
      if (ANI.test(text)) manners.ani++;
      if (PUNCT.test(text)) manners.punct++;
      if (EMOTE.test(text)) manners.emote++;

      const norm = normalize(text);
      if (norm && norm.length <= 48) {
        const entry = promptCounts.get(norm) || { count: 0, display: norm, hours: new Array(24).fill(0) };
        entry.count++;
        entry.hours[when.getHours()]++;
        promptCounts.set(norm, entry);
      }
      const first = norm.split(' ')[0];
      if (first && first.length <= 16 && /^[\p{L}\p{N}'’-]+$/u.test(first)) bump(openers, first);
    }
  }

  if (!prompts) {
    fail(
      args.all
        ? `Found ${files.length} transcript files but no prompts in them.`
        : `No prompts found for ${args.year}. Try --year <yyyy> or --all.`,
    );
  }

  // Longest run of consecutive active days.
  const sortedDays = [...days.keys()].sort();
  let longestStreak = 0;
  let run = 0;
  let prev = null;
  for (const key of sortedDays) {
    const [y, m, d] = key.split('-').map(Number);
    const cur = new Date(y, m - 1, d);
    run = prev && Math.round((cur - prev) / 86400000) === 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    prev = cur;
  }

  const repeated = [...promptCounts.values()]
    .filter((e) => e.count >= 2)
    .sort((a, b) => b.count - a.count);
  const mostSent = repeated[0] || null;
  const [busiestDay] = top(days, 1);
  const [topProject] = top(projects, 1);
  let longestSession = { minutes: 0, prompts: 0 };
  let marathon = { minutes: 0, prompts: 0 };
  for (const s of sessions.values()) {
    const minutes = Math.round((s.last - s.first) / 60000);
    if (s.prompts > longestSession.prompts) longestSession = { minutes, prompts: s.prompts };
    if (minutes > marathon.minutes) marathon = { minutes, prompts: s.prompts };
  }

  return {
    year: args.all ? null : args.year,
    generatedAt: new Date().toISOString(),
    totals: {
      sessions: sessions.size,
      prompts,
      replies,
      toolCalls,
      activeDays: days.size,
      projects: projects.size,
      interrupts,
      avgPromptChars: Math.round(promptChars / prompts),
      longestPrompt,
    },
    tokens,
    topPrompts: repeated.slice(0, 5).map((e) => ({ text: e.display, count: e.count })),
    topOpeners: top(openers, 5).map(([text, count]) => ({ text, count })),
    mostSent: mostSent && {
      text: mostSent.display,
      count: mostSent.count,
      peakHour: mostSent.hours.indexOf(Math.max(...mostSent.hours)),
    },
    catchphrases: top(phrases, 5).map(([text, count]) => ({ text, count })),
    tools: top(tools, 6).map(([name, count]) => ({ name, count })),
    slashCommands: top(slashCommands, 5).map(([name, count]) => ({ name, count })),
    models: top(models, 3).map(([name, count]) => ({ name, count })),
    hours,
    weekdays,
    months,
    streak: longestStreak,
    busiestDay: busiestDay && { date: busiestDay[0], prompts: busiestDay[1] },
    topProject: topProject && { name: path.basename(topProject[0]), prompts: topProject[1] },
    longestSession,
    marathon,
    manners,
  };
}

const args = parseArgs(process.argv.slice(2));
const data = await collect(args);

const MARKER = '/*__WRAPPED_DATA__*/null';
const template = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
if (!template.includes(MARKER)) fail('index.html is missing the data marker; cannot embed stats.');
// "<" is escaped so prompt text can never close the surrounding <script> tag.
const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
const inline = JSON.stringify(data).replace(/</g, '\\u003c').replace(LINE_SEPARATORS, ' ');
fs.writeFileSync(args.out, template.replace(MARKER, () => inline));
if (args.json) fs.writeFileSync(args.json, JSON.stringify(data, null, 2));

const t = data.totals;
console.log(
  `Wrapped ${data.year ?? 'all time'}: ${t.prompts.toLocaleString()} prompts, ` +
    `${t.sessions.toLocaleString()} sessions, ${t.activeDays} active days.`,
);
console.log(`Open ${path.resolve(args.out)} in a browser.`);
