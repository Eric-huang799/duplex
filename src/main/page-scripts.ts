/**
 * Scripts executed inside page context via CDP Runtime.evaluate.
 * Every script is a self-contained IIFE expression.
 *
 * The snapshot script builds a compact text DOM outline where meaningful
 * elements get document-scoped [eN] refs (or namespaced [a<actor>:eN] refs when
 * a multi-agent session asks for them). Three recent snapshots are retained;
 * identifiers never restart inside a document or alias across documents.
 *
 * The outline is followed by a machine-only trailer carrying each ref's
 * fingerprint. The main process strips the trailer (the model never sees it)
 * and stores the fingerprints in memory, so no DOM attribute or page global is
 * introduced for validation.
 */
import {
  FINGERPRINT_TEXT_LIMIT,
  SNAPSHOT_REF_MARKER
} from './ref-registry'

/** Same fingerprint routine is embedded in the snapshot script and the pre-action probe. */
function fingerprintHelperSource(): string {
  return `const __cobrowseFingerprint = (el) => {
  if (!el) return null;
  const normalize = (s) => (s == null ? '' : String(s)).replace(/\\s+/g, ' ').trim().slice(0, ${FINGERPRINT_TEXT_LIMIT});
  const readAttr = (name) => {
    try { return el.getAttribute ? (el.getAttribute(name) || '') : ''; } catch (e) { return ''; }
  };
  let rect = { left: 0, top: 0, x: 0, y: 0, width: 0, height: 0 };
  try { rect = el.getBoundingClientRect() || rect; } catch (e) {}
  const left = rect.left != null ? rect.left : (rect.x || 0);
  const top = rect.top != null ? rect.top : (rect.y || 0);
  const view = el.ownerDocument?.defaultView;
  return {
    tag: String(el.tagName || '').toLowerCase(),
    text: normalize(el.textContent),
    x: Math.round(left + (view?.scrollX || 0)),
    y: Math.round(top + (view?.scrollY || 0)),
    w: Math.round(rect.width || 0),
    h: Math.round(rect.height || 0),
    href: readAttr('href').slice(0, 160),
    type: readAttr('type').slice(0, 32)
  };
};`
}

