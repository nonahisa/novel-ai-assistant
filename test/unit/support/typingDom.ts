/**
 * 欄へ字を打つ試験のための、小さな画面（jsdom は入れていない）。
 *
 * 本物と合わせてあるのは、描き直しで字が消える訳に関わる所だけ：
 * - 画面から外した欄は焦点を失い、選んだ範囲も無くなる
 * - 値を入れ直すと、選んだ範囲は末尾へ行く
 * - 押す・打つ・変換の知らせは親へ、さらに窓へ伝わる
 * - 打った欄を画面から外すと、外し終わる前に change が出る（headless Edge で見た）
 * - 押しているあいだに外したボタンには、離しても click が出ない
 */
interface TypingEvent {
  type: string;
  target: TypingElement;
  buttons?: number;
}
type Handler = (event: TypingEvent) => void;

export class TypingElement {
  parent: TypingElement | undefined;
  children: TypingElement[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  className = "";
  id = "";
  title = "";
  type = "";
  placeholder = "";
  hidden = false;
  disabled = false;
  checked = false;
  selected = false;
  scrollTop = 0;
  scrollHeight = 0;
  innerHTML = "";
  selectionStart = 0;
  selectionEnd = 0;
  /** 打ったあと、まだ change を出していない */
  private edited = false;
  private text = "";
  private typed = "";
  private readonly handlers: Array<{ type: string; handler: Handler }> = [];
  private readonly attributes = new Map<string, string>();
  private readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => void this.classes.add(name),
    remove: (name: string) => void this.classes.delete(name),
    contains: (name: string) => this.classes.has(name) || this.className.split(" ").includes(name),
    toggle: (name: string, on?: boolean) =>
      void ((on ?? !this.classes.has(name)) ? this.classes.add(name) : this.classes.delete(name)),
  };

  constructor(
    readonly tag: string,
    private readonly page: TypingPage
  ) {}

  get value(): string {
    return this.typed;
  }
  set value(next: string) {
    this.typed = String(next).replace(/\r\n?/g, "\n");
    this.selectionStart = this.selectionEnd = this.typed.length;
  }
  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(next: string) {
    this.replaceChildren();
    this.text = String(next);
  }

  appendChild(child: TypingElement): TypingElement {
    child.detach();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  after(next: TypingElement): void {
    next.detach();
    next.parent = this.parent;
    this.parent?.children.splice(this.parent.children.indexOf(this) + 1, 0, next);
  }
  replaceChildren(...next: TypingElement[]): void {
    const leaving = this.page.activeElement;
    if (leaving !== this && leaving.edited && this.contains(leaving)) {
      leaving.edited = false;
      leaving.fire("change");
    }
    for (const child of this.children) child.parent = undefined;
    this.children = [];
    // 中身が無くなると、転がした位置も戻る
    this.scrollTop = 0;
    for (const child of next) this.appendChild(child);
    this.page.dropLostFocus();
  }
  detach(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  contains(other: TypingElement | undefined): boolean {
    for (let at = other; at; at = at.parent) if (at === this) return true;
    return false;
  }
  all(): TypingElement[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  /** 台本が使う形（印の有無・印の値・クラスの重なり）だけを読む */
  querySelectorAll(selector: string): TypingElement[] {
    const mark = selector.match(/\[data-([a-z]+)(?:="([^"]*)")?\]/);
    if (mark) {
      return this.all().filter((one) => (mark[2] === undefined ? mark[1] in one.dataset : one.dataset[mark[1]] === mark[2]));
    }
    const names = selector.replace(/^[a-z]+/, "").split(".").filter(Boolean);
    return this.all().filter((one) => names.every((name) => one.classList.contains(name)));
  }
  querySelector(selector: string): TypingElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): TypingElement | null {
    for (let at: TypingElement | undefined = this; at; at = at.parent) {
      if (at.classList.contains(selector.slice(1))) return at;
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, handler: Handler): void {
    this.handlers.push({ type, handler });
  }
  fire(type: string, buttons?: number): void {
    if (type === "input") this.edited = true;
    const event = { type, target: this, buttons };
    for (let at: TypingElement | undefined = this; at; at = at.parent) {
      for (const one of [...at.handlers]) if (one.type === type) one.handler(event);
    }
    this.page.fireWindow(event);
  }
  /** 押す。返した口を呼ぶと離す */
  pointerDown(): () => void {
    this.fire("pointerdown", 1);
    return () => {
      const stays = this.page.body.contains(this);
      (stays ? this : this.page.body).fire("pointerup", 0);
      if (stays && !this.disabled) this.fire("click");
    };
  }
  focus(): void {
    if (this.page.body.contains(this)) this.page.activeElement = this;
  }
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = Math.min(start, this.typed.length);
    this.selectionEnd = Math.min(end, this.typed.length);
  }
}

export class TypingPage {
  readonly body = new TypingElement("body", this);
  activeElement: TypingElement = this.body;
  focused = true;
  private readonly windowHandlers: Array<{ type: string; handler: Handler }> = [];

  addWindowListener(type: string, handler: Handler): void {
    this.windowHandlers.push({ type, handler });
  }
  fireWindow(event: TypingEvent): void {
    for (const one of this.windowHandlers) if (one.type === event.type) one.handler(event);
  }
  getElementById(id: string): TypingElement {
    const found = this.body.all().find((one) => one.id === id) ?? this.body.appendChild(this.createElement("div"));
    found.id = id;
    return found;
  }
  createElement(tag: string): TypingElement {
    return new TypingElement(tag, this);
  }
  createTextNode(text: string): TypingElement {
    const node = this.createElement("#text");
    node.textContent = text;
    return node;
  }
  addEventListener(): void {}
  hasFocus(): boolean {
    return this.focused;
  }
  dropLostFocus(): void {
    if (!this.body.contains(this.activeElement)) this.activeElement = this.body;
  }
}

/** 画面の台本を動かす。`send` は拡張機能への便、`deliver` は拡張機能からの便 */
export function runScriptOnPage(html: string, nonce: string, send: (message: Record<string, unknown>) => void) {
  const script = html.match(new RegExp('<script nonce="' + nonce + '">([\\s\\S]*?)</script>'))?.[1] ?? "";
  const page = new TypingPage();
  const receivers: Array<(event: { data: unknown }) => void> = [];
  const win = {
    addEventListener: (type: string, handler: (event: never) => void) => {
      if (type === "message") receivers.push(handler as (event: { data: unknown }) => void);
      else page.addWindowListener(type, handler as Handler);
    },
    innerWidth: 800,
  };
  const api = () => ({
    postMessage: (message: Record<string, unknown>) => send(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  });
  new Function("document", "window", "acquireVsCodeApi", "getComputedStyle", script)(page, win, api, () => ({
    lineHeight: "20px",
    fontSize: "13px",
  }));
  return {
    page,
    deliver: (message: unknown) => {
      const data = JSON.parse(JSON.stringify(message)) as unknown;
      for (const receive of receivers) receive({ data });
    },
  };
}
