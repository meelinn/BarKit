// SVG / PNG / ZIP export and the download buttons
function svgString(sized = false, src = out) {
  const clone = src.cloneNode(true);
  clone.setAttribute('xmlns', SVG_NS);
  // Exported files can't see the page's fonts, so embed the shipped face when it's used
  const face = clone.querySelector('text') && embeddedFace();
  if (face) {
    const style = document.createElementNS(SVG_NS, 'style');
    style.textContent = face;
    clone.prepend(style);
  }
  // Downloaded files state their size in mm, so they print at the real size (without the preview's
  // zoom style, id and classes)
  if (sized) {
    ['style', 'id', 'class'].forEach(a => clone.removeAttribute(a));
    ['width', 'height'].forEach(a => clone.setAttribute(a, parseFloat(clone.getAttribute(a)) * MM_PER_PX + 'mm'));
  }
  return new XMLSerializer().serializeToString(clone);
}

// Size units: mm, or px = CSS px (1/96 inch)
const MM_PER_PX = 25.4 / 96;
const isPx = () => $('sizeUnit').value === 'px';
// PNG: sizes set in mm come out at that size at the chosen DPI; sizes set in px come out as exactly
// that many pixels (drawn at 96 DPI), the file still tagged with the chosen DPI
const chosenDpi = () => +$('dpi').value || 300;
const pngDpi = (dpi = chosenDpi()) => isPx() ? 96 : dpi;   // resolution the PNG is drawn at
const pxToUnit = px => isPx() ? px : px * MM_PER_PX;
const fmtSize = v => isPx() ? String(Math.round(v)) : v.toFixed(1);

// PNG at the chosen DPI. One CSS px = 1/96 inch; the narrowest bar (or QR cell)
// is rounded to whole printer dots so every bar prints at the same width.
function moduleSize() {
  return opts().format === 'QR' ? mmPx('cellSize', 1) : mmPx('barWidth', 0.33);
}
const printDots = dpi => Math.max(1, Math.round(moduleSize() * dpi / 96)); // printer dots per bar/cell

// Blank margin (printer dots) on each side of the drawing: [left/right, top/bottom]
function spareDots(o, dpi) {
  if (o.format === 'QR') return Array(2).fill((+$('qrMargin').value || 0) * printDots(dpi));
  const b = barcodeOpts(o, dpi);
  return [Math.min(b.marginLeft, b.marginRight), Math.min(b.marginTop, b.marginBottom)];
}
// PNG size: the item's real size at the dpi, so 78 × 42 mm at 300 DPI is always 921 × 496. Whole-dot
// bars make the drawing a little wider or narrower; it is centred and the blank margins take up the
// difference. Only where the margins are too narrow to give up that much does the drawing's own size stay
const pngFit = (drawn, real, dpi, spare) => drawn.map((d, i) => {
  const t = Math.round(real[i] * dpi / 96);
  return d - t > 2 * spare[i] ? d : t;
});
// Real size (CSS px) of an item: from its drawing, or for 1D items drawn without one, from validation
const realSize = (value, svgEl) => svgEl ? ['width', 'height'].map(a => parseFloat(svgEl.getAttribute(a)))
  : (({ w, h }) => [w, h])(checkItem(value, opts()));

async function renderCanvas(dpi, value, svgEl) {
  const o = opts();
  let c;
  // QR: everything is counted in cells, so the whole code scales with the cell
  if (o.format === 'QR') c = await svgToCanvas(printDots(dpi) / moduleSize(), svgEl);
  // 1D: redraw at printer resolution (bars on whole dots, the rest at its real size)
  else JsBarcode(c = document.createElement('canvas'), value, barcodeOpts(o, dpi));
  const [w, h] = pngFit([c.width, c.height], realSize(value, svgEl), dpi, spareDots(o, dpi));
  if (w === c.width && h === c.height) return c;
  const framed = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = framed.getContext('2d');
  if (o.background !== 'transparent') { ctx.fillStyle = o.background; ctx.fillRect(0, 0, w, h); }
  ctx.drawImage(c, Math.round((w - c.width) / 2), Math.round((h - c.height) / 2));
  return framed;
}

