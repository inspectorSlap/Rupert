// What Rupert writes, drawn as HTML in chat and on the brief (hosting/modules/markdown.js). operator's screenshot of
// 2026-12-14: a block of code came out one grey box a line, and the list after it was garbled.
import { describe, it, expect } from 'vitest';

// @ts-ignore a plain ES module from hosting/, no types
const { renderMarkdown } = await import('../hosting/modules/markdown.js');

const REPLY = [
  'Done. It returned correct results:', '',
  '```python', 'def average(numbers):', '    nums = list(numbers)', '    if not nums:', '        raise ValueError("needs * one * number")', '    return sum(nums) / len(nums)', '```', '',
  '- `average([1, 2, 3, 4])` → 2.5', '- `average([10])` → 10', '',
  'An empty list raises `ValueError`.',
].join('\n');

describe('a block of code', () => {
  const html: string = renderMarkdown(REPLY);
  it('is one box with its lines and indents kept, and nothing in it read as markdown', () => {
    expect(html.match(/<pre/g)).toHaveLength(1);
    expect(html).toContain('<pre class="md-code"><code>def average(numbers):\n    nums = list(numbers)\n    if not nums:\n        raise ValueError("needs * one * number")\n    return sum(nums) / len(nums)</code></pre>');
    expect(html).not.toContain('python');
  });
  it('leaves what follows it alone: the list, and inline code', () => {
    expect(html).toMatch(/<ul><li><code[^>]*>average\(\[1, 2, 3, 4\]\)<\/code> → 2\.5<\/li><li><code[^>]*>average\(\[10\]\)<\/code> → 10<\/li><\/ul>/);
    expect(html).toMatch(/<p>An empty list raises <code[^>]*>ValueError<\/code>\.<\/p>/);
    expect(html).not.toContain('```');
  });
  it('has no blank line of its own above or below: the box has its margin', () => {
    expect(renderMarkdown('a\n\n```\nx\n```\n\nb')).toBe('<p>a</p><pre class="md-code"><code>x</code></pre><p>b</p>');
  });
  it('is escaped, and a link in it stays text', () => {
    const h: string = renderMarkdown('```html\n<img src=x onerror=alert(1)> https://example.com/a\n```');
    expect(h).toBe('<pre class="md-code"><code>&lt;img src=x onerror=alert(1)&gt; https://example.com/a</code></pre>');
  });
  it('never closed runs to the end; indented under a list item it loses that indent; two stay two', () => {
    expect(renderMarkdown('Here:\n```\na\nb')).toBe('<p>Here:</p><pre class="md-code"><code>a\nb</code></pre>');
    expect(renderMarkdown('- one\n  ```js\n  if (x) {\n    y();\n  }\n  ```\n- two')).toBe('<ul><li>one</li></ul><pre class="md-code"><code>if (x) {\n  y();\n}</code></pre><ul><li>two</li></ul>');
    expect(renderMarkdown('```\na\n```\n~~~\n```\n~~~')).toBe('<pre class="md-code"><code>a</code></pre><pre class="md-code"><code>```</code></pre>');
  });
});

describe('a table', () => {
  const cells = (html: string) => [...html.matchAll(/<(t[hd])(?: [^>]*)?>(.*?)<\/\1>/g)].map(m => m[2]);
  it('is drawn as one, with its columns lined up as asked and the text around it left alone', () => {
    const html: string = renderMarkdown('Your usual ranges:\n\n| Metric | Median | Range |\n|---|---:|:-:|\n| **HRV** | 106 | 95–117 |\n| Steps | 4,210 | |\n\nAll steady.');
    expect(html).toBe('<p>Your usual ranges:</p><div class="md-table"><table><thead><tr><th>Metric</th><th class="end">Median</th><th class="mid">Range</th></tr></thead><tbody>'
      + '<tr><td><strong>HRV</strong></td><td class="end">106</td><td class="mid">95–117</td></tr><tr><td>Steps</td><td class="end">4,210</td><td class="mid"></td></tr></tbody></table></div><p>All steady.</p>');
  });
  it('needs no outer bars, keeps an escaped bar, and closes a list before it', () => {
    expect(cells(renderMarkdown('a | b\n--- | ---\nx \\| y | z'))).toEqual(['a', 'b', 'x | y', 'z']);
    expect(renderMarkdown('- one\n| a |\n|---|\n| b |')).toMatch(/^<ul><li>one<\/li><\/ul><div class="md-table">/);
  });
  it('is escaped, and links in it work', () => {
    const html: string = renderMarkdown('| a |\n|---|\n| <img src=x> https://example.com/x |');
    expect(html).toContain('&lt;img src=x&gt; <a href="https://example.com/x"');
  });
  it('is not a line with a bar in it, a rule, or a table inside a block of code', () => {
    for (const text of ['a | b\nc | d', 'text\n---\nmore', '| a | b |\n|---|\n| c | d |', '```\n| a |\n|---|\n```']) expect(renderMarkdown(text)).not.toContain('<table');
  });
});

describe('everything else is drawn as before', () => {
  it('headings, bold, lists, links and inline code', () => {
    expect(renderMarkdown('## Today\n**Sleep** was *fine*\n1. one\n2. two')).toBe('<h4 class="md-h">Today</h4><p><strong>Sleep</strong> was <em>fine</em></p><ol><li>one</li><li>two</li></ol>');
    expect(renderMarkdown('See https://example.com/x')).toBe('<p>See <a href="https://example.com/x" target="_blank" rel="noopener" class="chat-link">https://example.com/x</a></p>');
    expect(renderMarkdown('run ```x``` now <b>')).toContain('&lt;b&gt;');
  });
});
