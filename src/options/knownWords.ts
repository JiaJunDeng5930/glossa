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
  const initial = document.querySelector<HTMLSelectElement>("#known-words-initial")!;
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
  // IndexedDB does not emit chrome.storage events. Other windows need only an invalidation, never the words.
  const edits = new BroadcastChannel("glossa.known-words");
  let refreshWhenIdle = false;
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
    add.disabled = value || !retry.hidden;
    clear.disabled = add.disabled || words.length === 0;
    for (const button of list.querySelectorAll("button")) button.disabled = add.disabled;
    if (!value && refreshWhenIdle) {
      refreshWhenIdle = false;
      queueMicrotask(checkForUpdates);
    }
  }

  function reportCount(count: number): void {
    summary.textContent = count > 0 ? `共 ${count.toLocaleString("zh-CN")} 个已掌握词汇。` : "当前没有已掌握词汇。";
  }

  async function loadCount(): Promise<void> {
    if (dialog.open) return;
    const view = ++revision;
    try {
      const response = await sendRuntimeRequest(createOptionsMessage("known.words.count", {}));
      if (response.type === "error") throw new Error();
      if (view === revision) reportCount(response.payload.count);
    } catch {
      if (view === revision) summary.textContent = "词汇数量暂时不可用。打开词表重试。";
    }
  }

  function renderPage(reset = true): void {
    const scrollTop = reset ? 0 : list.scrollTop;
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
      remove.disabled = add.disabled;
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
    list.scrollTop = scrollTop;
  }

  function filterWords(reset: boolean): void {
    const query = normalizeLemma(search.value);
    const filtered = query ? words.filter(word => word.includes(query)) : words;
    const letters = new Set(filtered.map(word => word.charAt(0)));
    if (letters.size < 2 || !letters.has(selected)) selected = "";
    const choices = ["", ...letters];
    nav.hidden = initial.hidden = letters.size < 2;
    initial.replaceChildren(...choices.map(letter => new Option(letter ? letter.toUpperCase() + " 开头" : "首字母", letter)));
    initial.value = selected;
    nav.replaceChildren(...choices.map(letter => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.letter = letter;
      button.textContent = letter.toUpperCase() || "全部";
      button.setAttribute("aria-pressed", String(letter === selected));
      button.tabIndex = letter === selected ? 0 : -1;
      return button;
    }));
    matches = selected ? filtered.filter(word => word.startsWith(selected)) : filtered;
    const last = Math.floor(Math.max(0, matches.length - 1) / PAGE_SIZE) * PAGE_SIZE;
    offset = reset ? 0 : Math.min(offset, last);
    renderPage(reset);
  }

  async function refresh(view: number): Promise<void> {
    try {
      const response = await sendRuntimeRequest(createOptionsMessage("known.words.list", {}));
      if (response.type === "error") throw new Error();
      if (revision !== view) return;
      words = response.payload.records.map(record => record.lemma);
      reportCount(words.length);
      filterWords(false);
      notify("", "");
    } catch {
      if (revision !== view) return;
      retry.hidden = false;
      notify("词汇读取失败，请重试", "error");
    }
  }

  function checkForUpdates(): void {
    if (document.hidden) return;
    if (!dialog.open) void loadCount();
    else if (busy) refreshWhenIdle = true;
    else load();
  }

  function load(): void {
    const view = ++revision;
    const focusedWord = (document.activeElement as HTMLElement | null)?.dataset.word;
    if (focusedWord) list.focus({ preventScroll: true });
    retry.hidden = true;
    setBusy(true);
    notify("正在读取词汇…", "pending");
    void lane.run(() => refresh(view)).finally(() => {
      if (revision !== view) return;
      setBusy(false);
      if (focusedWord && document.activeElement === list) {
        [...list.querySelectorAll("button")].find(button => button.dataset.word === focusedWord)?.focus({ preventScroll: true });
      }
    });
  }

  function change(action: "add" | "remove" | "clear", lemma = ""): void {
    if (busy || !retry.hidden) return;
    const view = revision;
    const original = input.value;
    const verb = { add: "添加", remove: "移除", clear: "清空" }[action];
    const message = action === "clear" ? createOptionsMessage("known.words.clear", {})
      : action === "add" ? createOptionsMessage("known.words.add", { lemma })
      : createOptionsMessage("known.words.remove", { lemma });
    const pageStart = offset;
    const row = action === "remove" ? matches.indexOf(lemma, offset) - offset : -1;
    if (action === "add") input.focus();
    if (row >= 0) list.focus({ preventScroll: true });
    setBusy(true);
    notify(`正在${verb}…`, "pending");
    void lane.run(async () => {
      try {
        const response = await sendRuntimeRequest(message);
        if (response.type === "error") throw new Error();
        edits.postMessage(null);
        if (revision !== view) {
          if (!dialog.open) void loadCount();
          return;
        }
        // The worker has committed this one edit. Keep its sort order without fetching every record again.
        if (action === "add") {
          if (input.value === original) input.value = "";
          if (!words.includes(lemma)) {
            const index = words.findIndex(word => word.localeCompare(lemma) > 0);
            words.splice(index < 0 ? words.length : index, 0, lemma);
          }
        } else if (action === "remove") {
          words = words.filter(word => word !== lemma);
        } else {
          words = [];
        }
        reportCount(words.length);
        filterWords(false);
        notify(`已${verb}`, "success");
      } catch {
        if (revision === view) notify("词汇操作失败，请重试", "error");
      } finally {
        if (revision === view) {
          setBusy(false);
          if (row >= 0 && document.activeElement === list) {
            const buttons = list.querySelectorAll("button");
            const index = offset < pageStart ? buttons.length - 1 : Math.min(row, buttons.length - 1);
            buttons[index]?.focus({ preventScroll: offset === pageStart });
          }
        }
      }
    });
  }

  document.getElementById("open-known-words")!.addEventListener("click", () => {
    search.value = "";
    selected = "";
    offset = 0;
    dialog.showModal();
    load();
  });
  document.getElementById("close-known-words")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    revision++;
    refreshWhenIdle = false;
    words = [];
    matches = [];
    input.value = "";
    list.replaceChildren();
    nav.replaceChildren();
    initial.replaceChildren();
    nav.hidden = initial.hidden = true;
    results.value = "";
    pager.hidden = true;
  });
  retry.addEventListener("click", () => {
    search.focus();
    load();
  });
  edits.addEventListener("message", checkForUpdates);
  document.addEventListener("visibilitychange", checkForUpdates);
  search.addEventListener("input", () => {
    selected = "";
    if (retry.hidden) filterWords(true);
  });
  initial.addEventListener("change", () => {
    selected = initial.value;
    filterWords(true);
  });
  nav.addEventListener("keydown", event => {
    const current = (event.target as HTMLElement).closest("button");
    if (!current) return;
    const buttons = [...nav.querySelectorAll("button")];
    const index = buttons.indexOf(current);
    const count = buttons.length;
    let target: number;
    switch (event.key) {
      case "Home": target = 0; break;
      case "End": target = count - 1; break;
      case "ArrowLeft": target = (index + count - 1) % count; break;
      case "ArrowRight": target = (index + 1) % count; break;
      default: return;
    }
    event.preventDefault();
    buttons[target]!.click();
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
  previous.addEventListener("click", () => { offset -= PAGE_SIZE; renderPage(); list.focus(); });
  next.addEventListener("click", () => { offset += PAGE_SIZE; renderPage(); list.focus(); });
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
