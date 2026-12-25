// Minimal DOM shim used by receipt-ledger unit tests (no DOM library dependency).
export class MiniText {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
}

function matchesSingle(el, selector) {
  const s = selector.trim();
  const attr = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attr) {
    const value = el.getAttribute(attr[1]);
    return attr[2] === undefined ? value !== null : value === attr[2];
  }
  const id = s.match(/#([\w-]+)/);
  if (id && el.getAttribute('id') !== id[1]) return false;
  const tag = s.match(/^([a-zA-Z][\w-]*)/);
  if (tag && el.localName !== tag[1].toLowerCase()) return false;
  for (const match of s.matchAll(/\.([\w-]+)/g)) {
    if (!el._classes.has(match[1])) return false;
  }
  return true;
}

export class MiniElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.localName = String(tag).toLowerCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this._classes = new Set();
    this._text = '';
    this.listeners = new Map();
    this.disabled = false;
    this.hidden = false;
    this.style = { setProperty() {}, removeProperty() {} };
    const el = this;
    this.classList = {
      add(...names) { for (const name of names) if (name) el._classes.add(name); },
      remove(...names) { for (const name of names) el._classes.delete(name); },
      contains(name) { return el._classes.has(name); },
    };
    this.dataset = new Proxy({}, {
      get(_target, prop) {
        const key = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        return el.getAttribute(key);
      },
      set(_target, prop, value) {
        const key = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        el.setAttribute(key, String(value));
        return true;
      },
    });
  }
  get childNodes() { return this.children; }
  get className() { return [...this._classes].join(' '); }
  set className(value) {
    this._classes = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
    this.attributes.set('class', String(value ?? ''));
  }
  get id() { return this.attributes.get('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) {
    this._text = String(value ?? '');
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }
  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === 'class') this._classes = new Set(text.split(/\s+/).filter(Boolean));
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'class') this._classes.clear();
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      if (typeof node === 'string') { this._text += node; continue; }
      if (node.parentNode) {
        const siblings = node.parentNode.children;
        const index = siblings.indexOf(node);
        if (index >= 0) siblings.splice(index, 1);
      }
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this._text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === globalThis.document?.documentElement;
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : event;
    if (!evt.target) evt.target = this;
    for (const fn of [...(this.listeners.get(evt.type) ?? [])]) fn.call(this, evt);
    return true;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }
  matches(selector) {
    return String(selector).split(',').some((part) => matchesSingle(this, part));
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }
  scrollIntoView() {}
  focus() {}
  blur() {}
}

export function createMiniDocument() {
  const html = new MiniElement('html');
  const head = new MiniElement('head');
  const body = new MiniElement('body');
  html.append(head, body);
  const allElements = () => {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.nodeType === 1) { out.push(child); walk(child); }
      }
    };
    walk(html);
    return out;
  };
  return {
    documentElement: html,
    head,
    body,
    createElement: (tag) => new MiniElement(tag),
    createTextNode: (text) => new MiniText(text),
    getElementById: (id) => allElements().find((el) => el.getAttribute('id') === id) ?? null,
    querySelector: (selector) => html.querySelector(selector),
    querySelectorAll: (selector) => html.querySelectorAll(selector),
  };
}
