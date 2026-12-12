# Glossa

Glossa 在英文网页的生词上方标出中文，保留原句供你接着读。首次安装默认使用内置词典，断网也能查词和选义。需要复习时，可以把刚读到的句子做成 Anki 卡片。

[在线试读](https://glossaai.pages.dev/) · [下载 Chrome 扩展](https://github.com/JiaJunDeng5930/glossa/releases/latest)

![试读页上的英文原文与行间中文释义](./docs/images/reading-demo.png)

## 开始阅读

1. 在[最新发布页](https://github.com/JiaJunDeng5930/glossa/releases/latest)的 Assets 中下载 `glossa-extension-*.zip`，解压到一个长期保留的文件夹。
2. 在桌面版 Chrome 地址栏输入 `chrome://extensions/`，开启「开发者模式」。点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。
3. 打开一篇英文文章，已打开的页面先刷新一次。按 `Alt + G` 显示中文，再按一次回到原文。也可以点击工具栏里的 Glossa 图标，选择「翻译本页」。Mac 上用 `Option` 代替 `Alt`。

升级时，将新版本解压到原来的扩展目录，回到扩展管理页点击 Glossa 的重新加载按钮，然后刷新正在阅读的网页。请保留原有安装和路径，方便继续使用本机的设置和词汇记录。

## 让标注适合自己

点一下中文标注，就能看完整释义。本地词典会参考词形和句子里的搭配为多义词排序。你可以给当前这处单词另选一个意思，段落中其他同形词的标注会保持原样。选「恢复自动」可以撤销这次选择。

习惯键盘操作时，按 `Tab` 进入标注，用 `←` 和 `→` 换词，按回车打开释义。用 `↑` 和 `↓` 选义，按回车确认。查看释义时，按一次 `Tab` 可到「加入 Anki」，按 `Esc` 关闭浮窗。

在「阅读设置」里，你可以调整字体、字号、颜色、快捷键和自动翻译。选择初中、高中、CET-4、CET-6、TOEFL、GRE 或 COCA 20000 基础词表，Glossa 会跳过熟词及其常见变形。要重新查看读过的词，可以在「已掌握词汇」里搜索并移除它。基础词表仍然生效。

如果整页没有标注，请先确认已开启本页翻译，并将焦点移出输入框。浏览器限制扩展访问的页面、图片里的字和画布里的字无法直接标注。本地词典未收录的词保留原样。

## 把原句带到 Anki

先为桌面版 Anki 安装 [AnkiConnect](https://ankiweb.net/shared/info/2055492159)，重启并保持 Anki 打开。进入 Glossa 设置的「Anki」一节，测试连接并选择牌组。默认连接 `http://127.0.0.1:8765`，笔记类型需要包含 `Front` 和 `Back` 两个字段。

按住 `Alt` 点击英文原词即可制卡，没有标注的词也可以。在本地词典模式下，卡片正面是加粗目标词的原句，背面是你选的词义或词典释义。制卡后的三天里，这个词会继续显示标注，天数可调。

同一个词再次制卡时，需要你确认。如果连接中断而无法确定写入结果，请先到 Anki 检查，Glossa 不会自动重试这次写入。

## 翻译方式与数据去向

| 在设置里选择 | 阅读时如何处理原文 | 主动制卡时 |
| --- | --- | --- |
| 本地词典 | 在浏览器内查词，不向翻译服务发送原文 | 在本地组成卡片，提交到你配置的 AnkiConnect |
| 普通 AI | 将包含生词的句子和目标位置发送给你配置的 AI 服务 | 普通 AI 根据原句和目标词生成卡片，再提交到 AnkiConnect |
| 词典 + Jev | 多义词的句子、目标词和候选释义交给 [Jev Choice](https://docs.typesafe.ai/primitives/choice) 选义。单一释义直接使用本地结果 | 同样需要配置普通 AI 生成卡片 |

Jev 可以单独配置并测试连接。词典没有收录的词，只有在你启用回退选项后才会交给普通 AI 翻译。升级已有安装会保留已保存的翻译方式，可在「翻译方式」里切换为本地词典。

[官网试读](https://glossaai.pages.dev/#story)使用固定示例，不连接翻译服务，也不会写入你的 Anki。

## 从源码运行

使用 Node.js 26。在仓库根目录运行以下命令，然后在 Chrome 中加载生成的 `dist/` 文件夹。

```sh
npm ci
npm run build
```

运行 `npm run preview:ui` 打开[本地试读页](http://127.0.0.1:4173/)。试读页使用构建后的扩展代码和内置词典，可切换深浅背景、试做卡片，并打开设置页、弹窗和使用指南。预览环境模拟 AI 和 Anki 服务，请勿填写真实密钥。

首次运行浏览器测试前，执行 `npm run e2e:bootstrap` 安装 Chromium。运行 `npm run verify` 依次检查类型、词表、单元与集成测试、构建产物、打包后的词典及浏览器行为。也可以单独运行 `npm run dictionary:check` 检查词典源数据，或用 `node scripts/check-packaged-dictionary.mjs <解压目录>` 检查下载包。

跨模块的设计取舍见 [ADR-0001](docs/adr/0001-async-ownership-and-contracts.md)。词典来自 [ECDICT](https://github.com/skywind3000/ECDICT)，详见[词典许可](assets/dictionaries/ecdict/LICENSE)和[基础词表来源](assets/known-wordlists/sources.json)。
