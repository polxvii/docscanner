import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import { loadImage } from '../lib/imaging.js';
import { clamp } from '../lib/geometry.js';
import {
  CUSTOM_MM,
  DEFAULT_LAYOUT,
  MM_TO_PT,
  PAPER_SIZES,
  composePagePreview,
  exportPdf,
  exportAllPageImages,
  imageRectOnPaper,
  paperSize,
  shareOrDownload,
  shareOrDownloadMany,
} from '../lib/exporter.js';
import './ExportDialog.css';

// Remembered while the app is open, so the next export starts where you left off.
let lastLayout = DEFAULT_LAYOUT;
let lastPaper = { pageSize: 'a4', orientation: 'portrait', customW: '210', customH: '297' };

const fmtMm = (v) => String(Math.round(v * 10) / 10);
const clampMm = (s, fallback) => {
  const n = Number(s);
  return Number.isFinite(n) && n > 0
    ? Math.min(CUSTOM_MM.max, Math.max(CUSTOM_MM.min, n))
    : fallback;
};

const PREVIEW_MAX_W = 380; // px
const PREVIEW_MAX_H = 260; // px
const STOPS = [0, 0.5, 1];
const STOP_NAMES = ['top', 'middle', 'bottom'];
const STOP_NAMES_X = ['left', 'center', 'right'];

