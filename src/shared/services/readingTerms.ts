import type { DictionarySense } from "./dictionarySenses";

// Current, short Chinese readings for terms whose dictionary headword
// predates their everyday web usage. These supplement local reading only.
// A Jev request must still enumerate the original dictionary entries.
const everyday: Record<string, string> = {
  app: "应用", browser: "浏览器", dashboard: "仪表盘", database: "数据库", desktop: "桌面",
  download: "下载", email: "电子邮件", feedback: "反馈", firewall: "防火墙", homepage: "主页",
  internet: "互联网", laptop: "笔记本电脑", login: "登录", logout: "退出登录", online: "在线",
  offline: "离线", password: "密码", podcast: "播客", screenshot: "截图", smartphone: "智能手机",
  upload: "上传", user: "用户", username: "用户名", webpage: "网页", website: "网站",
  websites: "网站", wifi: "无线网络", wireless: "无线的", hyperlink: "超链接", software: "软件",
  lenses: "透镜", feature: "特征", platform: "平台", author: "作者", option: "选项", comment: "评论",
  employee: "员工", consent: "同意", service: "服务", customer: "顾客", community: "社区",
  subscription: "订阅", navigational: "导航的", availability: "可用性"
};

const computing: Record<string, string> = {
  account: "账号", address: "地址", application: "应用", array: "数组", attribute: "属性",
  background: "后台", branch: "分支", bug: "缺陷", button: "按钮", callback: "回调",
  cache: "缓存", character: "字符", click: "点击", client: "客户端", cloud: "云端", component: "组件",
  console: "控制台", connection: "连接", container: "容器", context: "上下文",
  crash: "崩溃", cursor: "光标", data: "数据", device: "设备", directory: "目录", disk: "磁盘",
  document: "文档", element: "元素", environment: "环境", event: "事件", extension: "扩展",
  feature: "功能", guide: "指南", field: "字段", file: "文件", folder: "文件夹", form: "表单", format: "格式",
  framework: "框架", function: "函数", hardware: "硬件", host: "主机", icon: "图标",
  image: "图像", index: "索引", input: "输入", instance: "实例", interface: "接口", library: "库",
  link: "链接", list: "列表", load: "加载", memory: "内存", menu: "菜单", model: "模型",
  module: "模块", network: "网络", node: "节点", object: "对象", package: "包",
  parameter: "参数", performance: "性能", pixel: "像素", plugin: "插件", port: "端口",
  process: "进程", program: "程序", property: "属性", protocol: "协议", query: "查询",
  render: "渲染", request: "请求", resource: "资源", response: "响应", route: "路由",
  display: "显示", observe: "观察", script: "脚本", scroll: "滚动", scrolling: "滚动", server: "服务器", session: "会话",
  setting: "设置", site: "网站", storage: "存储", stream: "数据流", string: "字符串",
  sluggish: "迟缓的", tab: "标签页", thread: "线程", traffic: "流量", update: "更新", value: "值",
  variable: "变量", viewport: "视口", web: "网络", widget: "组件", window: "窗口"
};

const finance: Record<string, string> = {
  account: "账户", asset: "资产", bond: "债券", budget: "预算", capital: "资本", credit: "信用",
  currency: "货币", demand: "需求", deposit: "存款", equity: "股权",
  fund: "基金", income: "收入", inflation: "通胀", interest: "利息", investment: "投资",
  loan: "贷款", market: "市场", portfolio: "投资组合", price: "价格", profit: "利润",
  fall: "下降", return: "回报", revenue: "营收", risk: "风险", savings: "储蓄",
  shares: "股份", stock: "股票", supply: "供给", trade: "交易", yield: "收益率"
};

const softwareContext = /\b(?:APIs?|CSS|DOM|HTML|HTTPS?|TCP|UDP|SQL|URLs?|XML|JavaScript|TypeScript|Python|Linux|browsers?|internet|web(?:sites?|pages?)?|software|computers?|servers?|databases?|programming|codebase|source code|git|markup|websocket|pixels?|scroll(?:ing|ed)?|upload(?:ed|ing)?|downloads?|click(?:s|ed|ing)?|network protocol|apps?|repository|debug(?:ging)?|viewport|plugins?|filesystem|runtime|compiler|operating system|user interface|machine learning)\b/i;
const financialContext = /\b(?:investors?|investments?|financial|finance|stock market|stock exchange|interest rates?|mortgages?|dividends?|banking|(?:government|corporate|treasury) bonds?|shareholders?|(?:savings|bank|checking) accounts?|central bank|bank loans?|deposit(?:ed|s)?)\b/i;

function termFor(readings: Record<string, string>, senses: readonly DictionarySense[]): string | undefined {
  for (const { headword } of senses) {
    if (headword && Object.hasOwn(readings, headword)) return readings[headword];
  }
}

// Only use the sentence the reader selected. A document's domain is not
// evidence that every instance of "port", "bank" or "window" is technical.
export function readingTerm(
  senses: readonly DictionarySense[],
  context: { sentence: string; token: { startOffset: number; endOffset: number } },
  part?: string
): string | undefined {
  const { token: { startOffset: start, endOffset: end } } = context;
  const sentence = context.sentence.slice(Math.max(0, start - 120), end + 120);
  if (/\b(?:goats?|deer|animals?|herds?|grazers?|feed on)\b/i.test(sentence)
    && senses.some(sense => sense.headword === "browser")) return "食叶动物";
  if (/\b(?:tennis|volleyball|badminton)\b/i.test(sentence)
    && senses.some(sense => sense.headword === "server")) return "发球员";
  if (/\b(?:aircraft|planes?|rockets?|flights?|jets?|pilot|runway|spacecraft)\b/i.test(sentence)
    && senses.some(sense => sense.headword === "land") && part === "verb") return "降落";
  if (financialContext.test(sentence) && part !== "verb") {
    if (/\binterest rates?\b/i.test(sentence) && senses.some(sense => sense.headword === "rate")) return "利率";
    if (/\bbond (?:with|between)\b/i.test(sentence) && senses.some(sense => sense.headword === "bond")) return "纽带";
    const match = termFor(finance, senses);
    if (match) return match;
  }
  if (softwareContext.test(sentence)) {
    const match = termFor(computing, senses);
    if (match) return match;
  }
  if (part === "verb" && senses.some(sense => sense.headword === "feature" || sense.headword === "author")) return;
  return termFor(everyday, senses);
}
