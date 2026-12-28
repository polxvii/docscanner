// Export: no-watermark PDF (jsPDF), plus JPG/PNG, with Web Share + download
// fallback. Each page image is composited with its applicable annotations
// (document-scoped + that page's own) at ratio positions scaled to page size.

import { loadImage } from './imaging.js';
import { placeImageOnPage } from './geometry.js';
import { applicableAnnotations } from './annotations.js';

export { applicableAnnotations };

const PT_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

export const MM_TO_PT = 72 / 25.4;

/** Where the page image goes on the paper: 'auto' = fit the whole sheet. */
export const DEFAULT_LAYOUT = { mode: 'auto', margin: 10, scale: 1, x: 0.5, y: 0.5 };

/** Paper size in PDF points for a named size + orientation. */
export function paperSize(pageSize, orientation) {
  let [w, h] = PT_SIZES[pageSize] || PT_SIZES.a4;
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
 * @param {{pageSize:'a4'|'letter'|'fit', orientation:'portrait'|'landscape',
 *   layout?: {mode:'auto'|'custom', margin:number, scale:number, x:number, y:number}}} opts
 *   layout places the image on the paper (ignored for 'fit' — the page IS the image).
 * @returns {Promise<{blob:Blob, filename:string}>}
 */
export async function exportPdf(doc, opts) {
  const { pageSize = 'a4', orientation = 'portrait', layout = null } = opts || {};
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
      [pageW, pageH] = paperSize(pageSize, orientation);
      scale = 2; // supersample for crisp text/lines
      pageLayout = layout;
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