export function buildSnapshotScript(actorTag?: string): string {
  const namespace = actorTag ? `a${actorTag}:` : ''
  return `(() => {
  const MAX_LINES = 400;
  const NAMESPACE = ${JSON.stringify(namespace)};
  const REFS_MARKER = ${JSON.stringify(SNAPSHOT_REF_MARKER)};
  ${fingerprintHelperSource()}
  const state = window.__cobrowse = window.__cobrowse || {};
  const refMap = state.refMap = state.refMap || new Map();
  const refMeta = state.refMeta = state.refMeta || new Map();
  const generations = state.generations = state.generations || [];
  if (!state.nextRef) state.nextRef = Math.floor(Math.random() * 1000000000) * 1000000 + 1;
  let nextRef = state.nextRef;
  const currentRefs = [];
  const refEntries = [];
  const lines = [];
  let truncated = false;
  let emittedCount = 0;

  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','META','LINK','HEAD','BR','WBR','SVG','svg']);
  const INTERACTIVE = new Set(['A','BUTTON','INPUT','SELECT','TEXTAREA','SUMMARY','DETAILS','LABEL','OPTION','IFRAME']);

  const clean = (s, max) => (s == null ? '' : String(s)).replace(/\\s+/g, ' ').trim().slice(0, max || 60);

  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const cs = el.ownerDocument.defaultView.getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
    } catch (e) { return false; }
  };

  const fmtTag = (el) => {
    const tag = el.tagName.toLowerCase();
    let s = tag;
    if (el.id) s += '#' + clean(el.id, 32);
    let cls = '';
    if (typeof el.className === 'string') cls = el.className;
    const parts = cls.split(/\\s+/).filter(Boolean);
    if (parts.length) {
      s += '.' + parts.slice(0, 2).map(c => c.slice(0, 24)).join('.');
      if (parts.length > 2) s += '+' + (parts.length - 2);
    }
    return s;
  };

  const directText = (el) => {
    let t = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) t += n.textContent;
    }
    return t;
  };

  const walk = (el, depth) => {
    if (truncated) return;
    const tag = el.tagName;
    if (!tag || SKIP.has(tag)) return;
    if (el.id === '__cobrowse_overlay_host') return;
    if (!isVisible(el)) return;

    const role = el.getAttribute('role');
    const ariaLabel = el.getAttribute('aria-label');
    const frameDocument = tag === 'IFRAME' ? el.contentDocument : null;
    const frameBody = frameDocument && frameDocument.defaultView?.origin === window.origin ? frameDocument.body : null;
    const editable = el.isContentEditable && !el.parentElement?.isContentEditable;
    const interactive = INTERACTIVE.has(tag) || !!role || editable;
    const hasId = !!el.id;
    const childEls = Array.from(el.children);
    const leaf = childEls.length === 0;
    const text = clean(leaf ? el.textContent : directText(el), 60);
    const meaningful = interactive || hasId || !!ariaLabel || text.length >= 2;

    let emitted = false;
    if (meaningful) {
      if (emittedCount >= MAX_LINES) { truncated = true; return; }
      const ref = 'e' + (nextRef++);
      refMap.set(ref, el);
      currentRefs.push(ref);
      refMeta.set(ref, { tag: el.tagName, text: clean(el.textContent, 160), href: el.getAttribute('href'), type: el.getAttribute('type') });
      refEntries.push({ ref: ref, fingerprint: __cobrowseFingerprint(el) });
      let line = '  '.repeat(depth) + '[' + NAMESPACE + ref + '] <' + fmtTag(el) + '>';
      if (tag === 'INPUT') {
        const it = (el.type || 'text').toLowerCase();
        line += ' type=' + it;
        if (it !== 'password' && el.value) line += ' value="' + clean(el.value, 60) + '"';
        if (el.placeholder) line += ' placeholder="' + clean(el.placeholder, 60) + '"';
      } else if (tag === 'TEXTAREA') {
        line += ' type=textarea';
        if (el.value) line += ' value="' + clean(el.value, 60) + '"';
        if (el.placeholder) line += ' placeholder="' + clean(el.placeholder, 60) + '"';
      } else if (tag === 'SELECT') {
        const sel = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
        if (sel) line += ' selected="' + clean(sel.textContent, 40) + '"';
      } else if (tag === 'A') {
        const href = el.getAttribute('href');
        if (href) line += ' href="' + clean(href, 120) + '"';
      } else if (tag === 'IFRAME') {
        line += ' src="' + clean(el.getAttribute('src'), 120) + '"';
        if (el.title) line += ' title=' + JSON.stringify(clean(el.title, 100));
        if (!frameBody) line += ' [frame contents unavailable]';
      }
      if (editable) line += ' contenteditable';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editable) {
        const root = el.getRootNode();
        const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
          .map(id => root.getElementById(id)?.textContent || '').join(' ');
        const nativeLabel = Array.from(el.labels || []).map(label => label.textContent).join(' ');
        const label = clean(labelledBy, 100) || clean(ariaLabel, 100) || clean(nativeLabel, 100);
        if (label) line += ' label=' + JSON.stringify(label);
        const group = clean(el.closest('fieldset')?.querySelector(':scope > legend')?.textContent, 100);
        if (group) line += ' group=' + JSON.stringify(group);
      }
      if (role) line += ' role=' + role;
      if (el.disabled) line += ' [disabled]';
      if (text) line += ' "' + text + '"';
      lines.push(line);
      emittedCount++;
      emitted = true;
    }

    // descend
    for (const c of childEls) {
      if (truncated) break;
      walk(c, emitted ? depth + 1 : depth);
    }
    if (!truncated && frameBody) walk(frameBody, depth + 1);
    // open shadow roots
    if (!truncated && el.shadowRoot) {
      for (const c of Array.from(el.shadowRoot.children)) {
        if (truncated) break;
        walk(c, depth + 1);
      }
    }
  };

  try {
    walk(document.body, 0);
  } catch (e) {
    lines.push('(outline error: ' + e.message + ')');
  }

  state.nextRef = nextRef;
  generations.push(currentRefs);
  while (generations.length > 3) {
    for (const ref of generations.shift()) { refMap.delete(ref); refMeta.delete(ref); }
  }

  const documentToken = document.documentElement.getAttribute
    ? document.documentElement.getAttribute('data-page-token') || 'unmarked'
    : 'unmarked';
  const header = [
    'url: ' + location.href,
    'title: ' + document.title,
    'document: ' + documentToken,
    'viewport: ' + innerWidth + 'x' + innerHeight + '  scrollY: ' + Math.round(scrollY) + ' / page: ' + Math.round(document.documentElement.scrollHeight),
    NAMESPACE
      ? 'refs: [' + NAMESPACE + 'eN] namespaced to this agent; use refs exactly as shown; latest three snapshots retained; refresh after page changes'
      : 'refs: [eN] document-scoped; latest three snapshots retained; refresh after page changes',
    '---'
  ].join('\\n');

  const footer = truncated ? '\\n--- (truncated at ' + MAX_LINES + ' lines; ' + currentRefs.length + ' refs emitted — use query/get_html for the rest)' : '';
  // Machine-only trailer: the main process strips it and stores the fingerprints
  // in memory; the model sees only the outline above. No page globals involved.
  const refsPayload = JSON.stringify({ documentToken: documentToken, refs: refEntries });

  return header + '\\n' + lines.join('\\n') + footer + REFS_MARKER + refsPayload;
})()`
}

