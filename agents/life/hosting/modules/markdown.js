// ─── Markdown: what Rupert writes, as HTML (chat, the brief and insight cards) ───────────────────────────
//
// Out of chat.js (2026-12-14) so it can be tested. A block of code between ``` lines is taken out before anything else
// and put back whole, so nothing inside it is read as markdown: until then the page knew only `inline` code, and a
// block came out one grey box a line, with everything after it garbled.

/** A taken-out block's line: its number between two private-use characters, which no text of Rupert's holds. */
const CODE_MARK = /^\uE000(\d+)\uE001$/;

/** Moves each fenced block of `text` into `blocks`, leaving its mark on a line of its own. A block never closed runs to
 *  the end; one indented under a list item loses the indent its opening line had. */
function _takeCode(text, blocks) {
  const out = [];
  let open = null;
  for (const line of text.split('\n')) {
    if (open) {
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === open.fence[0] && close[1].length >= open.fence.length) { blocks.push(open.lines.join('\n')); out.push(`\uE000${blocks.length - 1}\uE001`); open = null; }
      else open.lines.push(line.startsWith(open.indent) ? line.slice(open.indent.length) : line);
      continue;
    }
    const start = line.match(/^(\s*)(`{3,}|~{3,})[^`]*$/);
    if (start) open = { indent: start[1], fence: start[2], lines: [] };
    else out.push(line);
  }
  if (open) { blocks.push(open.lines.join('\n')); out.push(`\uE000${blocks.length - 1}\uE001`); }
  return out.join('\n');
}

/** A table's row as its cells: split at each |, not at an escaped one. */
const _cells = (row) => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** The table whose heading row is lines[at], as HTML, and the line after it; null when no table starts there. A table is
 *  a row of headings over a row of dashes with as many cells. A row short of cells gets empty ones. */
function _table(lines, at) {
  const rule = lines[at + 1] ?? '';
  if (!lines[at].includes('|') || !/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(rule)) return null;
  const heads = _cells(lines[at]), rules = _cells(rule);
  if (heads.length !== rules.length) return null;
  const side = rules.map((r) => /^:?-+:$/.test(r) ? (r[0] === ':' ? ' class="mid"' : ' class="end"') : '');
  const row = (cells, tag) => `<tr>${heads.map((_, i) => `<${tag}${side[i]}>${cells[i] ?? ''}</${tag}>`).join('')}</tr>`;
  let next = at + 2, body = '';
  for (; next < lines.length && lines[next].includes('|'); next++) body += row(_cells(lines[next]), 'td');
  return { html: `<div class="md-table"><table><thead>${row(heads, 'th')}</thead><tbody>${body}</tbody></table></div>`, next };
}

export function renderMarkdown(source) {
  const blocks = [];
  const text = _takeCode(String(source ?? ''), blocks);
  const URL_RE = /https?:\/\/[^\s<>"'\])`*\\]+/g;
  let html = '';
  let last = 0;
  let m;

  function _esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function _urlLabel(url) {
    if (/zoom\.us\//i.test(url))               return '🔗 Join Zoom';
    if (/google\.com\/calendar/i.test(url))    return '📅 View Event';
    if (/app\.clickup\.com/i.test(url))        return '📋 ClickUp Task';
    return url.length > 55 ? url.slice(0, 52) + '…' : url;
  }

  while ((m = URL_RE.exec(text)) !== null) {
    html += _esc(text.slice(last, m.index));
    const url     = m[0];
    const hrefUrl = url.replace(/&/g, '&amp;');
    html += `<a href="${hrefUrl}" target="_blank" rel="noopener" class="chat-link">${_esc(_urlLabel(url))}</a>`;
    last = m.index + url.length;
  }
  html += _esc(text.slice(last));

  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`\n]+)`/g, '<code style="background:var(--border);padding:1px 5px;border-radius:3px;font-family:monospace;font-size:0.85em">$1</code>');

  const lines  = html.split('\n');
  const result = [];
  let inList = false;
  let listType = '';

  for (let i = 0; i < lines.length; i++) {
    const line          = lines[i];
    const headMatch     = line.match(/^#{1,4}\s+(.+)/);
    const bulletMatch   = line.match(/^[\-\*•]\s+(.+)/);
    const numberedMatch = line.match(/^\d+\.\s+(.+)/);
    const codeMatch     = line.match(CODE_MARK);
    const table         = _table(lines, i);

    if (table) {
      if (inList) { result.push(`</${listType}>`); inList = false; listType = ''; }
      result.push(table.html);
      i = table.next - 1;
    } else if (codeMatch) {
      if (inList) { result.push(`</${listType}>`); inList = false; listType = ''; }
      result.push(`<pre class="md-code"><code>${_esc(blocks[Number(codeMatch[1])] ?? '')}</code></pre>`);
    } else if (headMatch) {
      if (inList) { result.push(`</${listType}>`); inList = false; listType = ''; }
      result.push(`<h4 class="md-h">${headMatch[1]}</h4>`);
    } else if (bulletMatch) {
      if (!inList || listType !== 'ul') { if (inList) result.push(`</${listType}>`); result.push('<ul>'); inList = true; listType = 'ul'; }
      result.push(`<li>${bulletMatch[1]}</li>`);
    } else if (numberedMatch) {
      if (!inList || listType !== 'ol') { if (inList) result.push(`</${listType}>`); result.push('<ol>'); inList = true; listType = 'ol'; }
      result.push(`<li>${numberedMatch[1]}</li>`);
    } else {
      if (inList) { result.push(`</${listType}>`); inList = false; listType = ''; }
      result.push(line.trim() === '' ? '<br>' : `<p>${line}</p>`);
    }
  }

  if (inList) result.push(`</${listType}>`);
  // A blank line before a heading, or on either side of a block of code or a table, would add a gap on top of its own margin.
  const gapAround = (i) => /^<(h4|pre|div)/.test(result[i + 1] || '') || /^<(pre|div)/.test(result[i - 1] || '');
  return result.filter((r, i) => !(r === '<br>' && gapAround(i))).join('');
}
