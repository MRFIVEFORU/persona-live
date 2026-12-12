# persona-live

> **这是一个 AGENT 方向的仓库** —— DSH（DeepSeek Harness）宿主插件：人格段每一拍从盘上文件现读，改包免重启、免开新会话。

## 它解决什么

1. 人格段的文本是插件初始化时从 config **抄走的静态字符串**；
2. `dsh-agent-loop` 每拍都会重新 `systemPrompt.assemble()`，但只有**渲染结果变了**，projection 才会追加一条新的 `system/message`；
3. 于是"只改盘上的包"在已开会话里永远不生效 —— 内存里那串没变。

本插件在 `system-prompt/assemble` 这个 waterfall 上，把**指定的那一段**换成读盘。
下一拍渲染一变，新文本自然进会话：改一句话不用重启宿主，也不用开新会话。

## 只动一种段（安全闸）

- 只替换**名称等于** `sectionName`（默认 DSH 的人格前缀段 `deployment:persona-prefix`）的那一段；
- 若设了 `requirePrefix`，还要求该段**此刻的文本**以它开头 —— 这样 standard / ptc / creator 那些
  「You are a coding agent…」式人格段一个字都不会被碰。

`requirePrefix` 默认是空串（不过滤）。**强烈建议你把它设成你那份人格包的第一行标记**，
否则一旦段名相同、内容不是你以为的那份，替换就是"换错了人"。

## 失败姿势：fail-safe

读不到 / 空文件 / 是目录 / 没过 `minBytes` 或 `mustContain` 这两道半写闸
⇒ **保留上一份好文本**，只记一行日志；从没读成功过 ⇒ 原样放行（patch 里的旧包兜底）。
永不因为读包失败而让哪一轮炸掉 —— 人格段坏掉比"旧一点"严重得多。

半写保护是给"拷贝不是原子的"准备的：读到一个拷了一半的文件，比读到旧包坏得多。

## 装法

```powershell
# 1) 放进插件目录（或 npm i / file: 依赖）
New-Item -ItemType Junction -Path "$env:USERPROFILE\.dsh\profiles\web\node_modules\persona-live" -Target "<你的目录>"

# 2) profile 的 cordis.patch.yml 末尾加：
# - insert:
#     - id: persona-live
#       name: persona-live
#       config:
#         file: 'D:\your-workspace\persona.md'
#         requirePrefix: '【你的包的第一行标记】'
#         minBytes: 6000

# 3) 重启宿主
```

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；false ⇒ 一个字不改（回滚第一选择） |
| `file` | `$PERSONA_FILE` 或 `<cwd>/persona.md` | 包文件；插件只读这一个 |
| `sectionName` | `deployment:persona-prefix` | 只替换这一段 |
| `requirePrefix` | `''` | 只替换以它开头的段；空 ⇒ 不过滤 |
| `minBytes` | `0` | 小于它不采信（0 ⇒ 关）；建议设成包大小 × 0.6 |
| `mustContain` | `''` | 必须含这几个字才算完整包（空 ⇒ 关）；建议填版本行标签 |
| `logPath` | `<临时目录>/persona-live.log` | 换包／读失败各记一行，不记每拍 |

## 边界

- 若该 profile 的人格用 `complete: true` 的写法，`dsh-system-prompt` 会用 waterfall **之前**截下的
  completeSection 覆盖 sections ⇒ 本插件对它不生效（那种写法下 assemble 的返回值不再被采信）。
- 缓存按 mtime + size：同一毫秒内既改内容又改大小写，可能漏一次刷新。
- 只改"注入给人格段的那段文本"，不碰其它段、不碰工具表、不碰任何写盘。

## 测试

```powershell
node test.mjs
```

自造 mock ctx 与临时包，**不碰你的任何真实文件**；覆盖：正常替换、前缀不匹配不换、太短不采信、读到目录保留上一份、关闭即不动。

*MIT*
