import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { makeBook } from 'foliate-js/view.js';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extension } from './storage.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./assets/pdf.worker.mjs', document.baseURI).href;
const PAGE_THEME = {
  light:['#ffffff','#1f1f24','#835000','#f7d89f'],
  sepia:['#f4ecd8','#3b2e1e','#834b00','#efd49e'],
  dark:['#202124','#d8d8df','#ffc264','#5c411f'],
  black:['#000000','#b8b8c0','#ffc264','#523715'],
};
const nightTheme = theme => theme === 'dark' || theme === 'black';

function applyExternalLinkBehavior(doc) {
  doc.addEventListener('click', event => {
    const link = event.target.closest?.('a');
    if (!link) return;
    const href = link.getAttribute('href') ?? '';
    if (/^(https?:|mailto:|\/\/)/i.test(href)) event.preventDefault();
  });
}
// Foliate leaves frame scripting available for WebKit's reader events. Only
// hand its frames passive book documents, including for books received over Wi-Fi.
function protectChapter(section) {
  const load = section.load.bind(section);
  let safeURL;
  return {
    ...section,
    async load() {
      if (safeURL) return safeURL;
      const original = await load();
      if (!original || !original.startsWith('blob:')) return original;
      const blob = await (await fetch(original)).blob();
      const type = blob.type.split(';')[0] || 'text/html';
      if (!['text/html','application/xhtml+xml','image/svg+xml','application/xml','text/xml'].includes(type)) return original;
      const document = new DOMParser().parseFromString(await blob.text(), type);
      const blocked = new Set(['script','iframe','frame','object','embed','applet','form','base','foreignobject','animate','animatemotion','animatetransform','set']);
      for (const el of document.querySelectorAll('*')) {
        if (blocked.has(el.localName.toLowerCase()) || el.localName === 'meta' && el.hasAttribute('http-equiv')) {
          el.remove();
          continue;
        }
        for (const attribute of Array.from(el.attributes)) {
          const value = attribute.value.replace(/[\x00-\x20]/g,'');
          if (/^on/i.test(attribute.localName) || /^javascript:/i.test(value)) el.removeAttributeNode(attribute);
        }
      }
      const head = document.querySelector('head');
      if (head) {
        const policy = document.createElementNS(head.namespaceURI,'meta');
        policy.setAttribute('http-equiv','Content-Security-Policy');
        policy.setAttribute('content',"default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob: data:");
        head.prepend(policy);
      }
      const clean = type === 'text/html' ? '<!doctype html>'+document.documentElement.outerHTML : new XMLSerializer().serializeToString(document);
      safeURL = URL.createObjectURL(new Blob([clean],{type}));
      return safeURL;
    },
    unload() {
      if (safeURL) URL.revokeObjectURL(safeURL);
      safeURL = null;
      section.unload?.();
    },
  };
}
const safeMarkup = html => DOMPurify.sanitize(html, {FORBID_TAGS:['img','video','audio','iframe','form','style','link','meta'],FORBID_ATTR:['style']});

function plainChapters(text, ext) {
  if (ext === 'html' || ext === 'htm') return [safeMarkup(text)];
  if (ext === 'md') return [safeMarkup(marked.parse(text))];
  const html = document.createElement('div');
  const pages = [];
  for (const block of text.replace(/\r\n?/g,'\n').split(/\n\n+/).flatMap(line => line.match(/[\s\S]{1,12000}/gu) ?? [])) {
    if (html.textContent.length + block.length > 28000 && html.childElementCount) {
      pages.push(html.innerHTML);
      html.replaceChildren();
    }
    const p = document.createElement('p');
    p.textContent = block;
    p.style.whiteSpace = 'pre-line';
    html.append(p);
  }
  return [...pages, html.innerHTML];
}

function enableEpubSwipe(view, canTurnPage, turnPage) {
  let start;
  const documents = new WeakSet();
  const options = {capture:true, passive:false};
  const isSelecting = surface => {
    const selection = (surface.ownerDocument ?? surface).getSelection();
    return selection && !selection.isCollapsed;
  };
  const activeTouch = event => {
    if (!start || start.surface !== event.currentTarget) return;
    return Array.from(event.changedTouches).find(touch=>touch.identifier === start.id);
  };
  const bind = surface => {
    // Foliate also listens in the chapter. Use capture so only one handler
    // sees the gesture and the result doesn't depend on the last move's speed.
    surface.addEventListener('touchstart', event => {
      event.stopImmediatePropagation();
      const touch = event.touches[0];
      start = event.touches.length === 1 && canTurnPage() && !isSelecting(surface)
        ? {id:touch.identifier, x:touch.clientX, y:touch.clientY, surface}
        : null;
    }, options);
    surface.addEventListener('touchmove', event => {
      event.stopImmediatePropagation();
      if (event.touches.length !== 1 || !canTurnPage() || isSelecting(surface)) {
        start = null;
        return;
      }
      const touch = activeTouch(event);
      if (!touch) return;
      const dx = Math.abs(touch.clientX - start.x);
      const dy = Math.abs(touch.clientY - start.y);
      if (dx >= 12 && dx > dy * 1.25 && event.cancelable) event.preventDefault();
    }, options);
    surface.addEventListener('touchend', event => {
      event.stopImmediatePropagation();
      const touch = activeTouch(event);
      const origin = start;
      start = null;
      if (!touch || event.touches.length || !canTurnPage() || isSelecting(surface)) return;
      const dx = touch.clientX - origin.x;
      const dy = Math.abs(touch.clientY - origin.y);
      const threshold = Math.max(42, Math.min(65, view.clientWidth * .13));
      if (Math.abs(dx) < threshold || Math.abs(dx) <= dy * 1.25) return;
      if (event.cancelable) event.preventDefault();
      const forward = view.book.dir === 'rtl' ? dx > 0 : dx < 0;
      void turnPage(forward ? 1 : -1);
    }, options);
    surface.addEventListener('touchcancel', () => { start = null; }, options);
  };
  bind(view);
  view.addEventListener('load', ({detail:{doc}}) => {
    if (documents.has(doc)) return;
    documents.add(doc);
    bind(doc);
  });
}

