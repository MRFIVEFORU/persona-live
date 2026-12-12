/**
 * test.mjs —— persona-live 的离线自测（不碰任何真实文件：包全在 os.tmpdir() 的新目录里）
 *
 *   1. 正常替换：段名对得上、前缀对得上 ⇒ 换成盘上那份，别的段不动
 *   2. 相同文本不重建（否则每拍都 append 一条 system/message）
 *   3. 改盘 ⇒ 下一次 assemble 就换
 *   4. 前缀不匹配 ⇒ 一个字不换
 *   5. 读到空文件 ⇒ 保留上一份好文本（fail-safe）
 *   6. enabled:false ⇒ 不动
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { apply } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'persona-live-test-'));
const file = join(root, 'persona.md');
const SECTION = 'deployment:persona-prefix';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
  }
};

function mkCtx() {
  const h = {};
  return { h, ctx: { on: (ev, fn) => ((h[ev] ||= []).push(fn), undefined) } };
}

const PACK = '【我的包】\n第一段正文\n';
/** 装配结果：人格段此刻的文本来自 patch 里的静态串（以同一个标记开头 —— 安全闸就是这么认的）。 */
const assembly = (head = '【我的包】\n旧的注入文本') => ({
  sections: [
    { name: 'other-section', text: '别动我' },
    { name: SECTION, text: head },
  ],
});
const assembleOf = (h) => h['system-prompt/assemble'][0];

console.log('persona-live · 自测');

// ── 1/2/3 ─────────────────────────────────────────────────────────────────────
{
  writeFileSync(file, PACK, 'utf8');
  const { h, ctx } = mkCtx();
  const dispose = apply(ctx, {
    file,
    requirePrefix: '【我的包】',
    minBytes: 10,
    mustContain: '第一段正文',
    logPath: join(root, 'live.log'),
  });
  const assemble = assembleOf(h);

  const a1 = assembly();
  const out1 = await assemble(a1, {}, async () => a1);
  ok('换成盘上那份', out1.sections[1].text === PACK, JSON.stringify(out1.sections[1]));
  ok('别的段不动', out1.sections[0].text === '别动我');
  ok('原 assembly 未被就地改', a1.sections[1].text === '【我的包】\n旧的注入文本');

  const a2 = assembly();
  const out2 = await assemble(a2, {}, async () => a2);
  ok('同样输入 ⇒ 同样输出（幂等）', out2.sections[1].text === out1.sections[1].text);

  writeFileSync(file, PACK + '新加一行\n', 'utf8');
  const a3 = assembly();
  const out3 = await assemble(a3, {}, async () => a3);
  ok('改盘 ⇒ 下一次就换', out3.sections[1].text.includes('新加一行'));

  // ── 5. 空文件 ⇒ 保留上一份 ──
  writeFileSync(file, '', 'utf8');
  const a4 = assembly();
  const out4 = await assemble(a4, {}, async () => a4);
  ok('读到空文件 ⇒ 保留上一份好文本', out4.sections[1].text.includes('新加一行'));

  // ── 读到目录 ⇒ 保留上一份 ──
  const dirAsFile = join(root, 'adir');
  mkdirSync(dirAsFile, { recursive: true });
  const second = mkCtx();
  const dispose2 = apply(second.ctx, { file: dirAsFile, logPath: join(root, 'live2.log') });
  const a5 = assembly();
  const out5 = await assembleOf(second.h)(a5, {}, async () => a5);
  ok('目标是目录 ⇒ 原样放行（无兜底）', out5 === a5);
  dispose2();
  dispose();
}

// ── 4. 前缀不匹配 ─────────────────────────────────────────────────────────────
{
  writeFileSync(file, '【另一个包】\n不该被用的正文\n', 'utf8');
  const { h, ctx } = mkCtx();
  const dispose = apply(ctx, { file, requirePrefix: '【我的包】', logPath: join(root, 'live3.log') });
  const a = assembly('【另一个包】\n旧文本');
  const out = await assembleOf(h)(a, {}, async () => a);
  ok('前缀不匹配 ⇒ 一个字不换', out === a);
  dispose();
}

// ── 6. enabled:false ─────────────────────────────────────────────────────────
{
  writeFileSync(file, PACK, 'utf8');
  const { h, ctx } = mkCtx();
  const dispose = apply(ctx, { enabled: false, file, logPath: join(root, 'live4.log') });
  const a = assembly();
  const out = await assembleOf(h)(a, {}, async () => a);
  ok('enabled:false ⇒ 不动', out === a);
  dispose();
}

try {
  rmSync(root, { recursive: true, force: true });
} catch {
  /* 清不掉不影响结论 */
}
console.log(`\n${pass} 过 · ${fail} 败`);
process.exitCode = fail ? 1 : 0;
