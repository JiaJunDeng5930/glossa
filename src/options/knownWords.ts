import { normalizeLemma } from "../core/state";
import { createOptionsMessage } from "../shared/messages";
import { sendRuntimeRequest } from "../shared/runtimeClient";
import { createKnownWordsOperationLane } from "./knownWordsOperationLane";

const PAGE_SIZE = 40;

export function installKnownWords() {
  const dialog = document.querySelector<HTMLDialogElement>("#known-words-dialog")!;
  const summary = document.getElementById("known-words-summary")!;
  const list = document.getElementById("known-words-list")!;
  const nav = document.getElementById("known-words-nav")!;
  const status = document.querySelector<HTMLOutputElement>("#known-words-status")!;
  const search = document.querySelector<HTMLInputElement>("#known-words-search")!;
  const results = document.querySelector<HTMLOutputElement>("#known-words-search-summary")!;
  const input = document.querySelector<HTMLInputElement>("#known-word-input")!;
  const add = document.querySelector<HTMLButtonElement>("#add-known-word")!;
  const clear = document.querySelector<HTMLButtonElement>("#clear-known-words")!;
  const previous = document.querySelector<HTMLButtonElement>("#words-previous")!;
  const next = document.querySelector<HTMLButtonElement>("#words-next")!;
  const pager = document.getElementById("words-pages")!;
  const retry = document.getElementById("words-retry")!;
  const lane = createKnownWordsOperationLane();
  let revision = 0;
  let busy = false;
  let words: string[] = [];
  let matches: string[] = [];
  let offset = 0;
  let selected = "";

  function notify(message: string, state: "success" | "pending" | "error" | ""): void {
    status.value = message;
    status.dataset.state = state;
  }

  function setBusy(value: boolean): void {
    busy = value;
    list.setAttribute("aria-busy", String(value));
    add.disabled = value;
    clear.disabled = value || words.length === 0;
    for (const button of list.querySelectorAll("button")) button.disabled = value;
  }

  function reportCount(count: number): void {
    summary.textContent = count > 0 ? `共 ${count.toLocaleString("zh-CN")} 个已掌握词汇。` : "当前没有已掌握词汇。";
  }

  async function loadCount(): Promise<void> {
    const view = revision;
    try {
      const response = await sendRuntimeRequest(createOptionsMessage("known.words.count", {}));
      if (response.type === "error") throw new Error();
      if (view === revision) reportCount(response.payload.count);
    } catch {
      if (view === revision) summary.textContent = "词汇数量暂时不可用。打开词表重试。";
    }
  }

  function renderPage(): void {
    const end = Math.min(matches.length, offset + PAGE_SIZE);
    const visible = matches.slice(offset, end);
    previous.disabled = offset === 0;
    next.disabled = end >= matches.length;
    pager.hidden = matches.length <= PAGE_SIZE;
    results.value = matches.length > PAGE_SIZE
      ? `第 ${offset + 1}–${end} 个，共 ${matches.length} 个`
      : search.value.trim() || selected ? `找到 ${matches.length} 个词汇，共 ${words.length} 个。` : `共 ${words.length} 个已掌握词汇。`;
    list.replaceChildren(...visible.map(word => {
      const row = document.createElement("div");
      row.className = "known-word-row";
      row.setAttribute("role", "listitem");
      const label = document.createElement("span");
      label.textContent = word;
      label.lang = "en";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "移除";
      remove.dataset.word = word;
      remove.disabled = busy;
      remove.setAttribute("aria-label", `移除 ${word}`);
      row.append(label, remove);
      return row;
    }));
    if (!visible.length) {
      const empty = document.createElement("p");
      empty.className = "field-help known-words-empty";
      empty.textContent = search.value.trim() ? "没有匹配的词汇，请修改搜索内容。" : "当前没有已掌握词汇。";
      list.append(empty);
    }
    list.scrollTop = 0;
  }

  function filterWords(reset: boolean): void {
    const query = normalizeLemma(search.value);
    const filtered = query ? words.filter(word => word.includes(query)) : words;
    const letters = new Set(filtered.map(word => word.charAt(0)));
    if (!letters.has(selected)) selected = "";
    const choices = ["", ...letters];
    nav.hidden = letters.size < 2;
    nav.replaceChildren(...choices.map(letter => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.letter = letter;
      button.textContent = letter.toUpperCase() || "全部";
      button.setAttribute("aria-pressed", String(letter === selected));
      return button;
    }));
    matches = selected ? filtered.filter(word => word.startsWith(selected)) : filtered;
    const last = Math.floor(Math.max(0, matches.length - 1) / PAGE_SIZE) * PAGE_SIZE;
    offset = reset ? 0 : Math.min(offset, last);
    renderPage();
  }

  async function refresh(view: number, success = ""): Promise<void> {
    try {
      const response = await sendRuntimeRequest(createOptionsMessage("known.words.list", {}));
      if (response.type === "error") throw new Error();
      if (revision !== view) return;
      words = response.payload.records.map(record => record.lemma);
      reportCount(words.length);
      filterWords(!success);
      notify(success, success ? "success" : "");
    } catch {
      if (revision !== view) return;
      retry.hidden = false;
      notify(success ? `${success}，词表刷新失败，请重试。` : "词汇读取失败，请重试", "error");
    }
  }

  function load(): void {
    const view = ++revision;
    retry.hidden = true;
    setBusy(true);
    notify("正在读取词汇…", "pending");
    void lane.run(() => refresh(view)).finally(() => {
      if (revision === view) setBusy(false);
    });
  }

  function change(action: "add" | "remove" | "clear", lemma = ""): void {
    if (busy) return;
    const view = revision;
    const original = input.value;
    const verb = { add: "添加", remove: "移除", clear: "清空" }[action];
    const message = action === "clear" ? createOptionsMessage("known.words.clear", {})
      : action === "add" ? createOptionsMessage("known.words.add", { lemma })
      : createOptionsMessage("known.words.remove", { lemma });
    setBusy(true);
    notify(`正在${verb}…`, "pending");
    void lane.run(async () => {
      try {
        const response = await sendRuntimeRequest(message);
        if (response.type === "error") throw new Error();
        if (revision !== view) {
          if (!dialog.open) void loadCount();
          return;
        }
        if (action === "add" && input.value === original) input.value = "";
        retry.hidden = true;
        await refresh(view, `已${verb}`);
      } catch {
        if (revision === view) notify("词汇操作失败，请重试", "error");
      } finally {
        if (revision === view) setBusy(false);
      }
    });
  }

  document.getElementById("open-known-words")!.addEventListener("click", () => {
    search.value = "";
    selected = "";
    dialog.showModal();
    load();
  });
  document.getElementById("close-known-words")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    revision++;
    words = [];
    matches = [];
    input.value = "";
    list.replaceChildren();
    nav.replaceChildren();
    results.value = "";
    pager.hidden = true;
  });
  retry.addEventListener("click", load);
  search.addEventListener("input", () => {
    selected = "";
    filterWords(true);
  });
  nav.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button[data-letter]");
    if (!button) return;
    selected = button.dataset.letter!;
    filterWords(true);
    const active = nav.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!;
    active.focus({ preventScroll: true });
    active.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  list.addEventListener("click", event => {
    const word = (event.target as Element).closest<HTMLButtonElement>("button[data-word]")?.dataset.word;
    if (word) change("remove", word);
  });
  previous.addEventListener("click", () => { offset -= PAGE_SIZE; renderPage(); });
  next.addEventListener("click", () => { offset += PAGE_SIZE; renderPage(); });
  document.getElementById("known-word-form")!.addEventListener("submit", event => {
    event.preventDefault();
    const lemma = normalizeLemma(input.value);
    if (!/^[a-z]+(?:['-][a-z]+)*$/i.test(lemma)) {
      notify("请输入一个英文单词，可包含连字符或撇号", "error");
      input.focus();
      return;
    }
    change("add", lemma);
  });
  clear.addEventListener("click", () => {
    if (window.confirm("要清空所有已掌握词汇吗？除基础词表中的词以外，这些词之后会重新显示释义。Anki 卡片和制卡记录会保留。")) change("clear");
  });
  return { loadCount };
}
