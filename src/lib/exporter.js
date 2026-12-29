// Export: no-watermark PDF (jsPDF), plus JPG/PNG, with Web Share + download
// fallback. Each page image is composited with its applicable annotations
// (document-scoped + that page's own) at ratio positions scaled to page size.

import { loadImage } from './imaging.js';
import { placeImageOnPage } from './geometry.js';
import { applicableAnnotations } from './annotations.js';

export { applicableAnnotations };

export const MM_TO_PT = 72 / 25.4;

/** Standard paper sizes (portrait, millimetres). */
export const PAPER_SIZES = [
  { id: 'a3', label: 'A3', w: 297, h: 420 },
  { id: 'a4', label: 'A4', w: 210, h: 297 },
  { id: 'a5', label: 'A5', w: 148, h: 210 },
  { id: 'b5', label: 'B5', w: 176, h: 250 },
  { id: 'letter', label: 'Letter', w: 215.9, h: 279.4 },
  { id: 'legal', label: 'Legal', w: 215.9, h: 355.6 },
];

/** Allowed range for a custom page edge, in millimetres. */
export const CUSTOM_MM = { min: 50, max: 1000 };

// iOS Safari refuses canvases above ~16.7 MP; stay under it for huge sheets.
const MAX_CANVAS_PX = 16e6;

/** Where the page image goes on the paper: 'auto' = fit the whole sheet. */
export const DEFAULT_LAYOUT = { mode: 'auto', margin: 10, scale: 1, x: 0.5, y: 0.5 };

/**
 * Paper size in PDF points. `pageSize` is a PAPER_SIZES id or 'custom'; a custom
 * size is { w, h } in mm, used as given (orientation doesn't apply to it).
 */
export function paperSize(pageSize, orientation, customMm) {
  if (pageSize === 'custom' && customMm) {
    const edge = (v) => Math.min(CUSTOM_MM.max, Math.max(CUSTOM_MM.min, Number(v) || 0));
    return [edge(customMm.w) * MM_TO_PT, edge(customMm.h) * MM_TO_PT];
  }
  const p = PAPER_SIZES.find((s) => s.id === pageSize) || PAPER_SIZES[1];
  let w = p.w * MM_TO_PT;
  let h = p.h * MM_TO_PT;
  if (orientation === 'landscape') [w, h] = [h, w];
  return [w, h];
}

/**
 * Image rect on a sheet measured in points; layout.margin is in millimetres.
 * Shared by the export and the Export dialog's preview so they always agree.
 */
export function imageRectOnPaper(pageW, pageH, imgW, imgH, layout) {
  const l = layout?.mode === 'custom'
    ? { ...layout, margin: (layout.margin || 0) * MM_TO_PT }
    : null;
  return placeImageOnPage(pageW, pageH, imgW, imgH, l);
}

function safeName(name) {
  return (name || 'document').replace(/[^\w\-]+/g, '_').slice(0, 80) || 'document';
}

