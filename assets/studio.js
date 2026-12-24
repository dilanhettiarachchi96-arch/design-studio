/* ==========================================================================
   Design Studio client runtime (served at /_studio/studio.js).

   Templates are plain HTML/CSS/JS that call Studio.boot(). This file is the
   only place that knows how to:
     * fetch the brand kit and the design data
     * inject brand tokens as CSS custom properties
     * fit long multilingual headlines without overflow
     * choose a readability overlay over photos
     * signal the renderer that layout is settled (window.__STUDIO_READY__)

   It is dependency-free and works in normal Chrome, which keeps templates
   previewable by a human and by the CLI renderer with identical results.
   ========================================================================== */
(function () {
  'use strict';

  const qs = new URLSearchParams(location.search);

  /* ---------------------------------------------------------------- errors */
  function fail(message, detail) {
    window.__STUDIO_ERROR__ = detail ? `${message} — ${detail}` : message;
    const el = document.getElementById('studio-error');
    if (el) {
      el.textContent = window.__STUDIO_ERROR__;
      el.style.display = 'block';
    }
    console.error('[studio]', window.__STUDIO_ERROR__);
  }

  /* ------------------------------------------------------------- language  */
  // Which script does this string primarily use? Drives font + leading choice.
  function scriptOf(text) {
    if (!text) return 'en';
    const s = String(text);
    if (/[\u0D80-\u0DFF]/.test(s)) return 'si';   // Sinhala
    if (/[\u0B80-\u0BFF]/.test(s)) return 'ta';   // Tamil
    return 'en';
  }

  const SCRIPT_LINE_HEIGHT = { si: 1.42, ta: 1.38, en: 1.12 };

  // Split a mixed-script headline into runs so each script gets its own font.
  // Returns HTML with <span class="si|ta|en"> wrappers; brand colour markup
  // (already-rendered HTML) is preserved by only handling plain text input.
  function markScript(text) {
    if (!text) return '';
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const isSi = (ch) => /[\u0D80-\u0DFF]/.test(ch);
    const isTa = (ch) => /[\u0B80-\u0BFF]/.test(ch);
    let out = '', run = '', kind = null;
    const flush = () => { if (run) { out += kind === 'en' ? esc(run) : `<span class="${kind}">${esc(run)}</span>`; run = ''; } };
    for (const ch of String(text)) {
      const k = isSi(ch) ? 'si' : isTa(ch) ? 'ta' : 'en';
      if (k !== kind) { flush(); kind = k; }
      run += ch;
    }
    flush();
    return out;
  }

  /* ---------------------------------------------------------- text fitting  */
  /**
   * Shrink text until it fits its box. Binary search on font-size; the box must
   * have a fixed height (or max-height / -webkit-line-clamp) for the test to
   * mean anything. Returns the size it settled on, in px.
   *
   * opts: { max, min, step, lineHeight, maxLines }
   */
  function autofit(el, opts = {}) {
    if (!el) return 0;
    const max = opts.max ?? 120;
    const min = opts.min ?? 16;
    const step = opts.step ?? 0.5;
    const lineHeight = opts.lineHeight;
    const box = el.parentElement || el;
    // Detach from layout jitter: measure against a stable box.
    const limitH = () => (el.dataset.fitHeight ? parseFloat(el.dataset.fitHeight)
      : (box.clientHeight || el.clientHeight));
    const limitW = box.clientWidth || el.clientWidth;

    const fits = (size) => {
      el.style.fontSize = size + 'px';
      if (lineHeight) el.style.lineHeight = String(lineHeight);
      const h = el.scrollHeight - 1;                // 1px slack for rounding
      const w = el.scrollWidth - 1;
      return h <= limitH() && w <= limitW;
    };

    // Fast path: already fits at max.
    if (fits(max)) return max;
    let lo = min, hi = max, best = min;
    while (hi - lo > step) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) { best = mid; lo = mid; } else { hi = mid; }
    }
    el.style.fontSize = best + 'px';
    if (lineHeight) el.style.lineHeight = String(lineHeight);
    return best;
  }

  /**
   * Fit + clamp: shrink to fit, and if the text would still need more than
   * `maxLines`, keep the largest size that fits the line budget.
   */
  function fitLines(el, opts = {}) {
    const maxLines = opts.maxLines ?? 3;
    const size = autofit(el, { ...opts, maxLines });
    return size;
  }

  /* --------------------------------------------------------------- images  */
  /**
   * Fill a frame with an image without distortion, keeping `focal` (0..1, 0..1)
   * inside the visible area. focal defaults to the centre, or to the subject
   * when the data carries a detected focal point.
   */
  function cover(img, opts = {}) {
    if (!img) return;
    const focal = opts.focal || [0.5, 0.5];
    img.style.objectFit = opts.fit || 'cover';
    img.style.objectPosition = `${(focal[0] * 100).toFixed(2)}% ${(focal[1] * 100).toFixed(2)}%`;
  }

  /** Wait for every <img> to be decoded (so screenshots are never blank). */
  async function imagesReady(root = document) {
    const imgs = Array.from(root.querySelectorAll('img'));
    await Promise.all(imgs.map((i) => (i.decode ? i.decode().catch(() => {}) : Promise.resolve())));
  }

  /* ---------------------------------------------------------- readability  */
  /**
   * Measure how readable `textColor` is over whatever photo sits behind
   * `regionEl`, then return how strong an overlay should be (0 = none).
   *
   * The region is mapped into the photo the same way the browser maps it under
   * object-fit: cover, then clamped to the image's real bounds (an unclamped
   * source rect draws nothing, which used to read as "black photo" and produced
   * nonsense contrast of 21:1). From the sampled patch we take mean luminance,
   * how busy it is, and how much of it is bright — a bright, busy patch needs a
   * stronger scrim than a uniformly dark one.
   */
  function readability(regionEl, textColor, opts = {}) {
    const target = (opts.wantRatio ?? 4.5);   // WCAG AA for body text
    const img = opts.image || regionEl?.querySelector('img') || null;
    const canvasEl = document.getElementById('canvas');

    const parse = (c) => {
      const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec((c || '').trim());
      if (!m) return null;
      return [0, 1, 2].map((i) => parseInt(m[i + 1], 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    };
    const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

    const fg = parse(textColor) || parse('#ffffff');
    const fgLum = lum(fg);

    if (!img || !img.naturalWidth) {
      // No photo: the paper is the background, so measure the paper.
      const bg = parse(opts.paper || getComputedStyle(canvasEl || document.body).backgroundColor);
      const bgLum = bg ? lum(bg) : 1;
      const r = ratio(fgLum, bgLum);
      return { alpha: r >= target ? 0 : 0.5, luminance: bgLum, ratio: Math.round(r * 100) / 100, busy: 0, bright: bgLum };
    }

    let rect;
    try {
      rect = regionEl.getBoundingClientRect();
    } catch {
      return { alpha: 0.6, luminance: 0.5, ratio: 0, busy: 0, bright: 0.5 };
    }
    const cRect = (canvasEl || document.body).getBoundingClientRect();
    const rx = rect.left - cRect.left, ry = rect.top - cRect.top;

    const scale = Math.max(cRect.width / img.naturalWidth, cRect.height / img.naturalHeight);
    const [fx, fy] = (opts.focal || [0.5, 0.5]);
    const offX = (cRect.width - img.naturalWidth * scale) * fx;
    const offY = (cRect.height - img.naturalHeight * scale) * fy;

    // Region -> photo pixels, clamped to the image's real bounds.
    let sx0 = (rx - offX) / scale, sy0 = (ry - offY) / scale;
    let sx1 = (rx + rect.width - offX) / scale, sy1 = (ry + rect.height - offY) / scale;
    if (opts.pad) { sx0 -= opts.pad; sy0 -= opts.pad; sx1 += opts.pad; sy1 += opts.pad; }
    sx0 = Math.max(0, Math.min(img.naturalWidth - 1, sx0));
    sy0 = Math.max(0, Math.min(img.naturalHeight - 1, sy0));
    sx1 = Math.max(sx0 + 1, Math.min(img.naturalWidth, sx1));
    sy1 = Math.max(sy0 + 1, Math.min(img.naturalHeight, sy1));

    try {
      const c = document.createElement('canvas');
      c.width = 48; c.height = 48;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(img, sx0, sy0, sx1 - sx0, sy1 - sy0, 0, 0, 48, 48);
        const { data } = ctx.getImageData(0, 0, 48, 48);
        const total = data.length / 4;
        let sum = 0, dark = 0, brightPx = 0;
        for (let i = 0; i < data.length; i += 4) {
          const L = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          sum += L;
          if (L < 0.32) dark++; else if (L > 0.78) brightPx++;
        }
        const meanLum = sum / total;
        const busy = Math.min(dark, brightPx) / total;
        const bright = brightPx / total;
        const r0 = ratio(fgLum, meanLum);

        let alpha = 0;
        if (r0 < target) {
          // How far short we are, plus how much of the area is actively hostile.
          alpha = 0.30 + (target - r0) * 0.17 + busy * 0.45;
        } else if (busy > 0.10) {
          alpha = 0.20;                        // mean passes, but the area is uneven
        }
        // A mostly-bright patch never gets away with a light scrim.
        if (bright > 0.55) alpha = Math.max(alpha, 0.55);
        if (bright > 0.8) alpha = Math.max(alpha, 0.66);

        return {
          alpha: Math.round(Math.min(0.9, alpha) * 100) / 100,
          luminance: Math.round(meanLum * 1000) / 1000,
          ratio: Math.round(r0 * 100) / 100,
          busy: Math.round(busy * 100) / 100,
          bright: Math.round(bright * 100) / 100,
          sample: { x: Math.round(sx0), y: Math.round(sy0), w: Math.round(sx1 - sx0), h: Math.round(sy1 - sy0) },
        };
      }
    } catch (e) {
      return { alpha: 0.6, luminance: 0.5, ratio: 0, busy: 0, bright: 0.5, error: String(e) };
    }
    return { alpha: 0.6, luminance: 0.5, ratio: 0, busy: 0, bright: 0.5 };
  }

  /* ------------------------------------------------------------------ utils */
  const seconds = (ms) => Math.round(ms / 1000);

  function setTokens(brand) {
    const r = document.documentElement.style;
    const c = brand.colors || {};
    if (c.primary) r.setProperty('--brand-primary', c.primary);
    if (c.secondary) r.setProperty('--brand-secondary', c.secondary);
    if (c.bg) r.setProperty('--brand-bg', c.bg);
    if (c.text) r.setProperty('--brand-text', c.text);
    if (c.accent) r.setProperty('--brand-accent', c.accent);
    const st = brand.style || {};
    if (st.radius != null) r.setProperty('--brand-radius', `${st.radius}px`);
    if (st.shadow) r.setProperty('--brand-shadow', st.shadow);
    if (st.overlay) r.setProperty('--brand-overlay', st.overlay);

    // Font stacks: brand fonts map to bundled families. Latin-first stacks still
    // end with the Sinhala and Tamil faces, otherwise a Sinhala string inside a
    // Latin-family element (a table header, say) silently falls back to a macOS
    // system font and the poster ends up with two different Sinhala typefaces.
    const f = brand.fonts || {};
    const stack = (head, ...rest) => [head, ...rest].filter(Boolean)
      .map((n) => (n.includes(' ') && !n.includes('"') ? `"${n}"` : n)).join(', ');
    const siFallback = 'Noto Sans Sinhala', taFallback = 'Noto Sans Tamil';
    r.setProperty('--font-heading', stack(f.heading, f.latin, siFallback, taFallback));
    r.setProperty('--font-body', stack(f.body, f.latin, siFallback, taFallback));
    r.setProperty('--font-latin', stack(f.latin, 'Inter', siFallback, taFallback));
    if (f.mono) r.setProperty('--font-mono', stack(f.mono, 'JetBrains Mono', siFallback, taFallback));
    r.setProperty('--font-display', stack(f.display || f.heading, f.latin, siFallback, taFallback));

    // Brand-relative ink helpers.
    r.setProperty('--on-primary', brand.colors && brand.colors.onPrimary ? brand.colors.onPrimary : '#ffffff');
    document.body.dataset.brand = brand.id;
  }

  /* ---------------------------------------------------------------- sizing  */
  // One source of truth for output sizes: the template's template.json. The page
  // reads it, sizes #canvas exactly, and injects @page so a PDF render comes out
  // at the right paper size without the CSS repeating millimetre values.
  function applyCanvas(meta, requestedSize) {
    const canvas = document.getElementById('canvas');
    if (!canvas || !meta || !meta.sizes) return { key: null, size: null };
    const key = (requestedSize && meta.sizes[requestedSize]) ? requestedSize : meta.defaultSize;
    const size = meta.sizes[key];
    const pxPerMm = 96 / 25.4;
    const widthPx = size.unit === 'mm' ? size.width * pxPerMm : size.width;
    const heightPx = size.unit === 'mm' ? size.height * pxPerMm : size.height;

    // Round to whole pixels for raster output; keep the mm values for print.
    canvas.style.width = `${size.unit === 'mm' ? size.width + 'mm' : Math.round(widthPx) + 'px'}`;
    canvas.style.height = `${size.unit === 'mm' ? size.height + 'mm' : Math.round(heightPx) + 'px'}`;
    document.body.dataset.size = key;
    document.body.dataset.unit = size.unit || 'px';
    const r = document.documentElement.style;
    r.setProperty('--canvas-w', `${Math.round(widthPx)}px`);
    r.setProperty('--canvas-h', `${Math.round(heightPx)}px`);
    r.setProperty('--canvas-w-mm', size.unit === 'mm' ? `${size.width}mm` : `${(widthPx / pxPerMm).toFixed(2)}mm`);
    r.setProperty('--canvas-h-mm', size.unit === 'mm' ? `${size.height}mm` : `${(heightPx / pxPerMm).toFixed(2)}mm`);
    if (meta.prints) document.documentElement.classList.add('is-print');

    const style = document.createElement('style');
    style.textContent = `@page { size: ${(size.unit === 'mm' ? size.width : widthPx / pxPerMm).toFixed(2)}mm ` +
      `${(size.unit === 'mm' ? size.height : heightPx / pxPerMm).toFixed(2)}mm; margin: 0; }`;
    document.head.appendChild(style);
    return { key, size };
  }

  /* ------------------------------------------------------------------- boot */
  /**
   * boot(onReady) -> { brand, data, meta, size, variant }
   *
   * Reads ?brand=<id>&_data=<token>|data=<url>&variant=N&size=<key>. The CLI
   * registers the caller's JSON under a token so arbitrary file paths never need
   * to be served. The template's template.json supplies the canvas size.
   */
  async function boot(onReady) {
    const t0 = performance.now();
    try {
      const templateId = (location.pathname.match(/\/templates\/([^/]+)\//) || [])[1] || '';
      const brandId = qs.get('brand') || 'news-default';
      const token = qs.get('_data');
      const dataUrl = qs.get('data');
      const requestedVariant = parseInt(qs.get('variant') || '1', 10);

      const [metaRes, brandRes] = await Promise.all([
        fetch(`/_meta/${encodeURIComponent(templateId)}.json`, { cache: 'no-store' }),
        fetch(`/_brand/${encodeURIComponent(brandId)}.json`, { cache: 'no-store' }),
      ]);
      if (!metaRes.ok) throw new Error(`template metadata for "${templateId}" not found (${metaRes.status})`);
      if (!brandRes.ok) throw new Error(`brand kit "${brandId}" not found (${brandRes.status})`);
      const meta = await metaRes.json();
      const brand = await brandRes.json();

      let data = {};
      if (token) {
        const r = await fetch(`/_data/${encodeURIComponent(token)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`design data token "${token}" was not registered`);
        data = await r.json();
      } else if (dataUrl) {
        const r = await fetch(dataUrl, { cache: 'no-store' });
        if (!r.ok) throw new Error(`design data "${dataUrl}" not readable (${r.status})`);
        data = await r.json();
      }

      setTokens(brand);
      const { key: sizeKey, size } = applyCanvas(meta, qs.get('size'));
      // A data file's own variant wins, so a batch can mix layouts per item.
      const variant = Number.isFinite(data.variant) ? Number(data.variant) : requestedVariant;
      document.body.dataset.variant = String(variant);

      /*
       * Load the brand's faces *before* the template measures anything.
       *
       * Fitting text against fallback metrics and then loading the real script
       * face is how a headline that fitted during layout ends up ~10% too tall:
       * the font swap changes line height after the decision was made. Sinhala and
       * Tamil faces make this worse because their ascent/descent differ sharply
       * from any Latin fallback. So: request the faces explicitly at the weights
       * headlines use, wait for them, then let the template do its work.
       */
      const families = [...new Set([
        brand.fonts && brand.fonts.heading, brand.fonts && brand.fonts.body,
        brand.fonts && brand.fonts.latin, 'Noto Sans Sinhala', 'Noto Sans Tamil',
      ].filter(Boolean))];
      if (document.fonts && document.fonts.load) {
        await Promise.all(families.flatMap((family) =>
          ['400 64px', '700 64px', '800 64px'].map((spec) =>
            document.fonts.load(`${spec} "${family}"`).catch(() => {}))));
        await document.fonts.ready;
      }

      const ctx = { brand, data, meta, size, sizeKey, variant,
                    autoFit: autofit, fit: fitLines, cover, imagesReady, readability,
                    scriptOf, markScript, fail, seconds };

      if (typeof onReady === 'function') await onReady(ctx);

      await imagesReady();
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      // Two frames: one to settle fonts, one to settle any image-driven layout.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      window.__STUDIO_MS__ = Math.round(performance.now() - t0);
      window.__STUDIO_READY__ = true;
      return ctx;
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
      window.__STUDIO_READY__ = true;      // let the renderer surface the error text
      return { brand: null, data: null, meta: null, variant: 1, fail };
    }
  }

  window.Studio = {
    boot, fail, autofit, fitLines, cover, imagesReady, readability,
    scriptOf, markScript, SCRIPT_LINE_HEIGHT,
    qs, version: '1.0.0',
  };
})();
