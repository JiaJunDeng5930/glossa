import { loadKnownWords } from "../core/lexicon";
import { matchesShortcut } from "../shared/shortcut";
import { createReadingSample } from "../shared/readingSample";
import { KNOWN_WORD_LISTS } from "../shared/knownWordLists";
import type { GlossaSettings } from "../shared/types";

function readingLesson(id: string, initiallyAnnotated: boolean) {
  const passage = document.getElementById(id)!;
  const sample = createReadingSample(passage);
  const toggle = document.querySelector<HTMLButtonElement>(`[data-sample="${id}"]`)!;
  let annotated = initiallyAnnotated;
  function show(next: boolean): void {
    // On a centered page, keep the switch under the pointer when hiding
    // the annotations shortens the example.
    if (!next && annotated) passage.style.minHeight = passage.offsetHeight + "px";
    if (next) passage.style.removeProperty("min-height");
    annotated = next;
    sample.showAnnotations(next);
    toggle.textContent = next ? "显示原文" : "显示标注";
  }
  show(annotated);
  toggle.addEventListener("click", () => show(!annotated));
  return { setAppearance: sample.setAppearance, toggle };
}

export function installLessons(form: HTMLFormElement) {
  const reading = [readingLesson("opening", true), readingLesson("translation-sample", false)];
  const appearance = createReadingSample(document.getElementById("gloss-preview")!);
  const level = createReadingSample(document.getElementById("levels")!);
  const levelFeedback = document.querySelector<HTMLOutputElement>("#list-feedback")!;
  const cardWords = form.querySelectorAll<HTMLButtonElement>("[data-answer]");
  let previewList: GlossaSettings["knownWordList"] | undefined;
  let shortcut = "";

  // A sample never goes through the gloss or Anki RPC paths.
  for (const button of cardWords) {
    button.addEventListener("click", () => {
      for (const other of cardWords) other.setAttribute("aria-pressed", String(other === button));
      document.getElementById("card-prompt")!.hidden = true;
      document.getElementById("card-word")!.textContent = button.textContent;
      document.getElementById("card-meaning")!.textContent = button.dataset.answer!;
    });
  }

  document.addEventListener("keydown", event => {
    if (event.isComposing || form.inert || !shortcut || !matchesShortcut(event, shortcut)) return;
    const lesson = reading.find(({ toggle }) => !toggle.closest("[hidden], [inert]"));
    if (!lesson) return;
    event.preventDefault();
    if (!event.repeat) lesson.toggle.click();
  });

  async function previewWordList(list: GlossaSettings["knownWordList"]): Promise<void> {
    if (previewList === list) return;
    previewList = list;
    levelFeedback.value = "正在读取词表…";
    const words = await loadKnownWords(list);
    if (previewList !== list) return;
    level.showAnnotations(true, words);
    const count = form.querySelectorAll("#levels [data-glossa-token]").length;
    levelFeedback.value = count ? `这句话会标出 ${count} 个示例词。` : "这些示例词都在你选择的词表中。";
  }

  return {
    previewWordList,
    update(settings: GlossaSettings) {
      for (const sample of [...reading, appearance, level]) sample.setAppearance(settings.appearance);
      shortcut = settings.translateShortcutKey;
      for (const key of form.querySelectorAll("[data-translate-key]")) key.textContent = shortcut.split("+").join(" + ");
      for (const key of form.querySelectorAll("[data-card-key]")) key.textContent = settings.shortcutKey.split("+").join(" + ");
      const mode = settings.translation.mode;
      document.getElementById("reading-mode")!.textContent = mode === "dictionary"
        ? "本地词典已就绪，文章留在你的设备上。"
        : "沿用你的在线翻译设置。也可以逐步设置，改用本地词典。";
      document.getElementById("summary-mode")!.textContent = mode === "dictionary" ? "本地词典" : mode === "llm" ? "普通 AI" : "词典 + Jev";
      document.getElementById("summary-list")!.textContent = KNOWN_WORD_LISTS.find(item => item.id === settings.knownWordList)!.label;
    }
  };
}
