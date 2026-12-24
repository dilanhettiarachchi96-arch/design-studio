/* ==========================================================================
   Shared renderer for the news card family (news-og / news-square / news-story).

   Loaded by each template after studio.js. Turns design data into the DOM, then
   runs the quality passes that make the card publishable:

     1. pick the right language variant of every text field (si / en / ta)
     2. fit the headline to its box instead of letting it overflow
     3. set the photo focal point so faces stay in frame
     4. measure contrast where the headline sits and raise the overlay until
        the text is readable — but never darken a card that didn't need it
   ========================================================================== */
(function () {
  'use strict';

  const LOCALE = { si: 'si-LK', ta: 'ta-LK', en: 'en-GB' };

  /** Localised field -> the string for the requested language. */
  function pick(field, lang) {
    if (field == null) return '';
    if (typeof field === 'string') return field;
    if (typeof field === 'object') {
      const order = lang ? [lang] : ['si', 'ta', 'en'];
      for (const key of [...order, 'si', 'ta', 'en']) {
        if (typeof field[key] === 'string' && field[key].trim()) return field[key];
      }
    }
    return '';
  }

  /** Titles may carry simple markup (e.g. <mark>); plain text gets script spans. */
  function rich(text) {
    if (!text) return '';
    return /<[a-z][^>]*>/i.test(text) ? text : window.Studio.markScript(text);
  }

  function formatDate(value, lang) {
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value);
    try {
      return new Intl.DateTimeFormat(LOCALE[lang] || 'en-GB',
        { year: 'numeric', month: 'short', day: 'numeric' }).format(parsed);
    } catch {
      return String(value);
    }
  }

  /** A readable page/slug label from a URL or path. */
  function prettyUrl(value) {
    if (!value) return '';
    try {
      const u = new URL(value);
      return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
    } catch {
      return String(value).replace(/^https?:\/\//, '');
    }
  }

  window.NewsCard = {
    /**
     * render(ctx) — one card.
     * ctx comes from Studio.boot(): { brand, data, meta, size, sizeKey, variant }
     */
    async render(ctx) {
      const { brand, data, sizeKey, variant } = ctx;
      const canvas = document.getElementById('canvas');
      const lang = typeof data.lang === 'string' && LOCALE[data.lang] ? data.lang : null;
      canvas.dataset.variant = String(variant);

      /* --- language of each field (title may be si while the excerpt is en) -- */
      const title = pick(data.title, lang);
      const kicker = pick(data.kicker, lang);
      const excerpt = pick(data.excerpt, lang);
      const category = pick(data.category, lang);
      const titleLang = window.Studio.scriptOf(title);
      const kickerLang = window.Studio.scriptOf(kicker);
      const excerptLang = window.Studio.scriptOf(excerpt);

      /* --- brand lockup: mark + wordmark, or a supplied lockup file ---------- */
      const lock = document.querySelector('.brandlock');
      const markBox = lock.querySelector('.mark');
      const siteEl = lock.querySelector('.site');
      const onDark = variant !== 2 && variant !== 3;
      const logoFile = onDark && brand.logoLight ? brand.logoLight : brand.logo;
      markBox.innerHTML = `<img src="/brands/${brand.id}/${logoFile}" alt="">`;
      canvas.classList.toggle('lockup', brand.logoMode === 'lockup');
      const siteName = data.site || brand.displayName;
      siteEl.innerHTML = window.Studio.markScript(siteName);
      if (!data.hideTagline && brand.tagline) {
        const tag = document.createElement('span');
        tag.className = 'tagline';
        tag.innerHTML = window.Studio.markScript(brand.tagline);
        siteEl.appendChild(tag);
      }

      /* --- photo + focal point ---------------------------------------------- */
      const img = document.getElementById('photo');
      if (data.image) {
        img.src = data.image;
        img.alt = '';
        window.Studio.cover(img, { focal: data.imageFocal || [0.5, 0.45] });
      } else {
        // No usable photo: a typographic card in brand colours, with the style
        // chosen from the article id so the same article always looks the same.
        canvas.classList.add('no-photo');
        canvas.dataset.fallback = String(data.fallback || 1);
        img.remove();
      }

      /* --- text ------------------------------------------------------------- */
      const chip = document.getElementById('chip');
      if (category) { chip.textContent = category; chip.hidden = false; } else chip.remove();

      const kickerEl = document.getElementById('kicker');
      if (kicker) {
        kickerEl.innerHTML = rich(kicker);
        kickerEl.classList.add(kickerLang);
        kickerEl.hidden = false;
      } else kickerEl.remove();

      const headline = document.getElementById('headline');
      headline.innerHTML = rich(title || 'Untitled');
      headline.classList.add(titleLang);

      const excerptEl = document.getElementById('excerpt');
      if (excerpt && sizeKey !== 'og') {
        excerptEl.innerHTML = rich(excerpt);
        excerptEl.classList.add(excerptLang);
        excerptEl.classList.add(sizeKey === 'story' ? 'clamp-4' : 'clamp-3');
      } else excerptEl.remove();

      const dateEl = document.getElementById('date');
      const dateText = formatDate(data.date, titleLang === 'en' ? 'en' : titleLang);
      dateEl.textContent = dateText || prettyUrl(data.url) || brand.contact?.website || '';
      if (!dateEl.textContent) dateEl.parentElement?.remove();

      const creditEl = document.getElementById('credit');
      creditEl.textContent = data.credit ? `© ${data.credit}` : (data.url ? prettyUrl(data.url) : '');
      if (!creditEl.textContent) creditEl.remove();

      /* --- headline fit ------------------------------------------------------ */
      /*
       * Space is budgeted *before* measuring. The stack sits in the flexible grid
       * row, so if its contents are too tall they grow upward over the masthead —
       * which is how a long Sinhala headline ends up on top of the logo. Here we
       * compute the row's real height, subtract the other elements, and give the
       * headline exactly that box to fit into. If even the smallest size cannot
       * fit, supporting text is dropped in priority order (excerpt, then kicker)
       * rather than letting anything collide.
       */
      const content = document.querySelector('.content');
      const stack = document.querySelector('.stack');
      const topbar = document.querySelector('.topbar');
      const metabar = document.querySelector('.metabar');
      const rowGap = parseFloat(getComputedStyle(content).rowGap) || 0;
      const stackGap = parseFloat(getComputedStyle(stack).rowGap) || 0;

      const cs = getComputedStyle(document.body);
      const max = parseFloat(cs.getPropertyValue('--h1')) || 60;
      const min = parseFloat(cs.getPropertyValue('--h1-min')) || 28;
      const lineHeight = titleLang === 'si' ? 1.30 : titleLang === 'ta' ? 1.28 : 1.08;

      const budgetForHeadline = () => {
        // Variant 3 is a stack of bands (masthead / photo strip / headline band),
        // so its headline budget is a share of the canvas rather than the flexible
        // row height used by the photo-backed variants.
        if (variant === 3) {
          return Math.max(0, Math.floor(content.clientHeight * (sizeKey === 'story' ? 0.5 : 0.58)));
        }
        const chrome = topbar.offsetHeight + (metabar ? metabar.offsetHeight : 0) + rowGap * 2;
        // The stack's own padding matters: the split-panel layout reserves the
        // lower part of the canvas for the photo with a large bottom padding, and
        // ignoring it let the headline run off the bottom edge.
        const stackStyle = getComputedStyle(stack);
        const stackPad = (parseFloat(stackStyle.paddingTop) || 0) + (parseFloat(stackStyle.paddingBottom) || 0);
        const items = [...stack.children].filter((el) => el !== headline);
        const others = items.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0)
          + stackGap * Math.max(0, stack.children.length - 1);
        return Math.max(0, Math.floor(content.clientHeight - chrome - stackPad - others - 6));
      };

      const measureAt = (size, boxHeight) => {
        headline.dataset.fitHeight = String(boxHeight);
        headline.style.fontSize = `${size}px`;
        headline.style.lineHeight = String(lineHeight);
        return { h: headline.scrollHeight, fits: headline.scrollHeight <= boxHeight + 1 };
      };

      let dropped = [];
      const tryFit = () => {
        const box = budgetForHeadline();
        if (box < 30) return { size: min, fits: false, box };
        headline.dataset.fitHeight = String(box);
        const size = window.Studio.autofit(headline, { max, min, lineHeight });
        return { size, fits: headline.scrollHeight <= box + 1, box };
      };

      // Priority: the headline survives; the excerpt goes first, then the kicker.
      let fit = tryFit();
      if (!fit.fits && excerptEl && excerptEl.parentElement && sizeKey !== 'story') {
        excerptEl.dataset.dropped = '1';
        excerptEl.remove();
        dropped.push('excerpt');
        fit = tryFit();
      }
      if (!fit.fits && kickerEl && kickerEl.parentElement && variant !== 3) {
        kickerEl.dataset.dropped = '1';
        kickerEl.remove();
        dropped.push('kicker');
        fit = tryFit();
      }
      if (!fit.fits) {
        // Last resort: clamp the block so type never overlaps the masthead.
        headline.classList.add(sizeKey === 'story' ? 'clamp-6' : 'clamp-4');
        headline.style.maxHeight = `${fit.box}px`;
      }
      if (dropped.length) canvas.dataset.dropped = dropped.join(',');

      headline.dataset.fittedSize = String(Math.round(fit.size));
      headline.dataset.fitBox = String(fit.box);

      /* --- readability pass -------------------------------------------------- */
      // Only the variants that place type directly on the photo need this.
      if (data.image && (variant === 1 || variant === 4 || variant === 5)) {
        const probe = window.Studio.readability(stack, '#ffffff', {
          image: img, focal: data.imageFocal || [0.5, 0.45], wantRatio: 4.5, pad: 6,
        });
        // The variant's own gradient sets the floor; the measurement raises it.
        const base = { 1: 0.86, 4: 0.9, 5: 0.9 }[variant] || 0.86;
        const alpha = Math.max(base * 0.7, Math.min(1, base + (probe.alpha || 0) * 0.22));
        document.querySelector('.overlay').style.setProperty('--ov-alpha', String(alpha.toFixed(2)));
        canvas.dataset.readability = `${probe.ratio} (alpha ${probe.alpha}, bright ${probe.bright})`;
      }

      /* --- keep the sidebar/accent bars in brand colour even on odd kits ----- */
      canvas.style.setProperty('--ov-alpha', getComputedStyle(document.querySelector('.overlay'))
        .getPropertyValue('--ov-alpha') || '1');
    },
  };
})();