/**
 * Read-only probe used just before a ref action: resolve the page-side element
 * again and return its current document token + fingerprint. The fingerprint
 * itself is compared in the main process (never stored in the page).
 */
export function buildRefProbeScript(baseRef: string): string {
  return `(() => {
  ${fingerprintHelperSource()}
  const ref = ${JSON.stringify(baseRef)};
  const state = window.__cobrowse;
  const el = (state && state.refMap && state.refMap.get(ref)) || null;
  if (!el) return { error: 'not-found' };
  if (!el.isConnected) return { error: 'detached' };
  let owner = el.ownerDocument;
  while (owner !== document) {
    const view = owner.defaultView;
    const host = view?.frameElement;
    if (!host?.isConnected || host.contentDocument !== owner || view.origin !== window.origin) return { error: 'detached' };
    owner = host.ownerDocument;
  }
  const documentToken = document.documentElement.getAttribute
    ? document.documentElement.getAttribute('data-page-token') || 'unmarked'
    : 'unmarked';
  return { documentToken: documentToken, fingerprint: __cobrowseFingerprint(el) };
})()`
}

export function buildResolveScript(target: string): string {
  const t = JSON.stringify(target)
  return `(() => {
  const target = ${t};
  let el = null;
  if (/^e\\d+$/.test(target)) {
    el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(target)) || null;
    if (!el) return { error: 'ref ' + target + ' not found (page may have changed; call snapshot again)' };
  } else {
    try { el = document.querySelector(target); } catch (e) { return { error: 'invalid CSS selector: ' + target }; }
    if (!el) return { error: 'no element matches selector: ' + target };
  }
  if (!el.isConnected) return { error: 'element is detached (page changed); call snapshot again' };
  try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const visible = r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const x = Math.min(Math.max(cx, 1), innerWidth - 2);
  const y = Math.min(Math.max(cy, 1), innerHeight - 2);
  const clamped = x !== cx || y !== cy;
  return {
    ok: true,
    x: x, y: y,
    clamped: clamped || undefined,
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    visible: visible,
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
    value: (el.value != null ? String(el.value) : undefined)
  };
})()`
}

