import { fromMarkdown } from 'mdast-util-from-markdown';
import { parse } from 'yaml';
import { NoteError } from './errors.mjs';

function metadata(body) {
  const header = body.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m);
  if (!header || header.index !== 0) return { start: 0, tags: [] };
  let tags = [];
  try {
    const value = parse(header[1], { maxAliasCount: 0, logLevel: 'silent' })?.tags;
    tags = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  } catch {
    // An invalid frontmatter block should not hide the note from text queries.
  }
  return { start: header[0].length, tags };
}

function unique(matches) {
  if (matches.length !== 1) {
    throw new NoteError(matches.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND',
      matches.length ? 'Multiple targets match. Specify the location.' : 'Target not found. Read the note again.');
  }
  return matches[0];
}

export function inspectMarkdown(body) {
  const { start, tags } = metadata(body);
  const nodes = fromMarkdown(body.slice(start)).children;
  const sections = [];
  const blocks = [];
  const ancestors = [];
  const whole = { start: 0, end: body.length };
  const offset = point => point.offset + start;
  const lineOffset = body.slice(0, start).split('\n').length - 1;
  for (const node of nodes) {
    const pos = node.position;
    const text = body.slice(offset(pos.start), offset(pos.end));
    if (node.type === 'heading') {
      const title = text.split(/\r?\n/)[0].replace(/^#{1,6}\s*/, '').replace(/\s+#+\s*$/, '').trim();
      while (ancestors.length && ancestors.at(-1).level >= node.depth) {
        ancestors.pop().end = offset(pos.start);
      }
      const section = {
        title, level: node.depth, line: lineOffset + pos.start.line,
        path: [...ancestors.map(s => s.title), title],
        start: offset(pos.start), end: body.length,
      };
      sections.push(section);
      ancestors.push(section);
    }
    if (node.type === 'code' || node.type === 'html') continue;
    for (const match of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) tags.push(match[1]);
    for (const match of text.matchAll(/^(.*?)(?:^|\s)\^([a-zA-Z0-9-]+)[ \t]*$/gm)) {
      const line = offset(pos.start) + match.index;
      blocks.push({ id: match[2], start: line, end: line + match[0].length });
    }
  }
  function target(heading, blockId) {
    if (blockId) return unique(blocks.filter(b => b.id === blockId.replace(/^\^/, '')));
    if (!heading) return whole;
    const path = Array.isArray(heading) ? heading : [heading];
    return unique(sections.filter(s => path.length === 1 ? s.title === path[0] :
      path.length === s.path.length && path.every((part, i) => part === s.path[i])));
  }
  return { whole, sections, target, tags: tags.filter(t => typeof t === 'string').map(t => t.replace(/^#/, '').toLowerCase()) };
}

export function editMarkdown(body, { operation, heading, block_id, anchor, text }) {
  const { start, end } = inspectMarkdown(body).target(heading, block_id);
  const area = body.slice(start, end);
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  const value = text.replace(/\r\n|\r|\n/g, newline);
  if (operation === 'append') {
    const content = area.replace(/(?:\r?\n)+$/, '');
    const index = start + content.length;
    const addition = value.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, '');
    if (!addition.trim()) throw new NoteError('INVALID_TEXT', 'The text to append cannot be empty.');
    if ((newline + content + newline).includes(newline + addition + newline)) {
      throw new NoteError('ALREADY_EXISTS', 'The target already contains this text.');
    }
    return body.slice(0, index) + (content ? newline : '') + addition + body.slice(index);
  }
  const match = anchor.replace(/\r\n|\r|\n/g, newline);
  const at = area.indexOf(match);
  if (at < 0) throw new NoteError('TARGET_NOT_FOUND', 'The matching text was not found. Read the note again.');
  if (area.indexOf(match, at + 1) >= 0) throw new NoteError('AMBIGUOUS_TARGET', 'The text appears more than once. Narrow the target.');
  const index = start + at;
  const replacement = operation === 'replace' ? value :
    operation === 'insert_before' ? value + match : match + value;
  return body.slice(0, index) + replacement + body.slice(index + match.length);
}
