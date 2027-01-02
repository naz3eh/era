// A small Markdown renderer for the subset the docs use: headings,
// paragraphs, lists (nested by two or more spaces), tables, fenced code,
// block quotes, links, bold, italics and inline code.
export interface Block { lang: string; info: string; title?: string; flags: string[]; code: string; line: number }
export interface Heading { level: number; text: string; id: string }

const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '');

// Same ids as GitHub, so anchors work in both the .md and the .html.
export const slug = (s: string) => plain(s).toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

function parseInfo(info: string): { lang: string; title?: string; flags: string[] } {
  const title = info.match(/title="([^"]+)"/)?.[1];
  const [lang = '', ...flags] = info.replace(/title="[^"]+"/, '').trim().split(/\s+/);
  return { lang, title, flags };
}

export function codeBlocks(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^```(.*)$/);
    if (!m) continue;
    const start = i;
    while (++i < lines.length && lines[i] !== '```');
    if (i >= lines.length) throw new Error(`unclosed code block at line ${start + 1}`);
    out.push({ info: m[1], ...parseInfo(m[1]), code: lines.slice(start + 1, i).join('\n'), line: start + 1 });
  }
  return out;
}

export function headings(md: string): Heading[] {
  const seen = new Map<string, number>();
  return md.replace(/^```[\s\S]*?^```$/gm, '').split('\n').flatMap(l => {
    const m = l.match(/^(#{1,4}) (.+)$/);
    if (!m) return [];
    const base = slug(m[2]), n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [{ level: m[1].length, text: plain(m[2]), id: n ? `${base}-${n}` : base }];
  });
}

export function inline(text: string, link: (href: string) => string): string {
  const codes: string[] = [];
  const held = text.replace(/`([^`]+)`/g, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  return esc(held)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t: string, h: string) => `<a href="${link(h)}">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\u0000(\d+)\u0000/g, (_, n: string) => `<code>${esc(codes[Number(n)])}</code>`);
}

const CAPTION: Record<string, string> = {
  output: 'Output', serve: 'Keep this running in its own terminal', 'exit=1': 'Exits with code 1', bad: 'Causes the error', network: 'Downloads npm packages',
};

export function render(md: string, link: (href: string) => string): string {
  const ids = headings(md).map(h => h.id);
  const lines = md.split('\n');
  const html: string[] = [];
  const il = (s: string) => inline(s, link);
  const row = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replaceAll('\\|', '|'));
  const isList = (l: string) => /^\s*(?:[-*]|\d+\.) /.test(l);
  let i = 0;

  function list(indent: number): string {
    const ordered = /^\s*\d+\. /.test(lines[i]);
    const items: string[] = [];
    while (i < lines.length && isList(lines[i])) {
      const at = lines[i].search(/\S/);
      if (at < indent) break;
      if (at > indent) { items[items.length - 1] += list(at); continue; }
      let text = lines[i++].replace(/^\s*(?:[-*]|\d+\.) /, '');
      while (i < lines.length && /^\s+\S/.test(lines[i]) && !isList(lines[i])) text += ` ${lines[i++].trim()}`;
      items.push(il(text));
    }
    const tag = ordered ? 'ol' : 'ul';
    return `<${tag}>\n${items.map(x => `<li>${x}</li>`).join('\n')}\n</${tag}>`;
  }

  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (l.startsWith('<!--')) { while (!lines[i].includes('-->')) i++; i++; continue; }
    if (l.startsWith('```')) {
      const { lang, title, flags } = parseInfo(l.slice(3));
      const code: string[] = [];
      while (lines[++i] !== '```') code.push(lines[i]);
      i++;
      const cap = title ?? flags.map(f => CAPTION[f]).filter(Boolean)[0];
      html.push(`<figure class="code">${cap ? `<figcaption>${esc(cap)}</figcaption>` : ''}<pre tabindex="0"><code class="language-${esc(lang || 'text')}">${esc(code.join('\n'))}\n</code></pre></figure>`);
      continue;
    }
    const h = l.match(/^(#{1,4}) (.+)$/);
    if (h) { html.push(`<h${h[1].length} id="${ids.shift()}">${il(h[2])}</h${h[1].length}>`); i++; continue; }
    if (l.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(row(lines[i++]));
      const [head, , ...body] = rows;
      html.push(`<div class="table-wrap"><table>\n<thead><tr>${head.map(c => `<th>${il(c)}</th>`).join('')}</tr></thead>\n<tbody>\n${body.map(r => `<tr>${r.map(c => `<td>${il(c)}</td>`).join('')}</tr>`).join('\n')}\n</tbody></table></div>`);
      continue;
    }
    if (l.startsWith('> ')) {
      const q: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) q.push(lines[i++].replace(/^> ?/, ''));
      html.push(`<blockquote><p>${il(q.join(' '))}</p></blockquote>`);
      continue;
    }
    if (isList(l)) { html.push(list(l.search(/\S/))); continue; }
    const p: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4} |```|\||> )/.test(lines[i]) && !(p.length && isList(lines[i]))) p.push(lines[i++].trim());
    html.push(`<p>${il(p.join(' '))}</p>`);
  }
  return html.join('\n');
}