// PNG of one item (default: the one shown). svgEl must already hold that item.
async function toPngBlob(value = lines()[cur], svgEl = out) {
  const canvas = await renderCanvas(pngDpi(), value, svgEl);

  const blob = await new Promise((res, rej) =>
    canvas.toBlob(b => b ? res(b) : rej(new Error('PNG 轉換失敗')), 'image/png'));
  return withDpi(blob, chosenDpi());
}

function svgToCanvas(scale, svgEl = out) {
  return new Promise((resolve, reject) => {
    // JsBarcode writes width/height as "123px", so parse rather than coerce
    const w = parseFloat(svgEl.getAttribute('width')), h = parseFloat(svgEl.getAttribute('height'));
    if (!w || !h) return reject(new Error('條碼尺寸無效'));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c);
    };
    img.onerror = () => reject(new Error('圖片載入失敗'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString(false, svgEl));
  });
}

// Insert a pHYs chunk after IHDR so other apps know the print size
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
async function withDpi(blob, dpi) {
  const png = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254); // pixels per metre
  const chunk = new Uint8Array(21), dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const at = 8 + 25; // after PNG signature + IHDR chunk
  return new Blob([png.subarray(0, at), chunk, png.subarray(at)], { type: 'image/png' });
}

// File name from the barcode content: keep letters/digits of any language (e.g.
// Chinese), replace the rest with _
const fileBase = v => (v || '').replace(/[^\p{L}\p{N}.-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'barcode';

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// With 2+ items the main buttons download everything as one ZIP;
// the download icon above the preview saves just the shown item
async function downloadAs(ext, one = false) {
  const btn = one ? dlOneBtn : $('dl' + ext[0].toUpperCase() + ext.slice(1));
  if (ext === 'pdf') return downloadPdf(one ? [lines()[cur]] : lines(), btn);
  if (!one && lines().length > 1) return downloadZip(ext);
  const blob = ext === 'svg' ? new Blob([svgString(true)], { type: 'image/svg+xml' }) : await toPngBlob();
  const name = fileBase(lines()[cur]) + '.' + ext;
  download(blob, name);
  flash(btn, '已下載', true, `已下載 ${name}`);
}

// One item's file, not necessarily the one shown: SVG text, or a PNG blob. 1D PNGs are drawn
// straight onto a canvas, so they only need the (cached) validity check, not an SVG.
async function fileOf(ext, v, o = opts(), font) {
  if (ext === 'pdf') return pdfOf(v, o, font);
  if (ext === 'png' && o.format !== 'QR') {
    const r = checkItem(v, o);
    if (r.error) throw new Error(r.error);
    return toPngBlob(v, null);
  }
  const svg = newSvg();
  draw(svg, v, o);
  return ext === 'svg' ? svgString(true, svg) : toPngBlob(v, svg);
}

// Whole-set selection: a single pick downloads its file directly, more go into a ZIP
async function downloadPicked(ext, list, btn) {
  if (ext === 'pdf') return downloadPdf(list, btn);
  if (list.length > 1) return downloadZip(ext, list, btn);
  const data = await fileOf(ext, list[0]), name = fileBase(list[0]) + '.' + ext;
  download(typeof data === 'string' ? new Blob([data], { type: 'image/svg+xml' }) : data, name);
  flash(btn, '已下載', true, `已下載 ${name}`);
}

// PDF: the same vector drawing as the SVG, each item on a page of exactly its size (no margins);
// several items go into a ZIP, one PDF each. jsPDF + svg2pdf.js and the TTF fonts load on first use
const loadScript = src => new Promise((res, rej) => document.head.append(Object.assign(
  document.createElement('script'), { src, onload: res, onerror: () => rej(new Error('PDF 元件載入失敗')) })));
let pdfLibs = null;
const loadPdfLibs = () => pdfLibs = pdfLibs || loadScript('vendor/jspdf/jspdf.umd.min.js')
  .then(() => Promise.all([loadScript('vendor/svg2pdf/svg2pdf.umd.min.js'), loadScript('fonts/pdf-fonts.js')]))
  .catch(e => { pdfLibs = null; throw e; });

// Font of the PDF text: a shipped face (fonts/pdf-fonts.js); for a system font such as HP Simplified
// Hans the device's own copy (Chrome/Edge, asks once for permission; the site can't ship those);
// else PDF's built-in Helvetica / Courier
const firstFamily = () => $('font').value.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
const needsLocalFont = o => o.format !== 'QR' && !embeddedFace() && !/^(sans-serif|monospace)$/.test(firstFamily());
// Asking needs the click, so this starts before anything else is awaited
async function localFont(family) {
  if (!window.queryLocalFonts) return null;
  let faces;
  try { faces = (await queryLocalFonts()).filter(f => f.family === family); } catch { return null; }
  // The face for the drawn weight (300 → Light), else Regular
  const regular = /^(regular|normal|book)$/i;
  const face = (fontWeight() === '300' && faces.find(f => /light/i.test(f.style)))
    || faces.find(f => regular.test(f.style)) || faces[0];
  return face ? new Uint8Array(await (await face.blob()).arrayBuffer()) : null;
}
// Why a font file can't go into the PDF ('' = it can): jsPDF reads TrueType only, and the font's
// own license flags (OS/2 fsType) may forbid embedding
function notEmbeddable(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), sig = dv.getUint32(0);
  if (sig !== 0x00010000 && sig !== 0x74727565) return '格式不是 TrueType';
  for (let i = 0, n = dv.getUint16(4); i < n; i++) {
    const r = 12 + i * 16;
    if (dv.getUint32(r) !== 0x4F532F32) continue; // 'OS/2'
    const type = dv.getUint16(dv.getUint32(r + 8) + 8);
    return (type & 0xF) === 2 || type & 0x200 ? '授權不允許內嵌' : '';
  }
  return '';
}
const toBase64 = b => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
// → { b64 } to embed, or { std } for a built-in PDF font, plus a note when it stands in
async function pdfFont(local) {
  const fam = firstFamily();
  if (PDF_FONTS[fam]) return { b64: PDF_FONTS[fam] };
  if (fam === 'monospace') return { std: 'courier' };
  if (fam === 'sans-serif') return { std: 'helvetica' };
  const bytes = await local, why = bytes ? notEmbeddable(bytes) : '無法從電腦讀取';
  return why ? { std: 'helvetica', note: `${fam} ${why}，改用 Helvetica` } : { b64: toBase64(bytes) };
}

// One item as a PDF: a single page of exactly its size
async function pdfOf(v, o, font) {
  const family = font.b64 ? 'barcodefont' : font.std;
  const svg = newSvg();
  draw(svg, v, o);
  svg.querySelectorAll('text').forEach(t => { t.style.fontFamily = family; t.style.fontWeight = 'normal'; });
  const w = parseFloat(svg.getAttribute('width')) * MM_PER_PX, h = parseFloat(svg.getAttribute('height')) * MM_PER_PX;
  const doc = new jspdf.jsPDF({ unit: 'mm', format: [w, h], orientation: w > h ? 'l' : 'p' });
  if (font.b64) {
    doc.addFileToVFS('barcodefont.ttf', font.b64);
    doc.addFont('barcodefont.ttf', family, 'normal');
  }
  await doc.svg(svg, { x: 0, y: 0, width: w, height: h });
  return doc.output('blob');
}

// Like SVG and PNG: one item downloads its file, more go into a ZIP (one PDF per item). The font
// is worked out once per download
async function downloadPdf(list, btn) {
  const o = opts(), local = needsLocalFont(o) ? localFont(firstFamily()) : null;
  await loadPdfLibs();
  const font = o.format === 'QR' ? {} : await pdfFont(local);
  const note = font.note ? `（${font.note}）` : '';
  if (list.length > 1) return downloadZip('pdf', list, btn, font, note);
  const name = fileBase(list[0]) + '.pdf';
  download(await pdfOf(list[0], o, font), name);
  flash(btn, '已下載', true, `已下載 ${name}${note}`);
}

// Mascot above the progress bar (on a veil over the output card): making barcodes while packing,
// holding the label when done
const showZipPom = done => { $('zipPomLoading').hidden = done; $('zipPomDone').hidden = !done; };
let zipDoneTimer;
// Long jobs (ZIP) under the progress bar; work(progress) reports progress(done, label)
async function batchJob(list, btn, work, doneText) {
  let ok = false;
  busy = true;
  syncButtons();
  clearTimeout(zipDoneTimer);
  showZipPom(false);
  const progress = (done, label) => {
    $('zipProgress').hidden = false;
    $('zipLabel').textContent = label;
    $('zipCount').textContent = `${done} / ${list.length}`;
    $('zipBar').style.width = `${Math.round(done / list.length * 100)}%`;
  };
  try {
    await work(progress);
    ok = true;
  } finally {
    if (!ok) $('zipProgress').hidden = true;
    busy = false;
    syncButtons();
  }
  if (!ok) return;
  flash(btn, '已下載', true, doneText);
  // The mascot holds up the finished label for a moment, then the bar goes away
  showZipPom(true);
  $('zipLabel').textContent = '完成';
  clearTimeout(zipDoneTimer);
  zipDoneTimer = setTimeout(() => { $('zipProgress').hidden = true; showZipPom(false); }, 1500);
}

// font, note: the PDF font (see downloadPdf) and a note when it stands in for the chosen one
function downloadZip(ext, list = lines(), btn = $(ext === 'svg' ? 'dlSvg' : 'dlPng'), font, note = '') {
  const o = opts(), zip = new JSZip(), used = new Map();
  const file = v => fileOf(ext, v, o, font);
  return batchJob(list, btn, async progress => {
    const BATCH = 6; // PNGs encode in parallel, a few at a time
    for (let i = 0; i < list.length; i += BATCH) {
      progress(i, `打包 ${ext.toUpperCase()} 中`);
      const part = list.slice(i, i + BATCH);
      const data = await Promise.all(part.map(file));
      part.forEach((v, j) => {
        // Unique names: repeated content gets _2, _3, …
        const base = fileBase(v), n = (used.get(base) || 0) + 1;
        used.set(base, n);
        zip.file((n > 1 ? `${base}_${n}` : base) + '.' + ext, data[j]);
      });
      await new Promise(r => setTimeout(r)); // keep the page responsive
    }
    progress(list.length, '壓縮中…');
    download(await zip.generateAsync({ type: 'blob' }), `barcodes-${list.length}.zip`);
  }, `已下載 ${list.length} 筆 ${ext.toUpperCase()}（ZIP）${note}`);
}

const fail = btn => e => flash(btn, '失敗', false, e.message || String(e));
// Main buttons, the single-item menu and the whole-set selection, for SVG, PNG and PDF
const dlOneBtn = $('dlOneWrap').querySelector('button');
const pickedList = () => { const l = lines(); return [...picked].sort((a, b) => a - b).map(i => l[i]); };
['svg', 'png', 'pdf'].forEach(ext => {
  const E = ext[0].toUpperCase() + ext.slice(1);
  $('dl' + E).onclick = () => downloadAs(ext).catch(fail($('dl' + E)));
  $('dlOne' + E).onclick = () => downloadAs(ext, true).catch(fail(dlOneBtn));
  $('sel' + E).onclick = () => downloadPicked(ext, pickedList(), $('sel' + E)).catch(fail($('sel' + E)));
});
// DPI menu: purpose + expected pixel size, built when opened (size depends on current options)
// (same menu in the single view and the whole-set view; both write #dpi)
document.querySelectorAll('.dpi-btn').forEach(btn => btn.addEventListener('show.bs.dropdown', () => {
  const menu = btn.nextElementSibling;
  menu.innerHTML = '<li><h6 class="dropdown-header">PNG 解析度</h6></li>';
  [...$('dpi').options].forEach(opt => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dropdown-item d-flex align-items-center gap-3' + (opt.selected ? ' active' : '');
    b.dataset.dpi = opt.value;
    b.innerHTML = `<span><span class="fw-semibold">${opt.value} DPI</span> · ${opt.textContent}</span>`
      + `<span class="ms-auto small ${opt.selected ? '' : 'text-body-secondary'}">${pngSizeText(+opt.value)}</span>`;
    const li = document.createElement('li');
    li.append(b);
    menu.append(li);
  });
}));
document.querySelectorAll('.dpi-menu').forEach(m => m.addEventListener('click', e => {
  const b = e.target.closest('[data-dpi]');
  if (!b) return;
  $('dpi').value = b.dataset.dpi;
  $('dpi').dispatchEvent(new Event('input'));
}));
$('copyPng').onclick = async () => {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPngBlob() })]);
    flash($('copyPng'), '已複製', true, '已複製圖片');
  } catch (e) {
    flash($('copyPng'), '失敗', false, '瀏覽器不支援複製圖片：' + e.message);
  }
};