export default function ExportDialog({ doc, page, onClose }) {
  const [kind, setKind] = useState('pdf'); // 'pdf' | 'image'
  const [pageSize, setPageSize] = useState(lastPaper.pageSize);
  const [orientation, setOrientation] = useState(lastPaper.orientation);
  // Custom size inputs stay as typed text; the clamped numbers are what's used.
  const [customW, setCustomW] = useState(lastPaper.customW);
  const [customH, setCustomH] = useState(lastPaper.customH);
  const [imgFormat, setImgFormat] = useState('png');
  const [layout, setLayoutState] = useState(lastLayout);
  const [previewIdx, setPreviewIdx] = useState(() =>
    Math.max(0, doc.pages.findIndex((p) => p.id === page?.id))
  );
  const [preview, setPreview] = useState(null); // { src, w, h }
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const dragRef = useRef(null);
  const previewRef = useRef(null);
  const [boxW, setBoxW] = useState(PREVIEW_MAX_W);

  const setLayout = (patch) => setLayoutState((l) => ({ ...l, ...patch }));
  useEffect(() => {
    lastLayout = layout;
  }, [layout]);
  useEffect(() => {
    lastPaper = { pageSize, orientation, customW, customH };
  }, [pageSize, orientation, customW, customH]);

  const customMm = { w: clampMm(customW, 210), h: clampMm(customH, 297) };
  const isCustomSize = pageSize === 'custom';

  const showLayout = kind === 'pdf' && pageSize !== 'fit';
  const custom = layout.mode === 'custom';
  const pvPage = doc.pages[Math.min(previewIdx, doc.pages.length - 1)];

  // Preview image of the page WITH its annotations (what the PDF will contain).
  useEffect(() => {
    if (!showLayout || !pvPage) return;
    let alive = true;
    (async () => {
      try {
        const src = await composePagePreview(doc, pvPage, 600);
        const img = await loadImage(src);
        if (alive) setPreview({ src, w: img.naturalWidth, h: img.naturalHeight });
      } catch {
        if (alive) setPreview(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [showLayout, doc, pvPage]);

  // Fit the paper preview to the room the modal actually has (narrow phones).
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const update = () => setBoxW(Math.max(120, el.clientWidth - 24)); // minus padding
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showLayout]);

  // Paper preview geometry: same placement function as the export, scaled to px.
  const [pw, ph] = paperSize(pageSize, orientation, customMm);
  const k = Math.min(Math.min(PREVIEW_MAX_W, boxW) / pw, PREVIEW_MAX_H / ph);
  const marginPt = clamp((layout.margin || 0) * MM_TO_PT, 0, Math.min(pw, ph) / 2 - 1);
  const rect = preview ? imageRectOnPaper(pw, ph, preview.w, preview.h, layout) : null;

  const onImgPointerDown = (e) => {
    if (!custom || !rect) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      sx: e.clientX,
      sy: e.clientY,
      x0: layout.x,
      y0: layout.y,
      // Leftover space (px) the image can travel across on each axis.
      freeX: (pw - 2 * marginPt - rect.w) * k,
      freeY: (ph - 2 * marginPt - rect.h) * k,
    };
  };
  const onImgPointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    setLayout({
      x: d.freeX > 1 ? clamp(d.x0 + (e.clientX - d.sx) / d.freeX, 0, 1) : d.x0,
      y: d.freeY > 1 ? clamp(d.y0 + (e.clientY - d.sy) / d.freeY, 0, 1) : d.y0,
    });
  };
  const onImgPointerUp = () => {
    dragRef.current = null;
  };

  const run = async () => {
    setBusy(true);
    setStatus(null);
    try {
      if (kind === 'pdf') {
        const result = await exportPdf(doc, {
          pageSize,
          orientation,
          customSize: customMm,
          layout,
        });
        const outcome = await shareOrDownload(result.blob, result.filename);
        setStatus(
          outcome === 'shared'
            ? 'Shared.'
            : outcome === 'cancelled'
              ? 'Share cancelled.'
              : `Downloaded ${result.filename}`
        );
      } else {
        const items = await exportAllPageImages(doc, imgFormat);
        const outcome = await shareOrDownloadMany(items);
        setStatus(
          outcome === 'shared'
            ? 'Shared.'
            : outcome === 'cancelled'
              ? 'Share cancelled.'
              : `Downloaded ${items.length} image${items.length > 1 ? 's' : ''}`
        );
      }
    } catch (err) {
      setStatus('Export failed: ' + (err?.message || err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Export" onClose={onClose}>
      <div className="chip-row" style={{ marginBottom: 8 }}>
        <button
          className={`chip ${kind === 'pdf' ? 'active' : ''}`}
          onClick={() => setKind('pdf')}
        >
          PDF (whole document)
        </button>
        <button
          className={`chip ${kind === 'image' ? 'active' : ''}`}
          onClick={() => setKind('image')}
        >
          Images (each page)
        </button>
      </div>

      {kind === 'pdf' ? (
        <>
          <div className="row">
            <label>Page size</label>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(e.target.value)}
              aria-label="Page size"
              className="export-size-select"
            >
              <optgroup label="Standard sizes">
                {PAPER_SIZES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} — {fmtMm(s.w)} × {fmtMm(s.h)} mm
                  </option>
                ))}
              </optgroup>
              <optgroup label="Other">
                <option value="fit">Fit to image (original size)</option>
                <option value="custom">Custom size…</option>
              </optgroup>
            </select>
          </div>
          {isCustomSize && (
            <div className="row export-custom-size">
              <label>Size (mm)</label>
              <input
                type="number"
                inputMode="decimal"
                min={CUSTOM_MM.min}
                max={CUSTOM_MM.max}
                value={customW}
                onChange={(e) => setCustomW(e.target.value)}
                onBlur={() => setCustomW(fmtMm(customMm.w))}
                aria-label="Custom width (mm)"
              />
              <span className="export-times">×</span>
              <input
                type="number"
                inputMode="decimal"
                min={CUSTOM_MM.min}
                max={CUSTOM_MM.max}
                value={customH}
                onChange={(e) => setCustomH(e.target.value)}
                onBlur={() => setCustomH(fmtMm(customMm.h))}
                aria-label="Custom height (mm)"
              />
            </div>
          )}
          <div className="row">
            <label>Orientation</label>
            <select
              value={orientation}
              onChange={(e) => setOrientation(e.target.value)}
              disabled={pageSize === 'fit' || isCustomSize}
              aria-label="Orientation"
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </div>

          {showLayout && (
            <div className="export-layout">
              <div className="row">
                <label>Layout</label>
                <div className="chip-row">
                  <button
                    className={`chip ${!custom ? 'active' : ''}`}
                    onClick={() => setLayout({ mode: 'auto' })}
                  >
                    Auto (fit page)
                  </button>
                  <button
                    className={`chip ${custom ? 'active' : ''}`}
                    onClick={() => setLayout({ mode: 'custom' })}
                  >
                    Custom
                  </button>
                </div>
              </div>

              <div className="export-preview" ref={previewRef}>
                <div
                  className="export-paper"
                  style={{ width: pw * k, height: ph * k }}
                >
                  {custom && marginPt > 0 && (
                    <div
                      className="export-margin"
                      style={{ inset: marginPt * k }}
                      aria-hidden="true"
                    />
                  )}
                  {preview && rect && (
                    <img
                      className={`export-paper-img ${custom ? 'draggable' : ''}`}
                      src={preview.src}
                      alt="Page on paper"
                      draggable={false}
                      style={{
                        left: rect.x * k,
                        top: rect.y * k,
                        width: rect.w * k,
                        height: rect.h * k,
                      }}
                      onPointerDown={onImgPointerDown}
                      onPointerMove={onImgPointerMove}
                      onPointerUp={onImgPointerUp}
                      onPointerCancel={onImgPointerUp}
                    />
                  )}
                </div>
                {doc.pages.length > 1 && (
                  <div className="export-pager">
                    <button
                      className="btn small"
                      onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                      disabled={previewIdx === 0}
                      aria-label="Previous page"
                    >
                      ‹
                    </button>
                    <span>
                      Page {previewIdx + 1} / {doc.pages.length}
                    </span>
                    <button
                      className="btn small"
                      onClick={() =>
                        setPreviewIdx((i) => Math.min(doc.pages.length - 1, i + 1))
                      }
                      disabled={previewIdx >= doc.pages.length - 1}
                      aria-label="Next page"
                    >
                      ›
                    </button>
                  </div>
                )}
                <p className="export-hint">
                  {custom
                    ? 'Drag the page to move it. Applies to every page.'
                    : 'Each page is scaled to fill the paper.'}
                </p>
              </div>

              {custom && (
                <>
                  <div className="row">
                    <label>Margin</label>
                    <input
                      type="range"
                      min="0"
                      max="40"
                      step="1"
                      value={layout.margin}
                      onChange={(e) => setLayout({ margin: Number(e.target.value) })}
                      aria-label="Margin"
                    />
                    <span className="export-val">{layout.margin} mm</span>
                  </div>
                  <div className="row">
                    <label>Size</label>
                    <input
                      type="range"
                      min="20"
                      max="100"
                      step="1"
                      value={Math.round(layout.scale * 100)}
                      onChange={(e) =>
                        setLayout({ scale: Number(e.target.value) / 100 })
                      }
                      aria-label="Size"
                    />
                    <span className="export-val">
                      {Math.round(layout.scale * 100)}%
                    </span>
                  </div>
                  <div className="row">
                    <label>Position</label>
                    <div className="export-pos-grid">
                      {STOPS.map((y, yi) =>
                        STOPS.map((x, xi) => {
                          const on =
                            Math.abs(layout.x - x) < 0.01 &&
                            Math.abs(layout.y - y) < 0.01;
                          return (
                            <button
                              key={`${xi}-${yi}`}
                              className={`export-pos ${on ? 'active' : ''}`}
                              onClick={() => setLayout({ x, y })}
                              aria-label={`Align ${STOP_NAMES[yi]} ${STOP_NAMES_X[xi]}`}
                            />
                          );
                        })
                      )}
                    </div>
                    <button
                      className="btn small"
                      onClick={() =>
                        setLayout({ margin: DEFAULT_LAYOUT.margin, scale: 1, x: 0.5, y: 0.5 })
                      }
                    >
                      Reset
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <p style={{ color: 'var(--text-dim)', fontSize: 13 }}>
            {doc.pages.length} page{doc.pages.length === 1 ? '' : 's'}, no
            watermark.
          </p>
        </>
      ) : (
        <div className="row">
          <label>Format</label>
          <select
            value={imgFormat}
            onChange={(e) => setImgFormat(e.target.value)}
          >
            <option value="png">PNG</option>
            <option value="jpg">JPG</option>
          </select>
        </div>
      )}

      {status && (
        <p style={{ color: 'var(--text-dim)', fontSize: 13 }}>{status}</p>
      )}

      <div className="actions">
        <button className="btn" onClick={onClose}>
          Close
        </button>
        <button
          className="btn primary"
          onClick={run}
          disabled={busy || !doc.pages.length}
        >
          {busy ? 'Exporting…' : 'Export / Share'}
        </button>
      </div>
    </Modal>
  );
}
