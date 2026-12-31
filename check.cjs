'use strict';
/* ============================================================================
 * 《雾窟回廊》 check.cjs —— 基础断言（Node 内置模块，零第三方依赖）
 * 运行：node check.cjs
 * 覆盖：源码洁净度 / 确定性随机源 / 地牢生成结构与连通性 / FOV 对称性 /
 *       LOS / A* 最优性 / 伤害经验公式 / 回合状态机剧本化推演
 * ========================================================================== */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('./core.js');
let passed = 0;
function ok(c, m) { assert.ok(c, m); passed++; }
function eq(a, b, m) { assert.deepStrictEqual(a, b, m + '（实际 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b) + '）'); passed++; }
const idx = (x, y) => y * C.W + x;
const R = C.RULES;

/* ============================== A. 源码洁净度 ============================== */
console.log('\n[A. 源码洁净度]');
{
  const coreSrc = fs.readFileSync(path.join(__dirname, 'core.js'), 'utf8');
  const idxSrc = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const saSrc = fs.existsSync(path.join(__dirname, 'standalone.html'))
    ? fs.readFileSync(path.join(__dirname, 'standalone.html'), 'utf8') : null;
  ok(!/Math\.random/.test(coreSrc), 'core.js 不使用不确定随机源');
  ok(!/Date\.now|new Date\(/.test(coreSrc), 'core.js 不读取系统时钟');
  ok(!/window\.|document\.|getElementById|querySelector/.test(coreSrc), 'core.js 不触碰 DOM');
  ok(coreSrc.includes("typeof module === 'object' && module.exports"), 'core.js 为 UMD 双端自包含');
  ok(/typeof module === 'object' && module\.exports/.test(coreSrc), 'core.js 支持 CommonJS 导出');
  ok(/root\.Mist = factory\(\)/.test(coreSrc), 'core.js 支持浏览器全局导出');
  ok(!/<img|@font-face|<link\s/.test(idxSrc), 'index.html 零图片 / 零字体 / 零外链样式');
  ok(!/https?:\/\//.test(idxSrc), 'index.html 不含任何 http(s) 外链');
  ok(/<script src="core\.js">/.test(idxSrc), 'index.html 以相对路径加载 core.js');
  ok(/<canvas id="view"/.test(idxSrc), 'index.html 含主视野画布 view');
  ok(/<canvas id="minimap"/.test(idxSrc), 'index.html 含小地图画布 minimap');
  ok(/window\.GAME\s*=/.test(idxSrc), 'index.html 暴露 GAME 测试接口');
  ok(/390|max-width:\s*700px/.test(idxSrc), 'index.html 含窄屏自适应媒体查询');
  if (saSrc) {
    ok(!/https?:\/\//.test(saSrc), 'standalone.html 不含任何 http(s) 外链');
    ok(!/<script src=/.test(saSrc), 'standalone.html 零外置脚本（全部内联）');
    ok(saSrc.includes('《雾窟回廊》 core.js') || /UMD/.test(saSrc), 'standalone.html 已内联 core.js 内核');
  }
}

/* ============================== B. 确定性随机源 ============================== */
console.log('\n[B. 确定性随机源]');
{
  // 独立重算 mulberry32 序列（本文件内重新实现，不调用 core 的实现）
  function twinMulberry(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const seeds = [0, 1, 15351, 4294967295, 20261231];
  for (const sd of seeds) {
    const a = C.makeRng(sd), b = twinMulberry(sd);
    let match = true;
    for (let i = 0; i < 64; i++) if (a() !== b()) { match = false; break; }
    ok(match, 'seed=' + sd + ' 的前 64 个输出与独立重算一致');
  }
  const r1 = C.makeRng(42), r2 = C.makeRng(42);
  eq(r1(), r2(), '同种子两实例首值相同');
  const vals = [C.makeRng(1)(), C.makeRng(2)(), C.makeRng(3)()];
  ok(new Set(vals).size === 3, '不同种子首值互不相同');
  let inRange = true, exactInt = true;
  const rr = C.makeRng(9);
  for (let i = 0; i < 500; i++) {
    const v = C.rngInt(rr, -2, 5);
    if (v < -2 || v > 5) inRange = false;
    if (!Number.isInteger(v)) exactInt = false;
  }
  ok(inRange, 'rngInt(−2,5) 500 次全部在区间内');
  ok(exactInt, 'rngInt 输出全部为整数');
  const r3 = C.makeRng(5);
  ok(C.rngInt(r3, 3, 3) === 3, 'rngInt 单点区间 [3,3] 恒为 3');
  ok(C.makeRng(1 << 30)() >= 0 && C.makeRng(1 << 30)() < 1, 'rng 输出 ∈ [0,1)');
}

/* ============================== C. 地牢生成 ============================== */
console.log('\n[C. 地牢生成：结构 / 连通性 / 确定性]');
{
  const SEEDS = [15351, 7, 100, 999, 20261231, 31415926];
  for (const sd of SEEDS) {
    for (let f = 1; f <= C.MAX_FLOOR; f++) {
      const g1 = C.genDungeon(sd, f), g2 = C.genDungeon(sd, f);
      ok(JSON.stringify(g1.tiles) === JSON.stringify(g2.tiles), 'seed=' + sd + ' floor=' + f + ' 两次生成瓦片图完全一致');
      const walls = g1.tiles.filter(t => t === C.T_WALL).length;
      ok(g1.tiles.length === C.W * C.H, 'seed=' + sd + ' floor=' + f + ' 瓦片数 = 48×30');
      ok(walls > g1.tiles.length * 0.4, 'seed=' + sd + ' floor=' + f + ' 墙体占比 > 40%（实为 ' +
        (100 * walls / g1.tiles.length).toFixed(1) + '%）');
      ok(g1.rooms.length >= 6, 'seed=' + sd + ' floor=' + f + ' 房间数 ≥ 6（实为 ' + g1.rooms.length + '）');
      // 外圈必为墙
      let borderWall = true;
      for (let x = 0; x < C.W; x++) if (g1.tiles[idx(x, 0)] !== C.T_WALL || g1.tiles[idx(x, C.H - 1)] !== C.T_WALL) borderWall = false;
      for (let y = 0; y < C.H; y++) if (g1.tiles[idx(0, y)] !== C.T_WALL || g1.tiles[idx(C.W - 1, y)] !== C.T_WALL) borderWall = false;
      ok(borderWall, 'seed=' + sd + ' floor=' + f + ' 地图外圈全部为墙');
      // 连通性：所有非墙瓦片从 start 可达（封门视作可通行 → 全图连通）
      const dist = C.bfsDist(g1.tiles, g1.start.x, g1.start.y);
      let unreachable = 0;
      for (let i = 0; i < g1.tiles.length; i++)
        if (g1.tiles[i] !== C.T_WALL && dist[i] < 0) unreachable++;
      ok(unreachable === 0, 'seed=' + sd + ' floor=' + f + ' 非墙瓦片 100% 连通（不可达 ' + unreachable + '）');
      ok(dist[idx(g1.stairs.x, g1.stairs.y)] > 0, 'seed=' + sd + ' floor=' + f + ' 楼梯从起点可达');
      ok(g1.tiles[idx(g1.stairs.x, g1.stairs.y)] === C.T_STAIRS, 'seed=' + sd + ' floor=' + f + ' 楼梯瓦片类型正确');
      // 楼梯房 = 距离最远房间的中心
      let best = -1, arg = 0;
      g1.rooms.forEach((r, k) => {
        const cx = r.x + (r.w >> 1), cy = r.y + (r.h >> 1);
        const d = (cx - g1.start.x) ** 2 + (cy - g1.start.y) ** 2;
        if (d > best) { best = d; arg = k; }
      });
      ok(g1.stairs.x === g1.rooms[arg].x + (g1.rooms[arg].w >> 1) &&
         g1.stairs.y === g1.rooms[arg].y + (g1.rooms[arg].h >> 1), 'seed=' + sd + ' floor=' + f + ' 楼梯位于最远房间中心');
      // 怪物与道具
      ok(g1.monsters.length === R.monsterCounts[f - 1], 'seed=' + sd + ' floor=' + f + ' 怪物数 = ' + R.monsterCounts[f - 1]);
      ok(g1.items.filter(i => i.type === 'potion').length === R.potionsPerFloor, 'seed=' + sd + ' floor=' + f + ' 药水 ×2');
      ok(g1.items.filter(i => i.type === 'bomb').length === R.bombsPerFloor, 'seed=' + sd + ' floor=' + f + ' 炸药 ×1');
      ok(g1.items.filter(i => i.type === 'key').length === (R.keyFloors.includes(f) ? 1 : 0),
        'seed=' + sd + ' floor=' + f + ' 钥匙数量符合规则');
      // 摆放合法性
      let placeOk = true;
      const occupied = new Set();
      g1.monsters.forEach(m => {
        const k = idx(m.x, m.y);
        if (g1.tiles[k] !== C.T_FLOOR || occupied.has(k)) placeOk = false;
        occupied.add(k);
      });
      g1.items.forEach(it => {
        const k = idx(it.x, it.y);
        if (g1.tiles[k] !== C.T_FLOOR || occupied.has(k)) placeOk = false;
        occupied.add(k);
      });
      ok(placeOk, 'seed=' + sd + ' floor=' + f + ' 怪物 / 道具均在互不重叠的地板上');
      // 起点安全圈
      let safe = true;
      g1.monsters.forEach(m => {
        const d = Math.hypot(m.x - g1.start.x, m.y - g1.start.y);
        if (d < R.spawnMinDist) safe = false;
      });
      ok(safe, 'seed=' + sd + ' floor=' + f + ' 怪物出生点距起点 ≥ ' + R.spawnMinDist + ' 格');
      // 封门：floor≥2 时楼梯房被门封死（不开门不可达），开门后可达
      if (f >= 2) {
        ok(g1.doorTiles.length >= 1, 'seed=' + sd + ' floor=' + f + ' 存在封门（' + g1.doorTiles.length + ' 扇）');
        const blocked = C.bfsDist(g1.tiles, g1.start.x, g1.start.y, (x, y, t) => t === C.T_DOOR);
        ok(blocked[idx(g1.stairs.x, g1.stairs.y)] < 0, 'seed=' + sd + ' floor=' + f + ' 不开锁时楼梯不可达');
        g1.doorTiles.forEach(d => ok(g1.tiles[idx(d.x, d.y)] === C.T_DOOR, 'seed=' + sd + ' floor=' + f + ' 封门瓦片 (' + d.x + ',' + d.y + ') 类型为门'));
      } else {
        ok(g1.doorTiles.length === 0, 'seed=' + sd + ' floor=1 无封门');
      }
      // 种子不同 ⇒ 地图不同（抽查 3 组）
    }
  }
  const a1 = C.genDungeon(15351, 1), a2 = C.genDungeon(15352, 1);
  ok(JSON.stringify(a1.tiles) !== JSON.stringify(a2.tiles), '不同种子生成不同地图');
  ok(C.genDungeon(15351, 2).tiles.join('') !== C.genDungeon(15351, 1).tiles.join(''), '同种子不同层生成不同地图');
}

/* ============================== D. FOV 与 LOS ============================== */
console.log('\n[D. FOV 对称性 / LOS]');
{
  const rr = C.makeRng(777);
  let asymPairs = 0, checkedCells = 0, radiusViolations = 0, originMissing = 0;
  for (let s = 0; s < 20; s++) {
    for (let f = 1; f <= 3; f++) {
      const g = C.genDungeon(rr() < 0.5 ? s : s + 5000, f);
      const ox = g.start.x, oy = g.start.y;
      const vis = C.computeFov(g.tiles, ox, oy, R.fovRadius);
      if (!vis[idx(ox, oy)]) originMissing++;
      for (let y = 0; y < C.H; y++) for (let x = 0; x < C.W; x++) {
        if (!vis[idx(x, y)]) continue;
        checkedCells++;
        const dx = x - ox, dy = y - oy;
        if (dx * dx + dy * dy >= R.fovRadius * R.fovRadius) radiusViolations++;
        if (!C.computeFov(g.tiles, x, y, R.fovRadius)[idx(ox, oy)]) asymPairs++;
      }
    }
  }
  ok(asymPairs === 0, '60 张地图全部可见格 ' + checkedCells + ' 个零不对称（反方向均可见）');
  ok(radiusViolations === 0, '可见格均在半径 ' + R.fovRadius + ' 内（越界 ' + radiusViolations + '）');
  ok(originMissing === 0, '原点恒可见');
  // 对称性双向普查：可见格两两互见（抽查每图 12 个可见格的有序对）
  let pairBad = 0, pairCount = 0;
  {
    const g = C.genDungeon(15351, 2);
    const vis = C.computeFov(g.tiles, g.start.x, g.start.y, R.fovRadius);
    const cells = [];
    for (let y = 0; y < C.H; y++) for (let x = 0; x < C.W; x++) if (vis[idx(x, y)]) cells.push([x, y]);
    const stride = Math.max(1, Math.floor(cells.length / 12));
    for (let i = 0; i < cells.length; i += stride) {
      for (let j = i; j < cells.length; j += stride) {
        const [ax, ay] = cells[i], [bx, by] = cells[j];
        const ab = C.computeFov(g.tiles, ax, ay, R.fovRadius)[idx(bx, by)];
        const ba = C.computeFov(g.tiles, bx, by, R.fovRadius)[idx(ax, ay)];
        pairCount++;
        if (ab !== ba) pairBad++;
      }
    }
  }
  ok(pairBad === 0, '可见格两两互见：' + pairCount + ' 个有序对双向一致');
  // 手工地图：封闭房间
  const room = () => {
    const t = new Array(C.W * C.H).fill(C.T_WALL);
    for (let y = 10; y <= 16; y++) for (let x = 10; x <= 20; x++) t[idx(x, y)] = C.T_FLOOR;
    return t;
  };
  {
    const t = room();
    const vis = C.computeFov(t, 12, 12, 8);
    ok(vis[idx(19, 15)] === 1, '封闭房间内对角可见');
    ok(vis[idx(10, 16)] === 1 && vis[idx(19, 10)] === 1, '房间角落可见');
    ok(vis[idx(9, 12)] === 0, '墙外不可见');
    ok(vis[idx(25, 25)] === 0, '远处墙体不可见');
    // 廊道遮挡
    const t2 = room();
    t2[idx(15, 13)] = C.T_WALL;
    const vis2 = C.computeFov(t2, 12, 13, 8);
    ok(vis2[idx(16, 13)] === 0, '单墙遮挡后方直线格');
    ok(vis2[idx(15, 12)] === 1 || vis2[idx(15, 14)] === 1, '墙格本身或其旁可见（雾中标记墙）');
    // 对称性：遮挡情境下依然对称
    let symBad = 0;
    for (let y = 10; y <= 16; y++) for (let x = 10; x <= 20; x++) {
      if (!vis2[idx(x, y)]) continue;
      if (!C.computeFov(t2, x, y, 8)[idx(12, 13)]) symBad++;
    }
    ok(symBad === 0, '遮挡情境下 FOV 依然严格对称');
    // LOS 直线与遮挡
    ok(C.los(t, 12, 12, 20, 12) === true, '直线 LOS 通畅');
    ok(C.los(t2, 12, 13, 18, 13) === false, 'LOS 被墙阻断');
    ok(C.los(t, 12, 12, 12, 12) === true, '零距离 LOS 为真');
    // 门是不透明体
    const t3 = room();
    t3[idx(20, 13)] = C.T_DOOR;
    ok(C.isOpaqueTile(C.T_DOOR) === true, '门为不透明体');
    ok(C.computeFov(t3, 19, 13, 8)[idx(19, 13)] === 1, '门前可见');
  }
}

/* ============================== E. A* 寻路 ============================== */
console.log('\n[E. A* 寻路最优性 / 合法性]');
{
  const rr = C.makeRng(31415);
  let optimalBad = 0, invalid = 0, nullAgree = 0, pairs = 0;
  for (let s = 0; s < 6; s++) {
    const g = C.genDungeon(9000 + s, (s % 3) + 1);
    const passable = (x, y) => g.tiles[idx(x, y)] !== C.T_WALL;
    const dist = C.bfsDist(g.tiles, g.start.x, g.start.y);
    const reach = [];
    for (let i = 0; i < g.tiles.length; i++) if (dist[i] > 0) reach.push(i);
    for (let k = 0; k < 8; k++) {
      const target = reach[Math.floor(rr() * reach.length)];
      const tx = target % C.W, ty = Math.floor(target / C.W);
      const p = C.astar(g.tiles, g.start.x, g.start.y, tx, ty);
      pairs++;
      if (!p) { if (dist[target] > 0) optimalBad++; else nullAgree++; continue; }
      if (p.length !== dist[target]) optimalBad++;
      let px = g.start.x, py = g.start.y, okPath = true;
      for (const [sx, sy] of p) {
        if (Math.abs(sx - px) + Math.abs(sy - py) !== 1 || !passable(sx, sy)) okPath = false;
        px = sx; py = sy;
      }
      if (!(px === tx && py === ty)) okPath = false;
      if (!okPath) invalid++;
    }
  }
  ok(optimalBad === 0, pairs + ' 组随机起终点 A* 路径长全部等于 BFS 最短距离');
  ok(invalid === 0, 'A* 路径步进全部合法（相邻 + 可通行 + 终点正确）');
  // 门阻挡下的 A*
  {
    const g = C.genDungeon(15351, 2);
    const pLocked = C.astar(g.tiles, g.start.x, g.start.y, g.stairs.x, g.stairs.y, (x, y, t) => t === C.T_DOOR);
    ok(pLocked === null, '封门视为阻挡时楼梯不可达（A* 返回 null）');
    const pOpen = C.astar(g.tiles, g.start.x, g.start.y, g.stairs.x, g.stairs.y);
    ok(Array.isArray(pOpen) && pOpen.length > 0, '门可通行时 A* 给出路径');
  }
  const one = new Array(C.W * C.H).fill(C.T_WALL);
  one[idx(3, 3)] = C.T_FLOOR; one[idx(4, 3)] = C.T_FLOOR; one[idx(5, 3)] = C.T_FLOOR;
  eq(C.astar(one, 3, 3, 3, 3), [], 'A* 起点=终点返回空路径');
  ok(C.astar(one, 3, 3, 30, 20) === null, 'A* 目标不可达返回 null');
  ok(C.astar(one, 3, 3, 5, 3), '三格直线 A* 可达');
  const dd = C.bfsDist(one, 3, 3);
  eq(dd[idx(5, 3)], 2, 'BFS 距离场：直线两步');
  eq(dd[idx(6, 3)], -1, 'BFS 距离场：不可达为 −1');
}

/* ============================== F. 公式 ============================== */
console.log('\n[F. 伤害 / 经验 / 恢复公式]');
{
  // 伤害公式与独立重算逐点穷举
  let dmgBad = 0, count = 0;
  for (let atk = 1; atk <= 24; atk++) for (let def = 0; def <= 12; def++) for (let v = -1; v <= 1; v++) {
    const got = C.damage(atk, def, v);
    const want = Math.max(1, atk - def + v);
    count++;
    if (got !== want) dmgBad++;
  }
  ok(dmgBad === 0, '伤害公式 ' + count + ' 组穷举与独立重算一致');
  ok(C.damage(1, 30, -1) === 1, '伤害下限钳制为 1（atk−def+v = −30）');
  ok(C.damage(10, 0, 1) === 11, '无防御满加值伤害 = 11');
  ok(C.damage(10, 10, 0) === 1, '攻防相抵保底 1 点');
  ok(C.damage(5, 3, 0) === 2, '常规伤害 = 攻−防');
  // 升级曲线
  eq(C.xpNextFor(1), 12, '1 级升级所需经验 12');
  eq(C.xpNextFor(2), 16, '2 级升级所需经验 16');
  eq(C.xpNextFor(3), 20, '3 级升级所需经验 20');
  let curveOk = true;
  for (let lv = 1; lv <= 20; lv++) if (C.xpNextFor(lv) !== R.xpBase + lv * R.xpStep) curveOk = false;
  ok(curveOk, '升级曲线 xpNext(L)=8+4L 对 L=1..20 全部成立');
  eq(C.potionHeal(10, 24), 22, '药水回复 = min(上限, hp+12)');
  eq(C.potionHeal(20, 24), 24, '药水不超上限');
  eq(C.potionHeal(24, 24), 24, '满血喝药不变');
  // 常量表
  eq(C.MONSTERS.rat, { id: 'rat', name: '灰鼠', ch: 'r', hp: 5, atk: 3, def: 0, xp: 3 }, '灰鼠属性表');
  eq(C.MONSTERS.bat, { id: 'bat', name: '石蝠', ch: 'b', hp: 8, atk: 4, def: 0, xp: 5 }, '石蝠属性表');
  eq(C.MONSTERS.skeleton, { id: 'skeleton', name: '骷髅', ch: 's', hp: 14, atk: 6, def: 1, xp: 9 }, '骷髅属性表');
  eq(C.MONSTERS.ogre, { id: 'ogre', name: '窟主', ch: 'O', hp: 26, atk: 9, def: 2, xp: 16 }, '窟主属性表');
  eq(R.playerHp, 24, '玩家初始生命 24');
  eq(R.playerAtk, 5, '玩家初始攻击 5');
  eq(R.playerDef, 1, '玩家初始防御 1');
  eq(R.fovRadius, 8, 'FOV 半径 8');
  eq(R.nextSeedStep, 101, '重开种子步进 101');
  eq(C.MONSTERS.skeleton.atk - C.MONSTERS.rat.def, 6, '骷髅对玩家保底伤害推导可用');
}

/* ============================== G. 回合状态机剧本化推演 ============================== */
console.log('\n[G. 回合状态机（剧本化推演）]');
{
  const st = C.newGame(15351);
  ok(st.phase === 'play', '新对局 phase=play');
  ok(st.floorNum === 1, '新对局从第 1 层开始');
  eq(st.player.hp, 24, '初始生命 24');
  eq(st.player.level, 1, '初始等级 1');
  eq(st.player.potions, 1, '初始药水 1');
  eq(st.player.bombs, 1, '初始炸药 1');
  ok(st.monsters.length === 7, '第 1 层怪物 7 只');
  // 撞墙：位置不动、不消耗回合
  let wallDir = null;
  for (const [dx, dy] of C.DIRS) {
    if (st.tiles[idx(st.player.x + dx, st.player.y + dy)] === C.T_WALL) { wallDir = [dx, dy]; break; }
  }
  if (wallDir) {
    const x0 = st.player.x, y0 = st.player.y, t0 = st.turn;
    C.doTurn(st, { type: 'move', dx: wallDir[0], dy: wallDir[1] });
    eq([st.player.x, st.player.y, st.turn], [x0, y0, t0], '撞墙不动且不消耗回合');
  } else ok(true, '（该出生点四向皆可走，跳过撞墙用例）');
  // 等待消耗回合
  const t1 = st.turn;
  C.doTurn(st, { type: 'wait' });
  ok(st.turn === t1 + 1, '等待消耗 1 回合');
  // 剧本化自动试玩：清空怪物聚焦下行逻辑，沿 A* 朝楼梯走
  const st2 = C.newGame(20261231);
  st2.monsters.forEach(m => { m.hp = 0; });
  let steps = 0, descended = false;
  for (let i = 0; i < 200 && !descended; i++) {
    if (st2.phase !== 'play') break;
    const p = C.astar(st2.tiles, st2.player.x, st2.player.y, st2.stairs.x, st2.stairs.y);
    if (!p || !p.length) break;
    const nxt = p[0];
    const dx = nxt[0] - st2.player.x, dy = nxt[1] - st2.player.y;
    C.doTurn(st2, { type: 'move', dx, dy });
    steps++;
    if (st2.floorNum === 2) { descended = true; }
  }
  ok(descended, '剧本化推演 ' + steps + ' 步内走上石阶进入第 2 层');
  ok(st2.floorNum === 2, '下行后 floorNum=2');
  ok(st2.log.some(s => s.includes('第 2 层')), '日志记录下行事件');
  // 钥匙与封门
  ok(st2.locked === true, '第 2 层封门生效');
  // 炸药开墙：把玩家安置到任意一面墙旁（出生点未必邻墙，搬运保证用例确定性）
  const st3 = C.newGame(15351);
  let bombPos = null, bombDir = null;
  outer:
  for (let y = 1; y < C.H - 1; y++) for (let x = 1; x < C.W - 1; x++) {
    if (st3.tiles[idx(x, y)] !== C.T_FLOOR) continue;
    for (const [dx, dy] of C.DIRS) {
      if (st3.tiles[idx(x + dx, y + dy)] === C.T_WALL) { bombPos = [x, y]; bombDir = [dx, dy]; break outer; }
    }
  }
  st3.player.x = bombPos[0]; st3.player.y = bombPos[1];
  C.refreshFov(st3);
  ok(bombDir !== null, '找到邻墙站位（供炸药用例）');
  const tBefore = st3.tiles[idx(st3.player.x + bombDir[0], st3.player.y + bombDir[1])];
  const rBomb = C.doTurn(st3, { type: 'bomb', dx: bombDir[0], dy: bombDir[1] });
  ok(rBomb.events.some(e => e.kind === 'bomb'), '炸药事件触发');
  ok(st3.tiles[idx(st3.player.x + bombDir[0], st3.player.y + bombDir[1])] === C.T_FLOOR, '墙被炸成地板');
  eq(st3.player.bombs, 0, '炸药消耗后归零');
  ok(C.bfsDist(st3.tiles, st3.player.x, st3.player.y)[idx(st3.player.x + bombDir[0], st3.player.y + bombDir[1])] === 1, '炸开的缺口立即可通行');
  // 喝药水
  const st4 = C.newGame(15351);
  st4.player.hp = 10;
  const rPotion = C.doTurn(st4, { type: 'potion' });
  eq(st4.player.hp, 22, '喝药水 10+12=22');
  eq(st4.player.potions, 0, '药水消耗');
  ok(rPotion.events.some(e => e.kind === 'heal' && e.amount === 12), '回复量事件 = 12');
  // 无药水提示
  const rP2 = C.doTurn(st4, { type: 'potion' });
  ok(!rP2.acted, '无药水时不消耗回合');
  ok(st4.log[state4logTail(st4)].includes('没有药水'), '无药水时给出日志提示');
  function state4logTail(s) { return s.log.length - 1; }
  // 战斗：制造贴脸怪并推演伤害区间
  const st5 = C.newGame(15351);
  const m0 = st5.monsters[0];
  st5.player.x = m0.x + 1; st5.player.y = m0.y;
  C.refreshFov(st5);
  const hpBefore = m0.hp;
  const rHit = C.doTurn(st5, { type: 'move', dx: -1, dy: 0 });
  ok(rHit.events.some(e => e.kind === 'playerHit'), '贴脸移动触发攻击');
  ok(m0.hp < hpBefore || m0.hp <= 0, '怪物掉血');
  const dmgDealt = hpBefore - m0.hp;
  const want = Math.max(1, C.MONSTERS[m0.type].atk !== undefined ? st5.player.atk - C.MONSTERS[m0.type].def : 0);
  ok(dmgDealt >= Math.max(1, st5.player.atk - C.MONSTERS[m0.type].def - 1) &&
     dmgDealt <= Math.max(1, st5.player.atk - C.MONSTERS[m0.type].def + 1),
     '实际伤害 ' + dmgDealt + ' 落在公式区间 [max(1,攻−防−1), max(1,攻−防+1)]');
  // 反击：等待让怪物打玩家
  const st6 = C.newGame(7);
  const m6 = st6.monsters[0];
  st6.player.x = m6.x + 1; st6.player.y = m6.y;
  C.refreshFov(st6);
  const pHP0 = st6.player.hp;
  const p = C.astar(st6.tiles, st6.player.x, st6.player.y, st6.player.x, st6.player.y);
  C.doTurn(st6, { type: 'wait' });
  ok(st6.player.hp < pHP0, '玩家贴脸怪物时等待会挨打（' + (pHP0 - st6.player.hp) + ' 伤害）');
  const realDmg = pHP0 - st6.player.hp;
  ok(realDmg >= Math.max(1, C.MONSTERS[m6.type].atk - 1 - 1) &&
     realDmg <= Math.max(1, C.MONSTERS[m6.type].atk - 1 + 1),
     '反击伤害落在怪物公式区间（怪攻 ' + C.MONSTERS[m6.type].atk + '）');
  // 死亡与重开
  const st7 = C.newGame(15351);
  st7.player.hp = 1;
  const m7 = st7.monsters[0];
  st7.player.x = m7.x + 1; st7.player.y = m7.y;
  C.refreshFov(st7);
  C.doTurn(st7, { type: 'wait' });
  ok(st7.phase === 'dead' && st7.player.hp === 0, '生命归零进入死亡状态');
  ok(C.nextRunSeed(st7) === (15351 + 101) >>> 0, '重开种子 = 旧种子 + 101');
  const st8 = C.restart(st7);
  ok(st8.phase === 'play' && st8.floorNum === 1, '重开后回到第 1 层 play 状态');
  eq(st8.seed, (15351 + 101) >>> 0, '重开使用确定性新种子');
  eq(st8.player.hp, 24, '重开后满血');
  // 胜利路径（直接搬运到第 3 层楼梯格）
  const st9 = C.newGame(15351);
  C.enterFloor(st9, 3);
  st9.monsters.forEach(m => { m.hp = 0; });
  ok(st9.locked === true, '第 3 层同样封门');
  // 解锁推演：给钥匙后走到门前开门
  st9.player.keys = 1;
  const doorPos = st9.doorTiles[0];
  {
    // 每步重新规划（怪物会游荡挡路），走到与封门相邻处，再开门
    let adjacent = false;
    for (let i = 0; i < 300 && !adjacent && st9.phase === 'play'; i++) {
      const ddx = doorPos.x - st9.player.x, ddy = doorPos.y - st9.player.y;
      if (Math.abs(ddx) + Math.abs(ddy) === 1) { adjacent = true; break; }
      const pf = C.astar(st9.tiles, st9.player.x, st9.player.y, doorPos.x, doorPos.y);
      if (!pf || !pf.length) break;
      const nxt = pf[0];
      C.doTurn(st9, { type: 'move', dx: nxt[0] - st9.player.x, dy: nxt[1] - st9.player.y });
    }
    ok(adjacent, '持铜钥匙沿 A* 走到封门旁（推演 ≤300 步）');
    if (adjacent) {
      const ddx = doorPos.x - st9.player.x, ddy = doorPos.y - st9.player.y;
      C.doTurn(st9, { type: 'move', dx: ddx, dy: ddy });
    }
  }
  ok(st9.locked === false, '钥匙开锁后 locked=false');
  ok(st9.tiles[idx(doorPos.x, doorPos.y)] === C.T_FLOOR, '门格变为地板');
  eq(st9.player.keys, 0, '钥匙消耗');
  const dOpen = C.bfsDist(st9.tiles, st9.player.x, st9.player.y);
  ok(dOpen[idx(st9.stairs.x, st9.stairs.y)] > 0, '开锁后楼梯可达');
  // 走上出口 → 胜利（每步重新规划）
  {
    let won = false;
    for (let i = 0; i < 300 && !won && st9.phase === 'play'; i++) {
      if (st9.player.x === st9.stairs.x && st9.player.y === st9.stairs.y) break;
      const pf = C.astar(st9.tiles, st9.player.x, st9.player.y, st9.stairs.x, st9.stairs.y);
      if (!pf || !pf.length) break;
      const nxt = pf[0];
      C.doTurn(st9, { type: 'move', dx: nxt[0] - st9.player.x, dy: nxt[1] - st9.player.y });
      if (st9.phase === 'win') won = true;
    }
    ok(won, '踏上第 3 层出口后 phase=win');
    ok(st9.log.some(s => s.includes('走出')), '胜利写入日志');
  }
  // 战利品拾取推演（清空怪物保证剧本确定性，聚焦拾取逻辑本身）
  const stA = C.newGame(31337);
  stA.monsters.forEach(m => { m.hp = 0; });
  {
    let picked = false;
    for (let i = 0; i < 300 && !picked && stA.phase === 'play'; i++) {
      if (stA.player.potions > C.RULES.startPotions) { picked = true; break; }
      const pot = stA.items.find(it2 => it2.type === 'potion');
      const pf = C.astar(stA.tiles, stA.player.x, stA.player.y, pot.x, pot.y);
      if (!pf || !pf.length) break;
      const nxt = pf[0];
      C.doTurn(stA, { type: 'move', dx: nxt[0] - stA.player.x, dy: nxt[1] - stA.player.y });
    }
    ok(picked, '清场后沿 A* 推演至拾取药水');
  }
  ok(stA.items.filter(i => i.type === 'potion').length === C.RULES.potionsPerFloor - 1, '药水被拾取（剩余 1）');
  ok(stA.player.potions === C.RULES.startPotions + 1, '背包药水 +1');
  ok(stA.log.some(s => s.includes('药水')), '拾取写入日志');
}

console.log('\n============================================================');
console.log('check.cjs 通过 ' + passed + ' 项断言，0 失败。');
process.exitCode = 0;