export function buildFocusScript(target: string, clear: boolean): string {
  const t = JSON.stringify(target)
  return `(() => {
  const target = ${t};
  let el = null;
  if (/^e\\d+$/.test(target)) {
    el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(target)) || null;
    if (!el) return { error: 'ref ' + target + ' not found; call snapshot again' };
  } else {
    try { el = document.querySelector(target); } catch (e) { return { error: 'invalid selector: ' + target }; }
    if (!el) return { error: 'no element matches selector: ' + target };
  }
  if (!el.isConnected) return { error: 'element is detached; call snapshot again' };
  try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
  try { el.focus({ preventScroll: true }); } catch (e) {}
  const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const editable = el.isContentEditable;
  if (${clear ? 'true' : 'false'}) {
    if (isField) { try { el.select(); } catch (e) {} }
    else if (editable) { try { document.execCommand('selectAll', false, undefined); } catch (e) {} }
  }
  const r = el.getBoundingClientRect();
  const label = (el.textContent || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  return {
    ok: true,
    field: isField,
    editable: editable,
    tag: el.tagName.toLowerCase(),
    text: label.slice(0, 40),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2)
  };
})()`
}

export function buildReadValueScript(target: string): string {
  const t = JSON.stringify(target)
  return `(() => {
  const target = ${t};
  let el = null;
  if (/^e\\d+$/.test(target)) {
    el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(target)) || null;
  } else {
    try { el = document.querySelector(target); } catch (e) {}
  }
  if (!el) return { error: 'element not found' };
  const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const val = isField ? String(el.value) : (el.isContentEditable ? String(el.textContent) : '');
  return { value: val.slice(0, 200), length: val.length };
})()`
}

/** Scroll a selector into view (or report current scroll when selector is null). */
export function buildScrollScript(selector: string | null, dy: number, dx = 0): string {
  const sel = JSON.stringify(selector)
  return `(() => {
  const sel = ${sel};
  if (sel) {
    let el = null;
    if (/^e\\d+$/.test(sel)) {
      el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(sel)) || null;
    } else {
      try { el = document.querySelector(sel); } catch (e) {}
    }
    if (!el) return { error: 'element not found: ' + sel };
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
  } else {
    window.scrollBy(${dx}, ${dy});
  }
  return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY), pageHeight: Math.round(document.documentElement.scrollHeight), viewportHeight: innerHeight };
})()`
}

/** Resolve BOTH drag endpoints after all scrolling; coordinates stay consistent. */
export function buildDragResolveScript(from: string, to: string): string {
  const f = JSON.stringify(from)
  const t = JSON.stringify(to)
  return `(() => {
  const resolveEl = (target) => {
    if (/^e\\d+$/.test(target)) {
      return (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(target)) || null;
    }
    try { return document.querySelector(target); } catch (e) { return null; }
  };
  const fromEl = resolveEl(${f});
  if (!fromEl) return { error: 'from element not found: ' + ${f} };
  const toEl = resolveEl(${t});
  if (!toEl) return { error: 'to element not found: ' + ${t} };
  try { fromEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
  try { toEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
  const fr = fromEl.getBoundingClientRect();
  const tr = toEl.getBoundingClientRect();
  const cx = (r) => Math.min(Math.max(r.x + r.width / 2, 1), innerWidth - 2);
  const cy = (r) => Math.min(Math.max(r.y + r.height / 2, 1), innerHeight - 2);
  const rectOf = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
  const fromVisible = fr.width > 0 && fr.height > 0 && fr.bottom > 0 && fr.top < innerHeight && fr.right > 0 && fr.left < innerWidth;
  return {
    from: { x: cx(fr), y: cy(fr), rect: rectOf(fr), visible: fromVisible, tag: fromEl.tagName.toLowerCase(), text: (fromEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40) },
    to: { x: cx(tr), y: cy(tr), rect: rectOf(tr), tag: toEl.tagName.toLowerCase(), text: (toEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40) }
  };
})()`
}

