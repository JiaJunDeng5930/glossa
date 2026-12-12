(() => {
  const story = document.getElementById("story");
  const passage = story.querySelector(".passage");
  const card = document.getElementById("card");
  const answer = document.getElementById("answer");
  const reveal = document.getElementById("reveal");
  const front = document.getElementById("front");
  const hint = story.querySelector("#sample-hint");
  const sense = document.getElementById("sense-word");

  if (/^mac/i.test(navigator.userAgentData?.platform || navigator.platform)) {
    for (const key of document.querySelectorAll("[data-modifier]")) key.textContent = "Option";
  }

  function choose(group, selected) {
    for (const button of group) button.setAttribute("aria-pressed", String(button === selected));
  }

  // Keep the English source selectable, including a drag within one word.
  // Only the annotation needs a native button for keyboard activation.
  const words = [...passage.querySelectorAll("ruby")].map(word => {
    const label = word.querySelector("rt span");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "word";
    trigger.textContent = label.textContent;
    trigger.setAttribute("aria-label", `${word.firstChild.textContent}，${label.textContent}`);
    trigger.setAttribute("aria-haspopup", "dialog");
    label.replaceWith(trigger);
    word.addEventListener("click", event => {
      const selection = window.getSelection();
      if (trigger.disabled || (event.detail && selection && !selection.isCollapsed && selection.containsNode(word, true))) return;
      trigger.focus({ preventScroll: true });
      preview(word);
    });
    return trigger;
  });

  const modes = [...story.querySelectorAll("button[data-view]")];
  function setMode(mode) {
    const plain = mode === "plain";
    const selected = modes.find(button => button.dataset.view === mode);
    story.dataset.view = mode;
    choose(modes, selected);
    // A disabled button loses focus. Keep a keyboard reader at the sample.
    if (plain && words.includes(document.activeElement)) selected.focus({ preventScroll: true });
    for (const word of words) word.disabled = plain;
    hint.textContent = plain ? "切到「标注」看看哪些词有释义" : "点带下划线的词，预览复习卡片";
  }
  for (const button of modes) button.addEventListener("click", () => setMode(button.dataset.view));
  setMode("gloss");

  function toggleSample(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat || card.open || event.ctrlKey || event.shiftKey || event.metaKey) return;
    if (!event.altKey || event.code !== "KeyG") return;
    if (document.activeElement !== document.body && !story.contains(document.activeElement)) return;
    const box = passage.getBoundingClientRect();
    if (box.bottom <= 0 || box.top >= innerHeight) return;
    event.preventDefault();
    setMode(story.dataset.view === "plain" ? "gloss" : "plain");
    return true;
  }

  // While focus is in the sample, handle its shortcut before an installed
  // extension listens on the document. Elsewhere the extension goes first.
  window.addEventListener("keydown", event => {
    if (event.target instanceof Node && story.contains(event.target) && toggleSample(event)) event.stopPropagation();
  }, true);
  document.addEventListener("keydown", toggleSample);

  const levels = document.querySelectorAll("[data-level]");
  for (const button of levels) {
    button.addEventListener("click", () => {
      choose(levels, button);
      for (const word of document.querySelectorAll("[data-known]")) {
        word.classList.toggle("known", word.dataset.known.split(" ").includes(button.dataset.level));
      }
    });
  }
  const senses = document.querySelectorAll("[data-sense]");
  for (const button of senses) {
    button.addEventListener("click", () => {
      choose(senses, button);
      sense.querySelector("rt span").textContent = button.textContent;
      document.getElementById("chosen").textContent = button.textContent;
    });
  }

  function showAnswer(visible) {
    document.getElementById("prompt").hidden = visible;
    card.setAttribute("aria-describedby", visible ? "front answer" : "front prompt");
    answer.hidden = !visible;
    reveal.textContent = visible ? "隐藏答案" : "显示答案";
    reveal.setAttribute("aria-expanded", String(visible));
  }

  function preview(word) {
    // Leave room only for a physical scrollbar while the page is locked.
    document.body.style.setProperty("--gutter", (window.innerWidth - document.documentElement.clientWidth) + "px");
    // Use the sentence the reader just saw, omitting the ruby annotations.
    front.replaceChildren();
    for (const node of word.parentNode.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        front.append(node.textContent);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const source = node.firstChild.textContent;
        if (node === word) {
          const mark = document.createElement("strong");
          mark.textContent = source;
          front.append(mark);
          document.getElementById("target").textContent = source;
        } else front.append(source);
      }
    }
    answer.textContent = word.querySelector("rt").textContent;
    showAnswer(false);
    card.showModal();
    reveal.focus({ preventScroll: true });
  }

  document.getElementById("sample-card").addEventListener("click", () => preview(sense));
  reveal.addEventListener("click", () => showAnswer(answer.hidden));
  card.addEventListener("click", event => {
    if (event.target !== card) return;
    const box = card.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
      card.close();
    }
  });

  function copyOnClick(button, address, status, success) {
    let current = 0;
    button.addEventListener("click", async () => {
      const request = ++current;
      try {
        await navigator.clipboard.writeText(address.textContent);
        if (request !== current) return;
        if (address === release) release.hidden = true;
        status.value = success;
      } catch {
        if (request !== current) return;
        address.hidden = false;
        const selection = window.getSelection();
        selection?.selectAllChildren(address);
        status.value = selection?.toString() === address.textContent ? "已选中地址，请手动复制。" : "请手动复制上面的地址。";
      }
      if (document.activeElement === button) status.scrollIntoView({ block: "nearest" });
    });
  }
  const release = document.getElementById("release-address");
  release.textContent = document.getElementById("release").href;
  copyOnClick(document.getElementById("copy-release"), release, document.getElementById("release-status"), "下载链接已复制，可在电脑上打开。");
  copyOnClick(document.getElementById("copy"), document.getElementById("address"), document.getElementById("copy-status"), "地址已复制，粘贴到 Chrome 地址栏即可。");

  document.documentElement.classList.add("interactive");
})();
