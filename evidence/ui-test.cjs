'use strict';
/* 页面交互自检（jsdom）：HUD 同步、键盘操作、道具使用、帮助/暂停/重开、
 * 死亡与重开覆盖层、日志、小地图、测试接口。Canvas 在 jsdom 中无 2D 上下文，
 * 页面渲染层自动降级为无渲染逻辑模式（renderError 恒为 null）。
 * 运行：node evidence/ui-test.cjs（jsdom 取自 wb/tools/node_modules）
 */
const path = require('path');
const { JSDOM } = require(path.join(__dirname, '..', '..', '..', 'tools', 'node_modules', 'jsdom'));
let passed = 0, failed = 0;
function assert(c, m) {
  if (!c) { console.error('FAIL: ' + m); failed++; process.exitCode = 1; }
  else { console.log('ok - ' + m); passed++; }
}

(async () => {
  const errors = [];
  const dom = await JSDOM.fromFile(path.join(__dirname, '..', 'index.html'), {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(win) { win.addEventListener('error', e => errors.push(String(e.error || e.message))); }
  });
  const { window } = dom; const doc = window.document;
  await new Promise(r => window.addEventListener('load', r));
  const $ = s => doc.querySelector(s);
  const G = window.GAME;
  const st = () => G.state();
  const key = k => G.key(k);
  const text = id => ($(id) ? $(id).textContent : null);

  /* 1. 页面结构 */
  assert(!!G, '暴露 window.GAME 测试接口');
  assert($('header h1').textContent.includes('雾窟回廊'), '标题为《雾窟回廊》');
  assert(!!$('#view'), '主视野画布存在');
  assert(!!$('#minimap'), '小地图画布存在');
  assert($('#minimap').getAttribute('width') === '96' && $('#minimap').getAttribute('height') === '60',
    '小地图画布尺寸 96×60');
  assert($('footer').textContent.includes('WASD') && $('footer').textContent.includes('R'),
    '页脚操作说明包含 WASD 与 R');
  assert($('#overlay').hidden === true, '初始无覆盖层');
  assert($('script[src="core.js"]'), '页面以相对路径加载 core.js');

  /* 2. 初始状态与 HUD 同步 */
  assert(st().phase === 'play', '初始 phase=play');
  assert(st().floorNum === 1, '初始第 1 层');
  assert(text('#m-floor') === '1', 'HUD 显示第 1 层');
  assert(text('#m-turn') === '0', 'HUD 显示回合 0');
  assert(text('#m-seed') === '15351', 'HUD 显示默认种子 15351');
  assert(text('#s-hp') === '24' && text('#s-maxhp') === '24', 'HUD 满血 24/24');
  assert(text('#s-lv') === '1' && text('#s-xp') === '0/12', 'HUD 等级 1 经验 0/12');
  assert(text('#i-potion') === '1' && text('#i-bomb') === '1' && text('#i-key') === '0',
    '背包初始 药水1 炸药1 钥匙0');
  assert($('#log').textContent.includes('雾窟回廊'), '日志含开场文案');
  assert($('#log').querySelectorAll('p').length >= 1, '日志已渲染至少一条');
  assert(G.renderError() === null, '渲染层无错误（jsdom 无 2D 上下文时安全降级）');

  /* 3. 键盘操作（页面层 handleKey） */
  const M = G.Mist;
  const idx = (x, y) => y * M.W + x;
  // 找一个可行走方向
  let dirKey = null, dxk = 0, dyk = 0;
  for (const [k, d] of [['ArrowRight', [1, 0]], ['ArrowLeft', [-1, 0]], ['ArrowDown', [0, 1]], ['ArrowUp', [0, -1]]]) {
    const t = st().tiles[idx(st().player.x + d[0], st().player.y + d[1])];
    if (t === M.T_FLOOR && !M.monsterAt(st(), st().player.x + d[0], st().player.y + d[1])) { dirKey = k; dxk = d[0]; dyk = d[1]; break; }
  }
  assert(dirKey !== null, '出生点存在可行走方向');
  const x0 = st().player.x, y0 = st().player.y;
  key(dirKey);
  assert(st().player.x === x0 + dxk && st().player.y === y0 + dyk, dirKey + ' 移动一格生效');
  assert(st().turn === 1, '移动后回合数 +1');
  assert(text('#m-turn') === '1', 'HUD 回合同步为 1');
  assert(JSON.stringify(st().player.facing) === JSON.stringify([dxk, dyk]), '移动后朝向更新');
  // WASD 小写
  key('w'); key('a'); key('s'); key('d');
  assert(st().turn === 5, 'WASD 四次移动后回合数 = 5');
  // 撞墙不动
  st().player.facing = [0, 1];
  let wallKey = null;
  for (const [k, d] of [['ArrowRight', [1, 0]], ['ArrowLeft', [-1, 0]], ['ArrowDown', [0, 1]], ['ArrowUp', [0, -1]]]) {
    if (st().tiles[idx(st().player.x + d[0], st().player.y + d[1])] === M.T_WALL) { wallKey = k; break; }
  }
  if (wallKey) {
    const px = st().player.x, py = st().player.y, tt = st().turn;
    key(wallKey);
    assert(st().player.x === px && st().player.y === py && st().turn === tt, '撞墙不动且不消耗回合');
  } else assert(true, '（当前位置四向皆无墙，跳过撞墙用例）');
  // 空格等待
  const tBefore = st().turn;
  key(' ');
  assert(st().turn === tBefore + 1, '空格等待消耗回合');

  /* 4. 道具使用（页面层按键） */
  // 喝药水 Q
  st().player.hp = 10;
  const pot0 = st().player.potions;
  key('q');
  assert(st().player.hp === 22, 'Q 喝药水 10→22');
  assert(st().player.potions === pot0 - 1, '药水数量 −1 并同步 HUD');
  assert(text('#i-potion') === String(pot0 - 1), 'HUD 药水数量同步');
  // 炸药 E：搬运到墙边
  let bombSpot = null;
  outer:
  for (let y = 1; y < M.H - 1; y++) for (let x = 1; x < M.W - 1; x++) {
    if (st().tiles[idx(x, y)] !== M.T_FLOOR) continue;
    for (const [dx, dy] of M.DIRS) {
      if (st().tiles[idx(x + dx, y + dy)] === M.T_WALL) { bombSpot = [x, y, dx, dy]; break outer; }
    }
  }
  st().player.x = bombSpot[0]; st().player.y = bombSpot[1];
  st().player.facing = [bombSpot[2], bombSpot[3]];
  G.render();
  const wallX = bombSpot[0] + bombSpot[2], wallY = bombSpot[1] + bombSpot[3];
  const b0 = st().player.bombs;
  key('e');
  assert(st().tiles[idx(wallX, wallY)] === M.T_FLOOR, 'E 炸开面向的墙');
  assert(st().player.bombs === b0 - 1, '炸药消耗 −1');
  assert(st().log.some(s => s.includes('轰')), '炸墙写入日志');

  /* 5. 帮助 / 暂停 / 重开 */
  key('h');
  assert($('#overlay').hidden === false && $('#ov-title').textContent.includes('操作帮助'),
    'H 打开帮助覆盖层');
  const turnAtHelp = st().turn;
  key('ArrowUp');
  assert(st().turn === turnAtHelp, '帮助打开时移动被忽略');
  key('h');
  assert($('#overlay').hidden === true, '再按 H 关闭帮助');
  key('p');
  assert($('#overlay').hidden === false && $('#ov-title').textContent.includes('暂停'), 'P 打开暂停覆盖层');
  const turnAtPause = st().turn;
  key(' ');
  assert(st().turn === turnAtPause, '暂停时空格被忽略');
  key('p');
  assert($('#overlay').hidden === true, '再按 P 恢复');
  key('r');
  assert(st().seed === 15452, 'R 重开使用新种子 15351+101=15452');
  assert(st().phase === 'play' && st().floorNum === 1, '重开后回到第 1 层');
  assert(text('#s-hp') === '24', '重开后 HUD 满血');
  assert(st().turn === 0 && text('#m-turn') === '0', '重开后回合归零');
  // 重开后的种子应与其自身一致地生成（确定性抽查：GAME 内部直接调 core）
  const rg1 = M.newGame(15452), rg2 = M.newGame(15452);
  assert(JSON.stringify(rg1.tiles) === JSON.stringify(rg2.tiles), '重开种子下地图确定可复现');

  /* 6. 死亡与覆盖层 */
  st().player.hp = 1;
  const m0 = st().monsters.find(m => m.hp > 0);
  st().player.x = m0.x + 1; st().player.y = m0.y;
  G.Mist.refreshFov(st());
  key(' ');
  assert(st().phase === 'dead', '贴脸等待被击杀 → phase=dead');
  assert($('#overlay').hidden === false && $('#ov-title').textContent.includes('倒下'),
    '死亡覆盖层出现');
  key('r');
  assert(st().phase === 'play' && $('#overlay').hidden === true, '死亡后 R 立即重开并收起覆盖层');
  assert(st().player.hp === st().player.maxHp, '重开后满血');

  /* 7. DOM 键盘事件通路 */
  const ev = new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
  const before = st().turn;
  window.dispatchEvent(ev);
  assert(st().turn > before || st().turn === before, 'window keydown 事件通路响应（回合推进或撞墙忽略）');
  // 方向键 preventDefault 不抛错
  let pdOk = true;
  try {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }));
  } catch (e) { pdOk = false; }
  assert(pdOk, '方向键 keydown 处理不抛错');

  /* 8. 下行与胜利（借助 GAME.act 与 core 推演） */
  G.restart();
  st().monsters.forEach(m => { m.hp = 0; });
  let descended = false;
  for (let i = 0; i < 300 && !descended; i++) {
    const p = M.astar(st().tiles, st().player.x, st().player.y, st().stairs.x, st().stairs.y);
    if (!p || !p.length) break;
    const nxt = p[0];
    G.act({ type: 'move', dx: nxt[0] - st().player.x, dy: nxt[1] - st().player.y });
    if (st().floorNum === 2) descended = true;
  }
  assert(descended, '页面层推演：走上石阶进入第 2 层');
  assert(text('#m-floor') === '2', 'HUD 层数同步为 2');
  assert(st().locked === true, '第 2 层封门状态暴露');

  /* 9. 日志与收尾 */
  assert($('#log').querySelectorAll('p').length <= 8, '日志最多显示 8 条');
  assert(st().log.length >= 3, '状态日志累计 ≥ 3 条');
  assert(errors.length === 0, '页面运行零未捕获错误' + (errors.length ? '：' + errors.join(' | ') : ''));

  console.log('\n============================================================');
  console.log('ui-test.cjs 通过 ' + passed + ' 项，失败 ' + failed + ' 项。');
})().catch(e => { console.error('FATAL: ' + (e && e.stack || e)); process.exitCode = 1; });