/** Select an option in a native <select> by visible text or value. */
export function buildSelectScript(target: string, option: string): string {
  const t = JSON.stringify(target)
  const o = JSON.stringify(option)
  return `(() => {
  const target = ${t};
  const wanted = ${o};
  let el = null;
  if (/^e\\d+$/.test(target)) {
    el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(target)) || null;
  } else {
    try { el = document.querySelector(target); } catch (e) { return { error: 'invalid selector: ' + target }; }
  }
  if (!el) return { error: 'element not found: ' + target };
  if (el.tagName !== 'SELECT') {
    return { error: 'target is not a native <select> (tag=' + el.tagName + '); for custom dropdowns, click the trigger then click the option element' };
  }
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const w = norm(wanted);
  const opts = Array.from(el.options);
  const opt = opts.find(x => norm(x.textContent) === w)
    || opts.find(x => norm(x.value) === w)
    || opts.find(x => norm(x.textContent).includes(w))
    || opts.find(x => norm(x.value).includes(w));
  if (!opt) {
    return { error: 'no option matches "' + wanted + '"', options: opts.slice(0, 15).map(x => (x.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40)) };
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(el, opt.value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return {
    ok: true,
    selected: { text: (opt.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60), value: opt.value.slice(0, 60), index: opt.index },
    valueNow: el.value.slice(0, 60)
  };
})()`
}

export function buildQueryScript(selector: string, limit: number): string {
  const sel = JSON.stringify(selector)
  return `(() => {
  const sel = ${sel};
  let els = [];
  try { els = Array.from(document.querySelectorAll(sel)); } catch (e) { return { error: 'invalid selector: ' + sel }; }
  const total = els.length;
  const out = els.slice(0, ${limit}).map(el => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    let cls = [];
    if (typeof el.className === 'string') cls = el.className.split(/\\s+/).filter(Boolean).slice(0, 3);
    const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    const isPassword = el instanceof HTMLInputElement && el.type === 'password';
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: cls.length ? cls : undefined,
      role: el.getAttribute('role') || undefined,
      text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) || undefined,
      href: el.getAttribute && el.getAttribute('href') || undefined,
      src: el.getAttribute && el.getAttribute('src') || undefined,
      value: isPassword ? (el.value ? '[redacted ' + String(el.value).length + ' chars]' : '') : isField ? String(el.value).slice(0, 80) : undefined,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
    };
  });
  return { total: total, returned: out.length, elements: out };
})()`
}

function buildCleanBodyHtmlScript(): string {
  return `(() => {
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll('script,style,noscript,template,link,meta,svg').forEach(n => {
    if (n.tagName && n.tagName.toLowerCase() === 'svg') { n.replaceWith('[svg]'); } else { n.remove(); }
  });
  clone.querySelectorAll('*').forEach(n => {
    n.removeAttribute('style');
    Array.from(n.attributes || []).forEach(a => {
      if (a.name.startsWith('on')) n.removeAttribute(a.name);
    });
  });
  return clone.innerHTML.replace(/<!--[\\s\\S]*?-->/g, '').replace(/\\n{3,}/g, '\\n\\n');
})()`
}

function buildOuterHtmlScript(selector: string): string {
  const sel = JSON.stringify(selector)
  return `(() => {
  const sel = ${sel};
  let el = null;
  if (/^e\\d+$/.test(sel)) {
    el = (window.__cobrowse && window.__cobrowse.refMap && window.__cobrowse.refMap.get(sel)) || null;
  } else {
    try { el = document.querySelector(sel); } catch (e) { return { error: 'invalid selector: ' + sel }; }
  }
  if (!el) return { error: 'element not found: ' + sel };
  return { html: el.outerHTML };
})()`
}