export async function createReader(file, paper, progress, onChange, onSwipe) {
  const ext = extension(file.name);
  const state = { index:0, total:1, cfi:null, ratio:0, label:'', settings:{}, getBlocks:() => [] };
  let view, pdf, chapters, controller, rendering, observer;
  let closed = false;
  let turning = false;
  const notify = () => { if (!closed) onChange({index:state.index, cfi:state.cfi, ratio:state.ratio, label:state.label}); };
  async function show(index, ratio = 0) {
    if (closed || index < 0 || index >= state.total) return false;
    if (view) { await view.goTo(index); return !closed; }
    state.index = index;
    state.ratio = ratio;
    state.label = (pdf ? 'Trang ' : 'Chương ') + (index + 1);
    if (pdf) {
      rendering?.cancel();
      const version = (state.renderVersion ?? 0) + 1;
      state.renderVersion = version;
      const page = await pdf.getPage(index + 1);
      if (closed || version !== state.renderVersion) return false;
      const box = document.createElement('div');
      box.className = 'pdf-page';
      const canvas = document.createElement('canvas');
      box.append(canvas);
      const bounds = page.getViewport({scale:1});
      const scale = Math.max(.2, (paper.clientWidth - 20) / bounds.width) * (Number(state.settings.zoom) || 1);
      const viewport = page.getViewport({scale});
      const pixelRatio = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.floor(viewport.width * pixelRatio);
      canvas.height = Math.floor(viewport.height * pixelRatio);
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      canvas.style.filter = nightTheme(state.settings.theme) ? 'invert(0.9) hue-rotate(180deg)' : '';
      paper.replaceChildren(box);
      rendering = page.render({canvasContext:canvas.getContext('2d'), viewport, transform:[pixelRatio,0,0,pixelRatio,0,0]});
      try { await rendering.promise; } catch (error) { if (error.name === 'RenderingCancelledException') return false; throw error; }
      if (closed || version !== state.renderVersion) return false;
      state.getBlocks = async () => {
        const content = await page.getTextContent();
        const lines = [];
        let line = '';
        for (const item of content.items) {
          line += (line ? ' ' : '') + (item.str ?? '');
          if (item.hasEOL) { if(line.trim()) lines.push({text:line.trim()}); line = ''; }
        }
        if (line.trim()) lines.push({text:line.trim()});
        return lines;
      };
    } else {
      const article = document.createElement('article');
      article.id = 'plain';
      article.innerHTML = chapters[index];
      article.style.fontFamily = state.settings.serif === false ? 'system-ui,sans-serif' : 'Georgia,serif';
      applyExternalLinkBehavior(article);
      paper.replaceChildren(article);
      state.getBlocks = () => collect(article);
    }
    paper.scrollTop = Math.max(0, paper.scrollHeight - paper.clientHeight) * ratio;
    notify();
    return true;
  }
  function collect(root) {
    if (!root) return [];
    const blocks = Array.from(root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dt,dd'))
      .filter(el => !el.querySelector('p,li,blockquote,pre,dt,dd') && el.textContent.trim());
    if (!blocks.length && root.textContent.trim()) blocks.push(root);
    const frame = root.ownerDocument.defaultView;
    const visible = blocks.findIndex(el => el.getBoundingClientRect().bottom > 4 && el.getBoundingClientRect().top < (frame?.innerHeight ?? innerHeight));
    const chosen = visible > 0 ? blocks.slice(visible) : blocks;
    return chosen.map(el => ({text:el.textContent.replace(/\s+/g,' ').trim(), el}));
  }
  controller = {
    state,
    show,
    toc: [],
    async step(amount) {
      if (closed || turning) return false;
      if (!view) return show(state.index + amount);
      turning = true;
      const cfi = state.cfi;
      try {
        await (amount < 0 ? view.prev() : view.next());
        return !closed && cfi !== state.cfi;
      } finally { turning = false; }
    },
    async nextChapter() { return show(state.index + 1); },
    async go(target) { return view ? view.goTo(target) : show(Number(target)); },
    async apply(settings) {
      state.settings = settings;
      const [background, color, link, highlight] = PAGE_THEME[settings.theme] ?? PAGE_THEME.light;
      paper.style.setProperty('--paper',background);
      paper.style.setProperty('--ink',color);
      paper.style.setProperty('--paper-link',link);
      paper.style.setProperty('--reading-highlight',highlight);
      paper.style.setProperty('--reading-size',(settings.size ?? 19) + 'px');
      if (view?.renderer.setStyles) {
        view.renderer.setStyles(`html{color-scheme:${nightTheme(settings.theme) ? 'dark' : 'light'};--rb-highlight:${highlight}} body{background:${background}!important;color:${color}!important;font-size:${settings.size ?? 19}px!important;font-family:${settings.serif === false ? 'system-ui,sans-serif' : 'Georgia,serif'}!important;line-height:1.6!important}p,li,blockquote,h1,h2,h3{color:inherit!important}a{color:${link}!important} .audio-active{background:var(--rb-highlight)!important;outline:2px solid var(--rb-highlight)}`);
      }
      if (view?.isFixedLayout) {
        view.renderer.style.filter = nightTheme(settings.theme) ? 'invert(.9) hue-rotate(180deg)' : '';
        view.renderer.setAttribute('zoom', String(settings.zoom ?? 1));
      }
      if (pdf && state.renderVersion) await show(state.index,state.ratio);
      else if (!view && paper.firstElementChild) paper.firstElementChild.style.fontFamily = settings.serif === false ? 'system-ui,sans-serif' : 'Georgia,serif';
    },
    destroy() {
      closed = true;
      observer?.disconnect();
      rendering?.cancel();
      view?.close();
      void pdf?.destroy().catch(() => {});
      paper.onscroll = null;
      paper.replaceChildren();
    },
  };
  try {
    if (ext === 'pdf') {
      pdf = await pdfjs.getDocument({
        data:await file.arrayBuffer(), isEvalSupported:false, cMapPacked:true,
        cMapUrl:new URL('./assets/cmaps/',document.baseURI).href,
        standardFontDataUrl:new URL('./assets/fonts/',document.baseURI).href,
      }).promise;
      state.total = pdf.numPages;
      controller.toc = (await pdf.getOutline() ?? []).map(({title,dest})=>({label:title,dest}));
      controller.go = async target => {
        if(typeof target === 'number') return show(target);
        const destination = typeof target === 'string' ? await pdf.getDestination(target) : target;
        if(!destination?.length) return false;
        const index = Number.isInteger(destination[0]) ? destination[0] : await pdf.getPageIndex(destination[0]);
        return show(index);
      };
      let width = paper.clientWidth;
      observer = new ResizeObserver(() => {
        if (Math.abs(width - paper.clientWidth) < 3) return;
        width = paper.clientWidth;
        if (width && state.renderVersion) void show(state.index,state.ratio).catch(console.error);
      });
      observer.observe(paper);
    } else if (['txt','md','html','htm'].includes(ext)) {
      const bytes = await file.arrayBuffer();
      const raw = new Uint8Array(bytes);
      const encoding = raw[0] === 255 && raw[1] === 254 ? 'utf-16le' : raw[0] === 254 && raw[1] === 255 ? 'utf-16be' : 'utf-8';
      let content;
      try { content = new TextDecoder(encoding,{fatal:true}).decode(bytes); }
      catch { content = new TextDecoder('windows-1258').decode(bytes).normalize('NFC'); }
      chapters = plainChapters(content,ext);
      state.total = chapters.length;
    } else {
      const book = await makeBook(file);
      book.sections = book.sections.map(protectChapter);
      view = document.createElement('foliate-view');
      paper.replaceChildren(view);
      await view.open(book);
      if (ext === 'epub' && onSwipe) {
        enableEpubSwipe(view,
          () => !closed && !turning && (globalThis.visualViewport?.scale ?? 1) <= 1.01
            && (!view.isFixedLayout || Number(state.settings.zoom ?? 1) <= 1),
          onSwipe);
      }
      state.total = book.sections.length;
      state.getBlocks = () => collect(view.renderer.getContents().find(x=>x.index === state.index)?.doc?.body);
      controller.toc = book.toc ?? [];
      view.addEventListener('relocate', ({detail}) => {
        state.index = detail.section?.current ?? detail.index ?? view.renderer.index ?? state.index;
        state.cfi = detail.cfi ?? null;
        state.label = detail.tocItem?.label ?? ('Chương ' + (state.index + 1));
        notify();
      });
      await view.init({lastLocation:progress.cfi ?? (Number.isInteger(progress.index) ? progress.index : null),showTextStart:true});
    }
    if (!view) {
      const index = Math.max(0, Math.min(state.total-1, Number(progress.index) || 0));
      await show(index, Number(progress.ratio) || 0);
      paper.onscroll = () => {
        const scroll = paper.scrollHeight - paper.clientHeight;
        if (scroll > 0) { state.ratio = paper.scrollTop / scroll; notify(); }
      };
    }
    return controller;
  } catch (error) {
    controller.destroy();
    throw error;
  }
}
