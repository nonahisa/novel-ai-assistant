/**
 * WebView の台本を丸ごと動かすための、小さな DOM（2026-12-26。メニューの画面の試験で作った）。
 *
 * jsdom は入れていない（依存を増やさないため）。台本が使う分だけを、本物のブラウザの決まりに
 * 合わせて持つ：
 * - 焦点のある要素を外す・**動かす**と、焦点は body へ落ちる
 * - 隠れた所（`hidden`）の要素は焦点を受けない
 * - click・keydown・focusin は親へ伝わる。Enter と Space はボタンを押す
 *
 * 書き換えの回数（`writes`）を数えるので、「中身が同じなら触らない」を確かめられる。
 */

export interface MiniEvent {
  type: string;
  target: MiniElement;
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  ctrlKey?: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
}

type Listener = (event: MiniEvent) => void;

class MiniText {
  readonly nodeType = 3;
  parentNode: MiniElement | null = null;
  constructor(readonly text: string) {}
  get textContent(): string {
    return this.text;
  }
}

export class MiniElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly childNodes: Array<MiniElement | MiniText> = [];
  parentNode: MiniElement | null = null;
  value = "";
  scrollTop = 0;
  scrolled = 0;
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(
    tag: string,
    private readonly owner: MiniDocument
  ) {
    this.tagName = tag.toUpperCase();
  }

  get id(): string {
    return this.getAttribute("id") ?? "";
  }
  get hidden(): boolean {
    return this.attributes.has("hidden");
  }
  set hidden(value: boolean) {
    if (value === this.hidden) return;
    this.owner.writes++;
    if (value) this.attributes.set("hidden", "");
    else this.attributes.delete("hidden");
    this.owner.dropLostFocus();
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.owner.writes++;
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string): void {
    this.owner.writes++;
    this.attributes.delete(name);
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join("");
  }
  set textContent(value: string) {
    this.owner.writes++;
    for (const node of this.childNodes) node.parentNode = null;
    this.childNodes.length = 0;
    if (value !== "") {
      const text = new MiniText(value);
      text.parentNode = this;
      this.childNodes.push(text);
    }
    this.owner.dropLostFocus();
  }

  removeChild(node: MiniElement | MiniText): void {
    const at = this.childNodes.indexOf(node);
    if (at < 0) throw new Error("removeChild：子ではありません");
    this.owner.writes++;
    this.childNodes.splice(at, 1);
    node.parentNode = null;
    this.owner.dropLostFocus();
  }
  insertBefore(node: MiniElement | MiniText, before: MiniElement | MiniText | null): void {
    if (node.parentNode) node.parentNode.removeChild(node);
    this.owner.writes++;
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    if (at < 0) throw new Error("insertBefore：目印が子ではありません");
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  fire(type: string, over: Partial<MiniEvent> = {}): MiniEvent {
    const event: MiniEvent = {
      type,
      target: this,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...over,
    };
    for (let at: MiniElement | null = this; at; at = at.parentNode) at.run(event);
    this.owner.run(event);
    return event;
  }
  run(event: MiniEvent): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  focus(): void {
    if (this.owner.activeElement === this || !this.owner.focusable(this)) return;
    this.owner.activeElement.fire("blur");
    this.owner.activeElement = this;
    this.fire("focusin");
  }
  scrollIntoView(): void {
    this.scrolled++;
  }
}

export class MiniDocument {
  writes = 0;
  readonly body: MiniElement = new MiniElement("body", this);
  readonly scrollingElement: MiniElement = this.body;
  activeElement: MiniElement = this.body;
  private readonly listeners = new Map<string, Listener[]>();

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  getElementById(id: string): MiniElement | null {
    return this.all().find((el) => el.id === id) ?? null;
  }
  hasFocus(): boolean {
    return true;
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  run(event: MiniEvent): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  all(from: MiniElement = this.body): MiniElement[] {
    return from.childNodes.flatMap((node) => (node instanceof MiniElement ? [node, ...this.all(node)] : []));
  }
  focusable(el: MiniElement): boolean {
    let at: MiniElement | null = el;
    for (; at && at !== this.body; at = at.parentNode) if (at.hidden) return false;
    return at === this.body;
  }
  dropLostFocus(): void {
    if (this.activeElement !== this.body && !this.focusable(this.activeElement)) this.activeElement = this.body;
  }

  /** 静的な HTML（body の中身）を読む。台本の前に置いてある入れ物を作るだけなので、素直な形だけを扱う */
  load(html: string): void {
    const open: MiniElement[] = [this.body];
    for (const [, close, tag, attributes] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>/g)) {
      if (close) {
        open.pop();
        continue;
      }
      const el = this.createElement(tag);
      for (const [, name, value] of attributes.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)) el.setAttribute(name, value ?? "");
      open[open.length - 1].insertBefore(el, null);
      if (tag !== "input") open.push(el);
    }
  }
}
