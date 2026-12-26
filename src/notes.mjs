import { lstat, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inspectMarkdown, editMarkdown } from './markdown.mjs';
import { NoteError } from './errors.mjs';

const root = process.env.NOTES_DIR;
const rules = process.env.RULES_FILE;
const singleNote = process.env.OB_MCP_SINGLE_NOTE;
const fullVault = process.env.OB_MCP_FULL_VAULT === '1';
const excludedRoot = process.env.OB_MCP_EXCLUDED_ROOT?.toLowerCase();
if (!root || !rules) throw new Error('NOTES_DIR and RULES_FILE are required');

const maxBytes = 2 * 1024 * 1024;
const queues = new Map();

function invalidPath() {
  return new NoteError('INVALID_PATH', 'Use a relative path within an accessible directory.');
}

// A full-vault mount must also protect the rule file and the excluded root.
function protectedRoot(name) {
  const key = name.toLowerCase();
  return key === 'agents.md' || key === excludedRoot;
}

async function locate(path, { directory = false, create = false } = {}) {
  if (directory && path === '') return root;
  if (singleNote && !directory && (create || path !== singleNote)) throw invalidPath();
  const segments = path.split('/');
  if (segments.some(part => !part || part.startsWith('.') || /[\\\x00-\x1f]/u.test(part))) {
    throw invalidPath();
  }
  if (protectedRoot(segments[0])) throw invalidPath();
  if (!directory && ((!fullVault && segments.length < 2) || !/\.md$/iu.test(path))) throw invalidPath();

  let target = root;
  for (const [i, part] of segments.entries()) {
    target = join(target, part);
    const last = i === segments.length - 1;
    if (last && create) break;
    const stat = await lstat(target);
    if (directory || !last) {
      if (!stat.isDirectory()) throw invalidPath();
    } else if (!stat.isFile() || stat.nlink !== 1) {
      throw invalidPath();
    }
  }
  return target;
}

async function directoryEntries(path) {
  const dir = await locate(path, { directory: true });
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter(entry => !entry.name.startsWith('.') && !entry.name.includes('\\') &&
    (path || !protectedRoot(entry.name)) &&
    (entry.isDirectory() || (entry.isFile() && (fullVault || path) && /\.md$/iu.test(entry.name))))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .map(entry => ({
      path: path ? path + '/' + entry.name : entry.name,
      type: entry.isDirectory() ? 'directory' : 'note',
    }))
    .filter(entry => !singleNote || entry.path === singleNote || singleNote.startsWith(entry.path + '/'));
}

export async function listDirectory({ directory, offset, limit }) {
  const entries = await directoryEntries(directory);
  return page(entries, offset, limit);
}

function page(entries, offset, limit) {
  const results = entries.slice(offset, offset + limit);
  return { results, nextOffset: offset + results.length < entries.length ? offset + results.length : null };
}

async function* notesIn(directory) {
  for (const entry of await directoryEntries(directory)) {
    if (entry.type === 'directory') yield* notesIn(entry.path);
    else yield entry.path;
  }
}

async function snapshot(path) {
  const file = await locate(path);
  const info = await lstat(file);
  if (info.size > maxBytes) throw new NoteError('TOO_LARGE', 'The note exceeds 2 MiB.');
  const bytes = await readFile(file);
  const body = bytes.toString('utf8');
  if (!Buffer.from(body).equals(bytes)) throw new NoteError('INVALID_TEXT', 'Only UTF-8 Markdown is supported.');
  return { file, body, version: createHash('sha256').update(bytes).digest('hex') };
}

export async function searchNotes({ query, directory, tag, date, offset, limit }) {
  const matches = [];
  const needle = query.toLowerCase();
  for await (const path of notesIn(directory)) {
    let body;
    try {
      ({ body } = await snapshot(path));
    } catch (error) {
      if (error instanceof NoteError || error.code === 'ENOENT') continue;
      throw error;
    }
    const pathMatch = path.toLowerCase().includes(needle);
    if (!pathMatch && !body.toLowerCase().includes(needle)) continue;
    const doc = inspectMarkdown(body);
    if (tag && !doc.tags.includes(tag.replace(/^#/, '').toLowerCase())) continue;
    const sections = date ? doc.sections.filter(s => s.title === date) : [doc.whole];
    for (const section of sections) {
      const first = body.slice(section.start, section.end).toLowerCase().indexOf(needle);
      if (first < 0 && !pathMatch) continue;
      const at = section.start + Math.max(first, 0);
      const heading = doc.sections.findLast(s => s.start <= at && at < s.end);
      const line = body.slice(0, at).split(/\r\n|\n|\r/).length;
      const snippet = body.slice(Math.max(section.start, at - 45), Math.min(section.end, at + 110)).trim();
      matches.push({ path, heading: heading?.title ?? null, line, snippet });
    }
  }
  return page(matches, offset, limit);
}

export async function readNote({ path, mode, heading, block_id }) {
  const { body, version } = await snapshot(path);
  const doc = inspectMarkdown(body);
  if (mode === 'outline') {
    return { path, version, headings: doc.sections.map(({ title, level, line }) => ({ title, level, line })) };
  }
  const section = doc.target(heading, block_id);
  return { path, version, body: body.slice(section.start, section.end) };
}

export async function getInstructions() {
  const info = await lstat(rules);
  if (!info.isFile() || info.nlink !== 1) throw invalidPath();
  return { source: 'AGENTS.md', instructions: await readFile(rules, 'utf8') };
}

export async function createNote({ path, body }) {
  const target = await locate(path, { create: true });
  if (!body.trim()) throw new NoteError('INVALID_TEXT', 'The note body cannot be empty.');
  await writeFile(target, body, { flag: 'wx' });
  return { path, status: 'CREATED' };
}

export async function editNote(args) {
  const key = args.path.normalize('NFC').toLowerCase();
  const previous = queues.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    const { file, body, version } = await snapshot(args.path);
    if (version !== args.version) {
      throw new NoteError('VERSION_CONFLICT', 'The note has changed. Nothing was written. Read it again, check the target, and request confirmation.');
    }
    const updated = editMarkdown(body, args);
    if (updated === body) throw new NoteError('NO_CHANGE', 'The proposed edit makes no changes.');
    if (Buffer.byteLength(updated) > maxBytes) throw new NoteError('TOO_LARGE', 'The edited note would exceed 2 MiB.');
    const temp = join(dirname(file), '.' + randomUUID());
    await writeFile(temp, updated, { flag: 'wx' });
    try {
      await rename(temp, file);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    return { path: args.path, status: 'UPDATED', version: createHash('sha256').update(updated).digest('hex') };
  });
  queues.set(key, pending);
  try {
    return await pending;
  } finally {
    if (queues.get(key) === pending) queues.delete(key);
  }
}
