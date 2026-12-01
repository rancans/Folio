// Obsidian Markdown generation for the export test (R4).

/** Short deterministic block id like "f-3a9c" (FNV-1a over the text). */
export function blockId(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return 'f-' + (h >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

export function hms(sec) {
  sec = Math.floor(sec);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(n => String(n).padStart(2, '0')).join(':');
}

/** ISO 8601 with local offset, e.g. 2026-12-01T21:05:00+02:00 */
export function isoLocal(d = new Date()) {
  const p = n => String(Math.abs(n)).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${p(Math.trunc(off / 60))}:${p(off % 60)}`;
}

const yamlStr = s => JSON.stringify(String(s));

/**
 * Build an Obsidian note. book = {id, title, author, kind}, chapters = [{title, notes: [{at?, cfi?, quote?, text}]}]
 * appUrl = absolute URL of the page that handles #open=<id>&at=<pos>.
 */
export function buildNote({ book, chapters, appUrl, now = new Date() }) {
  const lines = [
    '---',
    'type: folio-notes',
    `kind: ${book.kind}`,
    `title: ${yamlStr(book.title)}`,
    `author: ${yamlStr(book.author)}`,
    `folio_id: ${yamlStr(book.id)}`,
    `exported: ${isoLocal(now)}`,
    'tags:',
    '  - folio',
    `  - folio/${book.kind}`,
    '---',
    '',
    `# ${book.title}`,
    '',
  ];
  for (const ch of chapters) {
    lines.push(`## ${ch.title}`, '');
    for (const n of ch.notes) {
      const pos = n.at != null ? String(Math.floor(n.at)) : n.cfi;
      const link = `${appUrl}#open=${encodeURIComponent(book.id)}&at=${encodeURIComponent(pos)}`;
      const label = n.at != null ? hms(n.at) : 'atvērt';
      const id = blockId(`${book.id}|${pos}|${n.text}`);
      if (n.quote) lines.push(...n.quote.split('\n').map(l => '> ' + l), '');
      lines.push(`[${label}](${link}) ${n.text} ^${id}`, '');
    }
  }
  return lines.join('\n');
}

export function sampleNote(appUrl, now = new Date()) {
  return buildNote({
    appUrl, now,
    book: { id: 'test-0001', title: 'Folio tests', author: 'Testa Autors', kind: 'audiobook' },
    chapters: [
      { title: '1. nodaļa — Sākums', notes: [
        { at: 754, text: 'Pirmā piezīme ar laika zīmi.' },
        { at: 1830, text: 'Otrā piezīme: garumzīmes āēīū, mīkstinājumi ģķļņ, šžč.' },
      ] },
      { title: '2. nodaļa — Turpinājums', notes: [
        { at: 4021, text: 'Piezīme otrajā nodaļā.' },
        { cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:24)', quote: 'Šis ir citāts no e-grāmatas.', text: 'Komentārs pie citāta.' },
      ] },
    ],
  });
}