/** Draw one annotation onto ctx, positioned relative to the image `rect`. */
function drawAnnotation(ctx, ann, rect, sigImg) {
  const bw = ann.width * rect.w;
  const bh = ann.height * rect.h;
  const cx = rect.x + (ann.x + ann.width / 2) * rect.w;
  const cy = rect.y + (ann.y + ann.height / 2) * rect.h;

  ctx.save();
  ctx.globalAlpha = ann.opacity ?? 1;
  ctx.translate(cx, cy);
  ctx.rotate(((ann.rotation || 0) * Math.PI) / 180);
  if ((ann.type === 'signature' || ann.type === 'image') && sigImg) {
    ctx.drawImage(sigImg, -bw / 2, -bh / 2, bw, bh);
  } else if (ann.type === 'text') {
    // Font size is driven by the box height ratio (matches the editor).
    const fontPx = ann.height * rect.h;
    ctx.font = `${fontPx}px sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = ann.content.color || '#111111';
    ctx.fillText(ann.content.text || '', -bw / 2, 0);
  }
  ctx.restore();
}

/** Render a page (image + annotations) onto a page-sized canvas. */
async function composePageCanvas(doc, page, pageW, pageH, scale, layout) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(pageW * scale));
  canvas.height = Math.max(1, Math.round(pageH * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const img = await loadImage(page.processedImage);
  const r = imageRectOnPaper(
    pageW,
    pageH,
    img.naturalWidth,
    img.naturalHeight,
    layout
  );
  const rect = { x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale };
  ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h);

  for (const ann of applicableAnnotations(doc, page)) {
    let sigImg = null;
    if (
      (ann.type === 'signature' || ann.type === 'image') &&
      ann.content?.dataUrl
    ) {
      sigImg = await loadImage(ann.content.dataUrl);
    }
    drawAnnotation(ctx, ann, rect, sigImg);
  }
  return canvas;
}

/**
 * @param {object} doc
 * @param {{pageSize:string, orientation:'portrait'|'landscape',
 *   customSize?: {w:number, h:number},
 *   layout?: {mode:'auto'|'custom', margin:number, scale:number, x:number, y:number},
 *   pageLayouts?: Object<string, object>}} opts
 *   pageSize: a PAPER_SIZES id, 'custom' (customSize in mm) or 'fit' (page = image).
 *   layout places the image on the paper (ignored for 'fit' — the page IS the image);
 *   pageLayouts (page id → layout) overrides it for individual pages.
 * @returns {Promise<{blob:Blob, filename:string}>}
 */
export async function exportPdf(doc, opts) {
  const {
    pageSize = 'a4',
    orientation = 'portrait',
    customSize = null,
    layout = null,
    pageLayouts = null,
  } = opts || {};
  const { jsPDF } = await import('jspdf'); // lazy: keeps jsPDF out of the main bundle
  let pdf = null;

  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages[i];
    let pageW, pageH, scale, pageLayout;

    if (pageSize === 'fit') {
      const img = await loadImage(page.processedImage);
      pageW = img.naturalWidth;
      pageH = img.naturalHeight;
      scale = 1;
      pageLayout = null;
    } else {
      [pageW, pageH] = paperSize(pageSize, orientation, customSize);
      // Supersample for crisp text/lines, but keep big sheets under the
      // mobile canvas limit.
      scale = Math.min(2, Math.sqrt(MAX_CANVAS_PX / (pageW * pageH)));
      pageLayout = pageLayouts?.[page.id] ?? layout;
    }

    const canvas = await composePageCanvas(
      doc,
      page,
      pageW,
      pageH,
      scale,
      pageLayout
    );
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    const orient = pageW >= pageH ? 'landscape' : 'portrait';
    const format = [pageW, pageH];

    if (i === 0) {
      pdf = new jsPDF({ orientation: orient, unit: 'pt', format });
    } else {
      pdf.addPage(format, orient);
    }
    pdf.addImage(imgData, 'JPEG', 0, 0, pageW, pageH);
  }

  return { blob: pdf.output('blob'), filename: `${safeName(doc.name)}.pdf` };
}

/**
 * Export a single page as PNG/JPG (fit to the page image, annotations included).
 * @returns {Promise<{blob:Blob, filename:string}>}
 */
export async function exportPageImage(doc, page, format = 'png') {
  const img = await loadImage(page.processedImage);
  const canvas = await composePageCanvas(
    doc,
    page,
    img.naturalWidth,
    img.naturalHeight,
    1
  );
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const ext = format === 'png' ? 'png' : 'jpg';
  const blob = await new Promise((res) => canvas.toBlob(res, mime, 0.95));
  return { blob, filename: `${safeName(doc.name)}.${ext}` };
}

/** Share via the Web Share API (mobile), fall back to a download (desktop). */
export async function shareOrDownload(blob, filename) {
  try {
    const file = new File([blob], filename, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
    // otherwise fall through to download
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}

/** Export every page of a document as its own image. */
export async function exportAllPageImages(doc, format = 'png') {
  const items = [];
  for (let i = 0; i < doc.pages.length; i++) {
    const r = await exportPageImage(doc, doc.pages[i], format);
    const filename =
      doc.pages.length > 1
        ? r.filename.replace(/(\.\w+)$/, `-${i + 1}$1`)
        : r.filename;
    items.push({ blob: r.blob, filename });
  }
  return items;
}

/** Share several files at once (mobile), else download each. */
export async function shareOrDownloadMany(items) {
  try {
    const files = items.map(
      (it) => new File([it.blob], it.filename, { type: it.blob.type })
    );
    if (files.length && navigator.canShare && navigator.canShare({ files })) {
      await navigator.share({ files });
      return 'shared';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
  }
  for (const it of items) {
    const url = URL.createObjectURL(it.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = it.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    await new Promise((r) => setTimeout(r, 300)); // stagger so browsers allow all
  }
  return 'downloaded';
}

/** A small preview data URL of a page WITH its annotations composited. */
export async function composePagePreview(doc, page, maxDim = 400) {
  const img = await loadImage(page.processedImage);
  const s = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * s));
  const h = Math.max(1, Math.round(img.naturalHeight * s));
  const canvas = await composePageCanvas(doc, page, w, h, 1);
  return canvas.toDataURL('image/jpeg', 0.82);
}
