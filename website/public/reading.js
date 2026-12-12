(() => {
  const story = document.getElementById("story");
  const passage = story.querySelector(".passage");
  const words = [...passage.querySelectorAll(".word")];
  const card = document.getElementById("card");
  const answer = document.getElementById("answer");
  const reveal = document.getElementById("reveal");
  const front = document.getElementById("front");
  const hint = story.querySelector("#sample-hint");

  function setMode(mode) {
    story.dataset.view = mode;
    for (const option of story.querySelectorAll("button[data-view]")) {
      option.setAttribute("aria-pressed", String(option.dataset.view === mode));
    }
    for (const word of words) word.disabled = mode === "plain";
    hint.textContent = mode === "plain" ? "切到「标注」看看哪些词有释义" : "点一个带下划线的词，预览复习卡片";
  }

  function showAnswer(visible) {
    answer.hidden = !visible;
    reveal.textContent = visible ? "隐藏答案" : "显示答案";
    reveal.setAttribute("aria-expanded", String(visible));
  }

  function preview(word) {
    // Reuse the selected sentence. One instance of a repeated word gets emphasis.
    front.replaceChildren();
    for (const node of word.parentNode.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        front.append(node.textContent);
      } else if (node.matches(".word")) {
        const source = node.querySelector("ruby").firstChild.textContent;
        if (node === word) {
          const mark = document.createElement("strong");
          mark.textContent = source;
          front.append(mark);
        } else front.append(source);
      }
    }
    answer.textContent = word.querySelector("rt").textContent;
    showAnswer(false);
    card.showModal();
    reveal.focus({ preventScroll: true });
  }

  for (const word of words) {
    word.setAttribute("aria-haspopup", "dialog");
    word.addEventListener("click", () => preview(word));
  }
  document.getElementById("sample-card").addEventListener("click", () => preview(words[0]));
  reveal.addEventListener("click", () => showAnswer(answer.hidden));
  card.addEventListener("click", event => {
    if (event.target !== card) return;
    const box = card.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
      card.close();
    }
  });

  for (const option of story.querySelectorAll("button[data-view]")) {
    option.addEventListener("click", () => setMode(option.dataset.view));
  }
  setMode("gloss");
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || card.open || event.ctrlKey || event.shiftKey || event.metaKey) return;
    if (!event.altKey || event.code !== "KeyG") return;
    const box = passage.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight) return;
    event.preventDefault();
    setMode(story.dataset.view === "plain" ? "gloss" : "plain");
  });

  const levels = document.querySelectorAll("[data-level]");
  for (const button of levels) {
    button.addEventListener("click", () => {
      for (const choice of levels) choice.setAttribute("aria-pressed", String(button === choice));
      for (const word of document.querySelectorAll("[data-known]")) {
        word.classList.toggle("known", word.dataset.known.split(" ").includes(button.dataset.level));
      }
    });
  }

  document.getElementById("copy").addEventListener("click", async () => {
    const address = document.getElementById("address");
    const status = document.getElementById("copy-status");
    try {
      await navigator.clipboard.writeText(address.textContent);
      status.value = "地址已复制，粘贴到 Chrome 地址栏即可。";
    } catch {
      window.getSelection()?.selectAllChildren(address);
      status.value = "已选中地址，请手动复制。";
    }
  });
  document.documentElement.classList.add("interactive");
})();
