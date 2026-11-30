import JSZip from 'jszip';
import type { CodeSpan, Reidentifier } from './reidentify';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Re-identifies a Word document (.docx) in the browser: every code in the body, tables, text boxes, headers,
 * footers, footnotes, endnotes, comments and chart labels is swapped for the original value. Everything else
 * in the file (formatting, images, layout) is left exactly as it was.
 *
 * Word often splits a word into several runs of text (spell check, edits, formatting), so "STU-004" can be
 * stored as "STU-" + "004". Codes are therefore found in each paragraph's whole text, and the original value is
 * written into the run where the code starts (keeping that run's formatting); the rest of the code is removed
 * from the runs after it.
 */
export async function reidentifyDocx(buffer: ArrayBuffer, r: Reidentifier): Promise<{ data: ArrayBuffer; text: string }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('That Word file could not be opened. Save it as a .docx file (Word or Google Docs: File → Download → Microsoft Word) and try again.');
  }
  const main = zip.file('word/document.xml');
  if (!main) throw new Error('That file is not a Word document (.docx). Save it as a .docx file and try again.');

  let preview = '';
  for (const name of Object.keys(zip.files).sort(partOrder)) {
    const file = zip.files[name];
    if (file.dir) continue;
    if (WORD_PARTS.test(name)) {
      const out = reidentifyWordXml(await file.async('string'), r);
      if (out.changed) zip.file(name, out.xml);
      if (name === 'word/document.xml') preview = out.text;
    } else if (DRAWING_PARTS.test(name) || name === 'docProps/core.xml') {
      const xml = await file.async('string');
      const out = reidentifySimpleXml(xml, r, name === 'docProps/core.xml' ? CORE_TEXT : DRAWING_TEXT);
      if (out !== xml) zip.file(name, out);
    }
  }
  const data = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', mimeType: DOCX_MIME });
  return { data, text: preview };
}

/** Parts whose text is in Word's own runs (w:t). */
const WORD_PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments(Extended)?)\.xml$/;
/** Charts and diagrams (SmartArt) keep their labels in DrawingML text (a:t) and chart values (c:v). */
const DRAWING_PARTS = /^word\/(charts\/chart\d*|diagrams\/(data|drawing)\d*)\.xml$/;
const DRAWING_TEXT = /(<(a:t|c:v)(?:\s[^>]*)?>)([^<]*)(<\/\2>)/g;
/** The document's title, subject and keywords. */
const CORE_TEXT = /(<(dc:title|dc:subject|dc:description|cp:keywords)(?:\s[^>]*)?>)([^<]*)(<\/\2>)/g;

// The body first, so its text is the preview.
const partOrder = (a: string, b: string) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b));

interface TextNode {
  /** Where the text (between <w:t …> and </w:t>) sits in the XML. */
  from: number;
  to: number;
  open: string;
  text: string;
}

/**
 * Text nodes, and the places where a paragraph's text breaks (a new or ended paragraph – text boxes hold
 * paragraphs inside paragraphs – a tab, a line break; not the tab stops a paragraph defines, which have a w:pos). A code never runs across one of those.
 */
const TOKEN = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:p(?=[\s>/])[^>]*>|<\/w:p>|<w:(?:tab|br|cr)\b(?![^>]*w:pos=)[^>]*>/g;

export function reidentifyWordXml(xml: string, r: Reidentifier): { xml: string; changed: boolean; text: string } {
  const { groups, text } = scanWordXml(xml);
  const edits: { node: TextNode; text: string }[] = [];
  for (const nodes of groups) {
    const spans = r.spans(nodes.map((n) => n.text).join(''));
    if (spans.length) edits.push(...applySpans(nodes, spans));
  }
  if (!edits.length) return { xml, changed: false, text };

  let out = '';
  let at = 0;
  for (const edit of edits.sort((a, b) => a.node.from - b.node.from)) {
    // The open tag sits just before the text: rewritten so leading and trailing spaces are kept.
    out += xml.slice(at, edit.node.from - edit.node.open.length) + preserveSpace(edit.node.open) + encodeXml(edit.text);
    at = edit.node.to;
  }
  out += xml.slice(at);
  return { xml: out, changed: true, text: scanWordXml(out).text };
}

/** The text nodes grouped by unbroken stretch of text, and the part's plain text (for the preview). */
function scanWordXml(xml: string): { groups: TextNode[][]; text: string } {
  const groups: TextNode[][] = [[]];
  const lines: string[] = [''];
  for (const m of xml.matchAll(TOKEN)) {
    const tag = m[0];
    if (m[1] !== undefined) {
      const open = tag.slice(0, tag.indexOf('>') + 1);
      const from = m.index + open.length;
      const text = decodeXml(m[1]);
      groups[groups.length - 1].push({ from, to: from + m[1].length, open, text });
      lines[lines.length - 1] += text;
    } else {
      if (groups[groups.length - 1].length) groups.push([]);
      if (tag.startsWith('<w:tab')) lines[lines.length - 1] += '\t';
      else if (lines[lines.length - 1] !== '') lines.push('');
    }
  }
  return { groups, text: lines.join('\n').trim() };
}

/** Writes each span's value into the node where the span starts, and removes the rest of the span. */
function applySpans(nodes: TextNode[], spans: CodeSpan[]): { node: TextNode; text: string }[] {
  const edits: { node: TextNode; text: string }[] = [];
  let offset = 0;
  let s = 0;
  for (const node of nodes) {
    const start = offset;
    const end = offset + node.text.length;
    offset = end;
    while (s < spans.length && spans[s].end <= start) s++;
    if (s >= spans.length || spans[s].start >= end) continue;
    let text = '';
    let i = s;
    for (let pos = start; pos < end; pos++) {
      while (i < spans.length && spans[i].end <= pos) i++;
      const span = spans[i];
      if (span && pos >= span.start && pos < span.end) {
        if (pos === span.start) text += span.value;
      } else {
        text += node.text[pos - start];
      }
    }
    edits.push({ node, text });
  }
  return edits;
}

function reidentifySimpleXml(xml: string, r: Reidentifier, pattern: RegExp): string {
  return xml.replace(pattern, (_, open: string, _tag: string, text: string, close: string) => {
    const decoded = decodeXml(text);
    const out = r.replace(decoded);
    return out === decoded ? _ : open + encodeXml(out) + close;
  });
}

function preserveSpace(open: string): string {
  return /\sxml:space=/.test(open) ? open : open.replace(/^<w:t/, '<w:t xml:space="preserve"');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  });
}

function encodeXml(s: string): string {
  // Characters XML 1.0 does not allow are dropped, so a value can never break the file.
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
