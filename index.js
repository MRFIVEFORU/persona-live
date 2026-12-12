/**
 * persona-live —— 让某一节人格段每一拍从**盘上文件现读**（改包免重启 · 免开新会话）
 *
 * 它补的是什么：
 *   ① 人格段的文本是插件初始化时从 config **抄走的静态字符串**
 *      （`dsh-system-prompt` 在装配阶段把它拍进 sections）；
 *   ② `dsh-agent-loop` 每拍都会重新 `systemPrompt.assemble()`，只有**渲染结果变了**
 *      projection 才 append 一条新的 `system/message`；
 *   ③ 于是：只改盘上的包 ⇒ 内存里那串没变 ⇒ 已开会话永远读旧包。
 *   ⇒ 本插件在 `system-prompt/assemble` 这个 waterfall 上把该段换成**读盘**，
 *      下一拍渲染一变，新文本自然进会话。
 *
 * 只动一种段（安全闸）：
 *   只替换名称为 `sectionName` 的那一段；若设了 `requirePrefix`，还要求该段此刻的文本
 *   以它开头 —— standard / ptc / creator 那些「You are a coding agent…」式人格段一个字都不碰。
 *   默认 `requirePrefix: ''`（不过滤）：请**自己**把它设成你那份人格包的第一行标记。
 *
 * 失败姿势（fail-safe，不是 fail-loud）：
 *   读不到 / 空文件 / 是目录 / 没过最小字节或"必须含"这两道闸
 *   ⇒ **保留上一份好文本**并记一行日志；从没读成功过 ⇒ 原样放行（patch 里的旧包兜底）。
 *   绝不因为读包失败而让哪一轮炸掉。
 *
 * 不 import 任何 `@deepseek-ai/*` 包：
 *   本包通常以 junction 挂进 profile 的 node_modules，Node 按真实路径解析，
 *   import 宿主包会失败；只用 Node 内置（fs / path / os）。
 *
 * 已知边界：
 *   · 若该 profile 的人格用 `complete: true` 的写法（`dsh-system-prompt` 会用 waterfall
 *     **之前**截下的 completeSection 覆盖 sections），本插件对它不生效 —— 那种写法下
 *     assemble 的返回值不再被采信。
 *   · 半写保护读的是 mtime+size 缓存：同一毫秒内既改内容又改大小写，可能漏一次刷新。
 */

import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const name = 'persona-live';

/** 与 `dsh-system-prompt` 导出的常量同名同值（不 import，只能硬写）。 */
const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix';

const DEFAULTS = {
  /** 总开关：false ⇒ 一个字不改（回滚第一选择，不必卸插件）。 */
  enabled: true,
  /** 包文件：装包时把定稿拷到这里；插件只读这一个文件。 */
  file: process.env.PERSONA_FILE || join(process.cwd(), 'persona.md'),
  /** 只替换这一段（DSH 里人格前缀段的名字）。 */
  sectionName: PERSONA_PREFIX_SECTION,
  /** 安全闸：只替换以这串开头的人格段；空串 ⇒ 不过滤。 */
  requirePrefix: '',
  /** 换包 / 读失败时各记一行（不记每拍）。 */
  logPath: join(tmpdir(), 'persona-live.log'),
  /** 半写保护①：小于这个字节数不采信（0 ⇒ 关）。建议设成"你的包大小 × 0.6"。 */
  minBytes: 0,
  /** 半写保护②：必须含这几个字才算"像个完整包"（空串 ⇒ 关）。建议填版本行标签。 */
  mustContain: '',
};

function byteLen(text) {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * 注册装配钩子。
 * @param ctx - cordis 插件上下文（挂 profile 根层：作用域筛子对 root 监听者恒放行）。
 * @param config - 见 DEFAULTS。
 * @returns 插件卸载时的清理函数。
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) };
  const sectionName = typeof cfg.sectionName === 'string' && cfg.sectionName ? cfg.sectionName : PERSONA_PREFIX_SECTION;

  /** 上一份读成功的文本（读失败时兜底）。 */
  let lastGood = { text: '', mtimeMs: -1, size: -1 };
  /** 上一次报过的错误（同错不重复刷日志）。 */
  let lastError = '';

  const log = (line) => {
    try {
      appendFileSync(cfg.logPath, `${new Date().toISOString()} ${line}\n`, 'utf8');
    } catch {
      /* 日志写不了不挡主活 */
    }
  };

  /** 读包；mtime+size 没变就走缓存。任何异常都不抛，返回上一份好文本（可能为空串）。 */
  function readLive() {
    try {
      const st = statSync(cfg.file);
      if (!st.isFile()) throw Object.assign(new Error('不是文件'), { code: 'ENOTFILE' });
      if (lastGood.text && st.mtimeMs === lastGood.mtimeMs && st.size === lastGood.size) return lastGood.text;

      let text = readFileSync(cfg.file, 'utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      if (!text.trim()) throw Object.assign(new Error('空文件'), { code: 'EEMPTY' });

      /* 半写保护：拷贝不是原子的 —— 读到一个拷了一半的文件，比读到旧包坏得多。
         两道闸：字节下限 ＋ 必须含某个标记；不过就保留上一份好文本。 */
      const size = byteLen(text);
      if (cfg.minBytes > 0 && size < cfg.minBytes) {
        throw Object.assign(new Error(`太小（${size} B < ${cfg.minBytes} B）—— 可能是拷了一半`), { code: 'ETOOSMALL' });
      }
      if (typeof cfg.mustContain === 'string' && cfg.mustContain !== '' && !text.includes(cfg.mustContain)) {
        throw Object.assign(new Error(`缺「${cfg.mustContain}」—— 不像完整包`), { code: 'ENOTPACKAGE' });
      }

      if (!lastGood.text) log(`载入包 ${cfg.file} · ${size} B`);
      else if (lastGood.text !== text) log(`换包 → ${size} B（改后下一拍生效）`);

      lastGood = { text, mtimeMs: st.mtimeMs, size: st.size };
      lastError = '';
      return text;
    } catch (error) {
      const message = `${error?.code ?? 'ERR'} ${error?.message ?? error}`;
      if (message !== lastError) {
        lastError = message;
        log(`读取失败，保留上一份（${lastGood.text ? `${byteLen(lastGood.text)} B` : '无兜底'}）：${message}`);
      }
      return lastGood.text;
    }
  }

  ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
    const assembled = await next();
    if (cfg.enabled === false) return assembled;

    const sections = Array.isArray(assembled?.sections) ? assembled.sections : null;
    if (!sections) return assembled;

    const index = sections.findIndex((section) => section && section.name === sectionName);
    if (index < 0) return assembled;

    const head = typeof sections[index].text === 'string' ? sections[index].text : '';
    if (typeof cfg.requirePrefix === 'string' && cfg.requirePrefix !== '' && !head.startsWith(cfg.requirePrefix)) {
      return assembled;
    }

    const text = readLive();
    if (!text || text === head) return assembled;

    const replaced = sections.slice();
    replaced[index] = {
      ...sections[index],
      text,
      /* 包是原文，不该被当成模板：万一正文里出现 {{…}}，按字面渲染，别在这里抛 unknown prompt variable。 */
      ...(text.includes('{{') ? { interpolate: false } : {}),
    };
    return { ...assembled, sections: replaced };
  });

  return () => {
    lastGood = { text: '', mtimeMs: -1, size: -1 };
    lastError = '';
  };
}

export { DEFAULTS, PERSONA_PREFIX_SECTION };