/** Return only the requested slice across the page-to-main boundary. */
export function buildHtmlSliceScript(selector: string | undefined, offset: number, limit: number): string {
  const source = selector ? buildOuterHtmlScript(selector) : buildCleanBodyHtmlScript()
  return `(() => {
    const result = ${source};
    if (result?.error) return result;
    const html = typeof result === 'string' ? result : result.html;
    const total = html.length;
    const isLowSurrogate = (at) => {
      const unit = html.charCodeAt(at);
      return unit >= 0xdc00 && unit <= 0xdfff;
    };
    let start = Math.min(${offset}, total);
    if (start > 0 && isLowSurrogate(start)) start--;
    let end = Math.min(start + ${limit}, total);
    if (isLowSurrogate(end)) end--;
    return { html: html.slice(start, end), total, ...(end < total ? { nextOffset: end } : {}) };
  })()`
}

export interface AnnotatePoint {
  x: number
  y: number
  tag: string
}

/**
 * Sample the DOM inside a viewport rect (grid hit-testing) and return
 * structured, text-based annotation data — usable by non-vision models.
 * The annotation overlay host is temporarily made click-transparent so it
 * never shadows real page elements during sampling.
 */
export function buildAnnotateScript(
  rect: { x: number; y: number; w: number; h: number },
  points?: AnnotatePoint[]
): string {
  const rectJson = JSON.stringify(rect)
  const pointsJson = JSON.stringify(points ?? [])
  return `(() => {
  const rect = ${rectJson};
  const extraPoints = ${pointsJson};
  const HOST_ID = '__cobrowse_overlay_host';

  const clean = (s, max) => (s == null ? '' : String(s)).replace(/\\s+/g, ' ').trim().slice(0, max || 80);

  const buildSelector = (el) => {
    if (!el || el === document.body) return 'body';
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && parts.length < 5) {
      let part = cur.tagName.toLowerCase();
      let cls = '';
      if (typeof cur.className === 'string') cls = cur.className;
      const clsParts = cls.split(/\\s+/).filter(Boolean).slice(0, 2);
      if (clsParts.length) part += '.' + clsParts.map((c) => CSS.escape(c)).join('.');
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) part += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      if (cur !== el && cur.id) { parts[0] = '#' + CSS.escape(cur.id); break; }
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  // Climb out of shadow trees through their host (Node.contains cannot see
  // across a shadow boundary on its own).
  const parentOf = (node) => {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  };

  const containsComposed = (ancestor, node) => {
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = parentOf(cur);
    }
    return false;
  };

  const lca = (els) => {
    if (!els.length) return null;
    let cur = els[0];
    for (const el of els.slice(1)) {
      while (cur && !containsComposed(cur, el)) cur = parentOf(cur);
      if (!cur) return null;
    }
    return cur;
  };

  const describe = (el, hits) => {
    const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    const role = el.getAttribute('role');
    const interactive = ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'DETAILS', 'LABEL', 'OPTION'].indexOf(el.tagName) >= 0 || !!role;
    let cls = [];
    if (typeof el.className === 'string') cls = el.className.split(/\\s+/).filter(Boolean).slice(0, 3);
    const value = isField && (el.type || '').toLowerCase() !== 'password' ? clean(el.value, 60) : '';
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: cls.length ? cls : undefined,
      role: role || undefined,
      text: clean(el.textContent, 90) || undefined,
      href: el.getAttribute('href') || undefined,
      placeholder: isField ? el.getAttribute('placeholder') || undefined : undefined,
      value: value || undefined,
      interactive: interactive,
      hits: hits,
      selector: buildSelector(el)
    };
  };

  // document.elementsFromPoint only exposes shadow hosts; descend through open
  // shadow roots (<= 8 levels) to take the innermost real element at the point.
  const deepestAt = (x, y, seed) => {
    let el = seed || null;
    if (!el) {
      try {
        const list = document.elementsFromPoint(x, y);
        for (const cand of list) {
          if (!cand || cand.id === HOST_ID || cand === document.documentElement) continue;
          el = cand;
          break;
        }
      } catch (e) { el = null; }
    }
    let depth = 0;
    while (el && el.shadowRoot && depth < 8) {
      let inner = null;
      try { inner = el.shadowRoot.elementFromPoint(x, y); } catch (e) { inner = null; }
      if (!inner || inner === el || inner.id === HOST_ID) break;
      el = inner;
      depth++;
    }
    return el;
  };

  const host = document.getElementById(HOST_ID);
  const prevPE = host ? host.style.pointerEvents : null;
  if (host) host.style.pointerEvents = 'none';
  try {
    // Denser grid for large boxes: area > 50000px² allows up to 20 cells per axis.
    const dense = rect.w * rect.h > 50000;
    const maxCells = dense ? 20 : 12;
    const cols = Math.max(3, Math.min(maxCells, Math.round(rect.w / 50)));
    const rows = Math.max(3, Math.min(maxCells, Math.round(rect.h / 50)));
    const hits = new Map();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = rect.x + (rect.w * (c + 0.5)) / cols;
        const y = rect.y + (rect.h * (r + 0.5)) / rows;
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
        const els = document.elementsFromPoint(x, y);
        for (const raw of els) {
          if (!raw || raw.id === HOST_ID || raw === document.documentElement) continue;
          const el = deepestAt(x, y, raw);
          if (!el || el.id === HOST_ID) continue;
          hits.set(el, (hits.get(el) || 0) + 1);
        }
      }
    }

    const alive = (el) => {
      try {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      } catch (e) { return false; }
    };

    const aliveList = Array.from(hits.entries()).filter(function (pair) { return alive(pair[0]); });
    aliveList.sort(function (a, b) { return b[1] - a[1]; });
    const elementCount = aliveList.length;
    const truncated = elementCount > 80;
    const list = aliveList.slice(0, 80);

    const elements = list.slice(0, 40).map(function (pair) { return describe(pair[0], pair[1]); });
    const primary = elements.slice().sort(function (a, b) {
      return ((b.interactive ? 2 : 0) + b.hits) - ((a.interactive ? 2 : 0) + a.hits);
    }).slice(0, 12);

    const anchorEls = list.map(function (pair) { return pair[0]; }).filter(function (el) { return el !== document.body; });
    const anchorNode = lca(anchorEls);

    const textEls = list.map(function (pair) { return pair[0]; }).sort(function (a, b) {
      return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });
    const seen = new Set();
    const textParts = [];
    let total = 0;
    for (const el of textEls) {
      let t = '';
      for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent;
      t = clean(t, 200);
      if (t.length >= 2 && !seen.has(t)) {
        seen.add(t);
        textParts.push(t);
        total += t.length + 1;
        if (total > 2000) break;
      }
    }

    const pointInfos = extraPoints.map(function (p) {
      let el = null;
      try { el = deepestAt(p.x, p.y); } catch (e) { el = null; }
      return { tag: p.tag, el: el ? describe(el, 1) : null };
    });

    return {
      url: location.href,
      title: document.title,
      scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
      viewport: { w: innerWidth, h: innerHeight },
      elements: elements,
      primary: primary,
      anchor: anchorNode
        ? { selector: buildSelector(anchorNode), tag: anchorNode.tagName.toLowerCase(), text: clean(anchorNode.textContent, 120) || undefined }
        : null,
      text: textParts.join(' ').slice(0, 2000),
      points: pointInfos,
      elementCount: elementCount,
      truncated: truncated || undefined
    };
  } finally {
    if (host) host.style.pointerEvents = prevPE == null ? 'none' : prevPE;
  }
})()`
}
