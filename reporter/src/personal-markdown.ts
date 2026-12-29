/**
 * A small Markdown reader for the personal history viewer (D-057). It returns a tree of plain values, never HTML: the
 * page builds elements from it with `textContent` only, so HTML or script in a message is shown as text. A link keeps
 * its target only when it is `http:` or `https:`; anything else (`javascript:`, `data:`, relative) stays text.
 *
 * `parseMarkdown` must stay self-contained (no imports, no outside names): the viewer page embeds its source text.
 */

export type Inline =
  | { readonly t: 'text'; readonly text: string }
  | { readonly t: 'code'; readonly text: string }
  | { readonly t: 'b'; readonly text: string }
  | { readonly t: 'i'; readonly text: string }
  | { readonly t: 'link'; readonly text: string; readonly href: string };

export type Block =
  | { readonly t: 'code'; readonly lang: string; readonly text: string }
  | { readonly t: 'h'; readonly level: number; readonly inl: Inline[] }
  | { readonly t: 'p'; readonly inl: Inline[] }
  | { readonly t: 'quote'; readonly inl: Inline[] }
  | { readonly t: 'ul' | 'ol'; readonly items: Inline[][] }
  | { readonly t: 'pre'; readonly text: string }
  | { readonly t: 'hr' };

export function parseMarkdown(source: string): Block[] {
  const inline = (text: string): Inline[] => {
    const out: Inline[] = [];
    // No part may reach past the character it starts with, or a long run of `[` takes minutes (FA-05).
    const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])|\[([^[\]\n]+)\]\(([^)\s[]+)\)/g;
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      const at = m.index ?? 0;
      if (at > last) out.push({ t: 'text', text: text.slice(last, at) });
      if (m[1] !== undefined) out.push({ t: 'code', text: m[1] });
      else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: 'b', text: (m[2] ?? m[3]) as string });
      else if (m[4] !== undefined || m[5] !== undefined) out.push({ t: 'i', text: (m[4] ?? m[5]) as string });
      else if (m[6] !== undefined && m[7] !== undefined) {
        out.push(/^https?:\/\/[^\s]+$/i.test(m[7]) ? { t: 'link', text: m[6], href: m[7] } : { t: 'text', text: m[0] });
      }
      last = at + m[0].length;
    }
    if (last < text.length) out.push({ t: 'text', text: text.slice(last) });
    return out;
  };
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+.#-]*)/.exec(line);
    if (fence !== null) {
      const marker = (fence[1] as string)[0] as string;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*\\${marker}{3,}\\s*$`).test(lines[i] as string)) body.push(lines[i++] as string);
      i += 1; // closing fence (or the end)
      blocks.push({ t: 'code', lang: (fence[2] as string).slice(0, 20), text: body.join('\n') });
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push({ t: 'h', level: (heading[1] as string).length, inl: inline((heading[2] as string).replace(/\s#+\s*$/, '')) });
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: 'hr' });
      i += 1;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i] as string)) rows.push(lines[i++] as string);
      blocks.push({ t: 'pre', text: rows.join('\n') });
      continue;
    }
    const bullet = /^\s*[-*+]\s+/;
    const numbered = /^\s*\d{1,9}[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const kind = bullet.test(line) ? bullet : numbered;
      const items: Inline[][] = [];
      while (i < lines.length && (kind.test(lines[i] as string) || (/^\s{2,}\S/.test(lines[i] as string) && items.length > 0))) {
        const current = lines[i] as string;
        if (kind.test(current)) items.push(inline(current.replace(kind, '')));
        else (items[items.length - 1] as Inline[]).push({ t: 'text', text: ` ${current.trim()}` });
        i += 1;
      }
      blocks.push({ t: kind === bullet ? 'ul' : 'ol', items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string)) quoted.push((lines[i++] as string).replace(/^\s*>\s?/, ''));
      blocks.push({ t: 'quote', inl: inline(quoted.join('\n')) });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && (lines[i] as string).trim() !== '' && !/^(#{1,6}\s|\s*(`{3,}|~{3,})|\s*[-*+]\s|\s*\d{1,9}[.)]\s|\s*>|\s*\|)/.test(lines[i] as string)) {
      paragraph.push(lines[i++] as string);
    }
    if (paragraph.length === 0) paragraph.push(lines[i++] as string); // never stall on a line no rule takes
    blocks.push({ t: 'p', inl: inline(paragraph.join('\n')) });
  }
  return blocks;
}
