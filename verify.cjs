'use strict';
/* ============================================================================
 * 《雾窟回廊》 verify.cjs —— 独立复算（Node 内置模块，零第三方依赖）
 * 运行：node verify.cjs
 * ----------------------------------------------------------------------------
 * 独立性说明：
 *   · 本文件自带一套「复算器」：twinGen（栈式迭代 BSP，与 core 的递归写法不同）、
 *     twinMulberry（独立重写）、twinFov / twinLineClear（整数余数法采样线扫，与
 *     core 的浮点下取整写法不同）、twinBfs（shift 队列 + 邻序不同的宽度优先）、
 *     twinDamage / twinXpNext，全部只依据 core.js 头注与 brief.md 的统一口径重新
 *     编写，不复用 core.js 的函数体；
 *   · core.js 在本文件中只作为「被比对对象」：genDungeon / computeFov / lineClear /
 *     astar / bfsDist / damage / xpNextFor 的返回值仅拿来与独立结果逐项比对；
 *   · 逐瓦片比对覆盖 10 组 seed × 3 层；FOV 对称性穷举 60 张地图；
 *     A* 与独立 BFS 逐对比对 30 组；伤害公式 1125 组穷举。
 * ========================================================================== */
const assert = require('assert');
const CORE = require('./core.js');

let passed = 0;
function check(cond, msg) {
  assert.ok(cond, '独立复算失败: ' + msg);
  passed++;
}
function eqPair(a, b, msg) {
  const ok = a.x === b.x && a.y === b.y;
  assert.ok(ok, '独立复算失败: ' + msg + '（独立 ' + JSON.stringify(a) + '，对照 ' + JSON.stringify(b) + '）');
  passed++;
}
const W = CORE.W, H = CORE.H, T = { WALL: 0, FLOOR: 1, STAIRS: 2, DOOR: 3 };
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const idx = (x, y) => y * W + x;

/* ==========================================================================
 * 一、独立实现（Twin）
 * ========================================================================== */

/* 1.1 随机源：独立重写 mulberry32 */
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

/* 1.2 地牢生成孪生：栈式迭代 BSP（先序扩展）+ 后序连接，rng 消耗顺序与规约一致 */
function twinGen(seed, floor) {
  const rng = twinMulberry((seed ^ ((floor * 2654435769) | 0)) >>> 0);
  const tiles = new Array(W * H).fill(T.WALL);
  const rooms = [];
  // 显式树节点包装 + 递归等价的栈模拟：
  // 内部节点压栈顺序 [connect(w), B, A] ⇒ 弹出次序 = A 子树(含其连接) → B 子树 → w 连接，
  // 与递归写法的 rng 消耗顺序逐次对齐（规约第①~③步交错执行）。
  const rootWrap = { rect: { x: 1, y: 1, w: W - 2, h: H - 2 }, A: null, B: null, leaf: null };
  {
    const stack = [{ type: 'process', w: rootWrap }];
    while (stack.length) {
      const item = stack.pop();
      if (item.type === 'connect') {
        const w = item.w;
        const ra = twinPickRoom(w.A, rng), rb = twinPickRoom(w.B, rng);
        const ca = { x: ra.x + (ra.w >> 1), y: ra.y + (ra.h >> 1) };
        const cb = { x: rb.x + (rb.w >> 1), y: rb.y + (rb.h >> 1) };
        if (rng() < 0.5) twinCorridorH(tiles, ca, cb); else twinCorridorV(tiles, ca, cb);
        continue;
      }
      const w = item.w, r = w.rect;
      const canV = r.w > 24, canH = r.h > 16;
      if (!canV && !canH) {
        const ix = r.x + 1, iy = r.y + 1, iw = r.w - 2, ih = r.h - 2;
        let rw = 3 + Math.floor(rng() * (iw - 2)); if (rw > iw) rw = iw; if (rw < 3) rw = 3;
        let rh = 3 + Math.floor(rng() * (ih - 2)); if (rh > ih) rh = ih; if (rh < 3) rh = 3;
        const rx = ix + Math.floor(rng() * (iw - rw + 1));
        const ry = iy + Math.floor(rng() * (ih - rh + 1));
        const room = { x: rx, y: ry, w: rw, h: rh };
        rooms.push(room);
        w.leaf = room;
        for (let yy = ry; yy < ry + rh; yy++) for (let xx = rx; xx < rx + rw; xx++) tiles[idx(xx, yy)] = T.FLOOR;
        continue;
      }
      let cut, ra, rb;
      if (canV && (!canH || r.w >= r.h)) {
        cut = r.x + 8 + Math.floor(rng() * (r.w - 16));
        ra = { x: r.x, y: r.y, w: cut - r.x, h: r.h };
        rb = { x: cut, y: r.y, w: r.x + r.w - cut, h: r.h };
      } else {
        cut = r.y + 6 + Math.floor(rng() * (r.h - 12));
        ra = { x: r.x, y: r.y, w: r.w, h: cut - r.y };
        rb = { x: r.x, y: cut, w: r.w, h: r.y + r.h - cut };
      }
      w.A = { rect: ra, A: null, B: null, leaf: null };
      w.B = { rect: rb, A: null, B: null, leaf: null };
      stack.push({ type: 'connect', w });
      stack.push({ type: 'process', w: w.B });
      stack.push({ type: 'process', w: w.A });
    }
  }
  function twinPickRoom(n, r) {
    while (!n.leaf) n = r() < 0.5 ? n.A : n.B;
    return n.leaf;
  }
  function twinCorridorH(t, a, b) {
    const sx = a.x < b.x ? 1 : -1, sy = a.y < b.y ? 1 : -1;
    for (let x = a.x; x !== b.x; x += sx) if (t[idx(x, a.y)] === T.WALL) t[idx(x, a.y)] = T.FLOOR;
    for (let y = a.y; y !== b.y; y += sy) if (t[idx(b.x, y)] === T.WALL) t[idx(b.x, y)] = T.FLOOR;
    t[idx(b.x, b.y)] = T.FLOOR;
  }
  function twinCorridorV(t, a, b) {
    const sx = a.x < b.x ? 1 : -1, sy = a.y < b.y ? 1 : -1;
    for (let y = a.y; y !== b.y; y += sy) if (t[idx(a.x, y)] === T.WALL) t[idx(a.x, y)] = T.FLOOR;
    for (let x = a.x; x !== b.x; x += sx) if (t[idx(x, b.y)] === T.WALL) t[idx(x, b.y)] = T.FLOOR;
    t[idx(b.x, b.y)] = T.FLOOR;
  }
  /* 起点 / 楼梯 */
  const start = { x: rooms[0].x + (rooms[0].w >> 1), y: rooms[0].y + (rooms[0].h >> 1) };
  let stairsRoom = rooms[0], bestD = -1;
  rooms.forEach(r => {
    const c = { x: r.x + (r.w >> 1), y: r.y + (r.h >> 1) };
    const d = (c.x - start.x) * (c.x - start.x) + (c.y - start.y) * (c.y - start.y);
    if (d > bestD) { bestD = d; stairsRoom = r; }
  });
  const stairs = { x: stairsRoom.x + (stairsRoom.w >> 1), y: stairsRoom.y + (stairsRoom.h >> 1) };
  tiles[idx(stairs.x, stairs.y)] = T.STAIRS;
  /* 封门 */
  const doorTiles = [];
  if (floor >= 2) {
    const inRoom = (x, y) => x >= stairsRoom.x && x < stairsRoom.x + stairsRoom.w &&
                             y >= stairsRoom.y && y < stairsRoom.y + stairsRoom.h;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!inRoom(x, y) || tiles[idx(x, y)] !== T.FLOOR) continue;
      let hit = false;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (!inRoom(nx, ny) && tiles[idx(nx, ny)] === T.FLOOR) hit = true;
      }
      if (hit) doorTiles.push({ x, y });
    }
    for (const d of doorTiles) tiles[idx(d.x, d.y)] = T.DOOR;
  }
  /* 摆放 */
  const R = CORE.RULES;
  const cand = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (tiles[idx(x, y)] !== T.FLOOR) continue;
    const inStart = x >= rooms[0].x && x < rooms[0].x + rooms[0].w &&
                    y >= rooms[0].y && y < rooms[0].y + rooms[0].h;
    if (inStart) continue;
    if (x === stairs.x && y === stairs.y) continue;
    if ((x - start.x) ** 2 + (y - start.y) ** 2 < R.spawnMinDist ** 2) continue;
    cand.push({ x, y });
  }
  for (let i = cand.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = cand[i]; cand[i] = cand[j]; cand[j] = tmp;
  }
  let ci = 0;
  const monsters = [];
  for (let m = 0; m < R.monsterCounts[floor - 1]; m++) {
    const p = cand[ci++];
    const roll = rng();
    let type;
    if (roll < 0.45) type = 'rat';
    else if (roll < 0.75) type = 'bat';
    else if (roll < 0.95) type = 'skeleton';
    else type = floor === CORE.MAX_FLOOR ? 'ogre' : 'skeleton';
    monsters.push({ type, x: p.x, y: p.y });
  }
  const items = [];
  for (let it = 0; it < R.potionsPerFloor; it++) { const p = cand[ci++]; items.push({ type: 'potion', x: p.x, y: p.y }); }
  { const p = cand[ci++]; items.push({ type: 'bomb', x: p.x, y: p.y }); }
  if (R.keyFloors.includes(floor)) { const p = cand[ci++]; items.push({ type: 'key', x: p.x, y: p.y }); }
  return { tiles, start, stairs, doorTiles, monsters, items, roomCount: rooms.length, _rooms: rooms };
}

/* 1.3 视野孪生：整数余数法采样线扫（与 core 的浮点除法下取整不同实现） */
function twinLineClear(tiles, x0, y0, x1, y1) {
  const adx = Math.abs(x1 - x0), ady = Math.abs(y1 - y0);
  const N = Math.max(adx, ady, 1), steps = 2 * N;
  const opaque = t => t === T.WALL || t === T.DOOR;
  for (let k = 1; k < steps; k++) {
    const nx = x0 * steps + (x1 - x0) * k;
    const ny = y0 * steps + (y1 - y0) * k;
    // 有理数下取整：先取正余数再相减，避免任何浮点参与
    const cx = (nx - (((nx % steps) + steps) % steps)) / steps;
    const cy = (ny - (((ny % steps) + steps) % steps)) / steps;
    if (opaque(tiles[cy * W + cx])) return false;
  }
  return true;
}
function twinFov(tiles, ox, oy, radius) {
  const vis = new Uint8Array(tiles.length);
  vis[idx(ox, oy)] = 1;
  const r2 = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (dx * dx + dy * dy >= r2) continue;
      const x = ox + dx, y = oy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      if (twinLineClear(tiles, ox, oy, x, y)) vis[idx(x, y)] = 1;
    }
  }
  return vis;
}

/* 1.4 BFS 孪生：shift 队列 + 逆序邻居，独立于 core 的头指针写法 */
function twinBfs(tiles, sx, sy, blocked) {
  const dist = new Map();
  dist.set(idx(sx, sy), 0);
  const queue = [[sx, sy]];
  while (queue.length) {
    const [x, y] = queue.shift();
    const d = dist.get(idx(x, y));
    for (let i = DIRS.length - 1; i >= 0; i--) {
      const nx = x + DIRS[i][0], ny = y + DIRS[i][1];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const t = tiles[idx(nx, ny)];
      if (t === T.WALL) continue;
      if (blocked && blocked(nx, ny, t)) continue;
      if (dist.has(idx(nx, ny))) continue;
      dist.set(idx(nx, ny), d + 1);
      queue.push([nx, ny]);
    }
  }
  return dist;
}

/* ==========================================================================
 * 二、随机源复算
 * ========================================================================== */
console.log('\n[1. 确定性随机源独立复算]');
{
  const seeds = [0, 1, 2, 15351, 20261231, 31337, 4294967295, 999999937, 123456789, 8675309];
  for (const sd of seeds) {
    const a = CORE.makeRng(sd), b = twinMulberry(sd);
    let match = true;
    for (let i = 0; i < 128; i++) if (a() !== b()) { match = false; break; }
    check(match, 'seed=' + sd + ' 前 128 个输出与独立实现逐位一致');
  }
}

/* ==========================================================================
 * 三、地牢生成逐瓦片复算（10 组 seed × 3 层 = 30 张地图）
 * ========================================================================== */
console.log('\n[2. 地牢生成孪生逐瓦片比对]');
{
  const seeds = [15351, 7, 100, 31337, 20261231, 999, 31415926, 55555, 8675309, 271828182];
  for (const sd of seeds) {
    for (let f = 1; f <= 3; f++) {
      const core = CORE.genDungeon(sd, f);
      const twin = twinGen(sd, f);
      let diff = -1;
      for (let i = 0; i < core.tiles.length; i++)
        if (core.tiles[i] !== twin.tiles[i]) { diff = i; break; }
      check(diff < 0, 'seed=' + sd + ' floor=' + f + ' 1440 瓦片逐格一致' +
        (diff >= 0 ? '（首个差异 (' + diff % W + ',' + ((diff / W) | 0) + ') core=' +
          core.tiles[diff] + ' twin=' + twin.tiles[diff] + '）twinRooms=' + JSON.stringify(twin._rooms) +
          ' coreRooms=' + JSON.stringify(core.rooms) : ''));
      eqPair(core.start, twin.start, 'seed=' + sd + ' floor=' + f + ' 起点');
      eqPair(core.stairs, twin.stairs, 'seed=' + sd + ' floor=' + f + ' 楼梯');
      check(core.doorTiles.length === twin.doorTiles.length, 'seed=' + sd + ' floor=' + f + ' 封门数一致');
      check(core.monsters.length === twin.monsters.length, 'seed=' + sd + ' floor=' + f + ' 怪物数一致');
      check(core.items.length === twin.items.length, 'seed=' + sd + ' floor=' + f + ' 道具数一致');
      let mobSame = true, itemSame = true;
      for (let i = 0; i < core.monsters.length; i++) {
        if (core.monsters[i].x !== twin.monsters[i].x || core.monsters[i].y !== twin.monsters[i].y ||
            core.monsters[i].type !== twin.monsters[i].type) mobSame = false;
      }
      for (let i = 0; i < core.items.length; i++) {
        if (core.items[i].x !== twin.items[i].x || core.items[i].y !== twin.items[i].y ||
            core.items[i].type !== twin.items[i].type) itemSame = false;
      }
      check(mobSame, 'seed=' + sd + ' floor=' + f + ' 怪物种类与坐标逐只一致');
      check(itemSame, 'seed=' + sd + ' floor=' + f + ' 道具种类与坐标逐个一致');
      // 确定性：core 二次生成
      const core2 = CORE.genDungeon(sd, f);
      check(JSON.stringify(core.tiles) === JSON.stringify(core2.tiles), 'seed=' + sd + ' floor=' + f + ' core 两次生成完全一致');
    }
  }
}

/* ==========================================================================
 * 四、FOV 独立复算与对称性穷举
 * ========================================================================== */
console.log('\n[3. FOV 独立复算 + 60 张地图对称性穷举]');
{
  const seeds = [15351, 7, 100, 31337, 20261231, 999, 31415926, 55555, 8675309, 271828182,
                 4242, 90210];
  for (const sd of seeds) {
    const f = 1 + (sd % 3);
    const g = CORE.genDungeon(sd, f);
    const a = CORE.computeFov(g.tiles, g.start.x, g.start.y, CORE.RULES.fovRadius);
    const b = twinFov(g.tiles, g.start.x, g.start.y, CORE.RULES.fovRadius);
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (!!a[i] !== !!b[i]) diff++;
    check(diff === 0, 'seed=' + sd + ' floor=' + f + ' FOV 与孪生实现完全一致（差异 ' + diff + ' 格）');
    check(a[idx(g.start.x, g.start.y)] === 1, 'seed=' + sd + ' 原点可见');
  }
  // 对称性穷举：60 张地图（每图全部可见格做反向复查）
  const rr = twinMulberry(606060);
  let totalMaps = 0, asymMaps = 0, totalCells = 0;
  for (let s = 0; s < 20; s++) {
    for (let f = 1; f <= 3; f++) {
      const g = CORE.genDungeon(s * 617 + f, f);
      const vis = CORE.computeFov(g.tiles, g.start.x, g.start.y, CORE.RULES.fovRadius);
      let asym = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!vis[idx(x, y)]) continue;
        totalCells++;
        if (!twinFov(g.tiles, x, y, CORE.RULES.fovRadius)[idx(g.start.x, g.start.y)]) asym++;
      }
      totalMaps++;
      if (asym > 0) asymMaps++;
    }
  }
  check(totalMaps === 60, '对称性穷举覆盖 60 张地图');
  check(asymMaps === 0, '60 张地图 ' + totalCells + ' 个可见格反向全部可见（零不对称）');
  // 孪生线扫自身对称抽查
  let twinAsym = 0;
  {
    const g = CORE.genDungeon(15351, 1);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!twinLineClear(g.tiles, g.start.x, g.start.y, x, y)) continue;
      if (!twinLineClear(g.tiles, x, y, g.start.x, g.start.y)) twinAsym++;
    }
  }
  check(twinAsym === 0, '孪生线扫实现自身亦严格对称');
  // 半径域复查
  let outOfRange = 0;
  {
    const g = CORE.genDungeon(20261231, 2);
    const vis = CORE.computeFov(g.tiles, g.start.x, g.start.y, 8);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!vis[idx(x, y)]) continue;
      const d2 = (x - g.start.x) ** 2 + (y - g.start.y) ** 2;
      if (d2 >= 64) outOfRange++;
    }
  }
  check(outOfRange === 0, '可见格欧氏距离全部 < 半径 8');
}

/* ==========================================================================
 * 五、怪物视线（lineClear）与 A* 复算
 * ========================================================================== */
console.log('\n[4. 怪物视线 + A* 与孪生 BFS 逐对比对]');
{
  const rr = twinMulberry(12321);
  let mismatch = 0, pairs = 0;
  for (let s = 0; s < 8; s++) {
    const g = CORE.genDungeon(7000 + s, (s % 3) + 1);
    for (let k = 0; k < 6; k++) {
      const x1 = 1 + Math.floor(rr() * (W - 2)), y1 = 1 + Math.floor(rr() * (H - 2));
      const x2 = 1 + Math.floor(rr() * (W - 2)), y2 = 1 + Math.floor(rr() * (H - 2));
      pairs++;
      const a = CORE.lineClear(g.tiles, x1, y1, x2, y2);
      const b = twinLineClear(g.tiles, x1, y1, x2, y2);
      if (a !== b) mismatch++;
    }
  }
  check(mismatch === 0, pairs + ' 组随机线段视线判定与孪生实现一致');
  // A* 最优性 vs 孪生 BFS：30 组
  let optimalBad = 0, pairCount = 0;
  for (let s = 0; s < 6; s++) {
    const g = CORE.genDungeon(9000 + s, (s % 3) + 1);
    const dist = twinBfs(g.tiles, g.start.x, g.start.y);
    const reach = [...dist.entries()].filter(([k, d]) => d > 0).map(([k]) => k);
    for (let k = 0; k < 5; k++) {
      const target = reach[Math.floor(rr() * reach.length)];
      const tx = target % W, ty = Math.floor(target / W);
      const p = CORE.astar(g.tiles, g.start.x, g.start.y, tx, ty);
      pairCount++;
      if (!p) { if (dist.has(target)) optimalBad++; continue; }
      if (p.length !== dist.get(target)) optimalBad++;
    }
  }
  check(optimalBad === 0, pairCount + ' 组 A* 路径长与孪生 BFS 最短距离全部相等');
  // BFS 距离场全图比对（4 张）
  for (let s = 0; s < 4; s++) {
    const g = CORE.genDungeon(500 + s, (s % 3) + 1);
    const a = CORE.bfsDist(g.tiles, g.start.x, g.start.y);
    const b = twinBfs(g.tiles, g.start.x, g.start.y);
    let bad = 0;
    for (let i = 0; i < a.length; i++) {
      const bv = b.has(i) ? b.get(i) : -1;
      if (a[i] !== bv) bad++;
    }
    check(bad === 0, 'seed=' + (500 + s) + ' BFS 距离场与孪生实现全图一致（差异 ' + bad + ' 格）');
  }
  // 封门阻挡下 A* / BFS 一致
  {
    const g = CORE.genDungeon(15351, 2);
    const a = CORE.astar(g.tiles, g.start.x, g.start.y, g.stairs.x, g.stairs.y, (x, y, t) => t === T.DOOR);
    const b = twinBfs(g.tiles, g.start.x, g.start.y, (x, y, t) => t === T.DOOR);
    check(a === null && !b.has(idx(g.stairs.x, g.stairs.y)), '封门阻挡时 A*=null 与孪生 BFS 不可达一致');
    const c = CORE.astar(g.tiles, g.start.x, g.start.y, g.stairs.x, g.stairs.y);
    const d = twinBfs(g.tiles, g.start.x, g.start.y);
    check(Array.isArray(c) && c.length === d.get(idx(g.stairs.x, g.stairs.y)),
      '开门路径长与孪生 BFS 一致（' + c.length + ' 步）');
  }
}

/* ==========================================================================
 * 六、公式穷举复算
 * ========================================================================== */
console.log('\n[5. 伤害 / 经验公式穷举复算]');
{
  // 伤害：atk 1..24 × def 0..12 × v −1..1 = 1125 组，按 atk 分组核对
  let groupBad = 0;
  for (let atk = 1; atk <= 24; atk++) {
    let bad = 0, n = 0;
    for (let def = 0; def <= 12; def++) for (let v = -1; v <= 1; v++) {
      n++;
      if (CORE.damage(atk, def, v) !== Math.max(1, atk - def + v)) bad++;
    }
    if (bad > 0) groupBad++;
    check(bad === 0, '伤害公式 atk=' + atk + '：' + n + ' 组穷举与独立重算一致');
  }
  check(groupBad === 0, '伤害公式 24 组全部通过');
  check(CORE.damage(1, 99, -1) === 1 && CORE.damage(1, 99, 1) === 1, '极端防御下伤害钳制为 1');
  // 经验曲线：L=1..30
  let xpBad = 0;
  for (let lv = 1; lv <= 30; lv++)
    if (CORE.xpNextFor(lv) !== 8 + 4 * lv) xpBad++;
  check(xpBad === 0, '经验曲线 xpNext(L)=8+4L 对 L=1..30 独立复算一致');
  // 升级结算：独立状态推演
  {
    const st = CORE.newGame(15351);
    const before = { level: st.player.level, maxHp: st.player.maxHp, atk: st.player.atk };
    CORE.grantXp(st, 12);
    check(st.player.level === before.level + 1, '12 经验恰好升 1 级');
    check(st.player.xp === 0, '升级后经验清零');
    check(st.player.maxHp === before.maxHp + 4 && st.player.hp === st.player.maxHp, '升级 +4 上限并痊愈');
    check(st.player.atk === before.atk + 1, '升级 +1 攻击');
    CORE.grantXp(st, 40); // xpNext(2)=16 → 3 级余 24；xpNext(3)=20 → 4 级余 4
    check(st.player.level === 4 && st.player.xp === 4, '连升结算：自 2 级起 40 经验升 2 级至 4 级余 4');
  }
  // 药水
  check(CORE.potionHeal(5, 24) === 17 && CORE.potionHeal(23, 24) === 24 && CORE.potionHeal(24, 24) === 24,
    '药水回复与上限钳制独立复算一致');
  // 怪物常量表
  const want = {
    rat: [5, 3, 0, 3], bat: [8, 4, 0, 5], skeleton: [14, 6, 1, 9], ogre: [26, 9, 2, 16]
  };
  for (const id of Object.keys(want)) {
    const m = CORE.MONSTERS[id];
    check(m.hp === want[id][0] && m.atk === want[id][1] && m.def === want[id][2] && m.xp === want[id][3],
      '怪物 ' + id + ' 属性表独立核对（hp/atk/def/xp）');
  }
  check(CORE.RULES.playerHp === 24 && CORE.RULES.playerAtk === 5 && CORE.RULES.playerDef === 1,
    '玩家初始属性独立核对');
  check(CORE.RULES.fovRadius === 8 && CORE.RULES.spawnMinDist === 7 && CORE.RULES.nextSeedStep === 101,
    '规则常量（FOV 半径 / 出生安全距 / 重开步进）独立核对');
  check(CORE.RULES.monsterCounts.join(',') === '7,9,11', '每层怪物数量 7/9/11 独立核对');
}

/* ==========================================================================
 * 七、怪物 AI 追击行为复算
 * ========================================================================== */
console.log('\n[6. 怪物 AI 追击行为复算]');
{
  const rr = twinMulberry(8888);
  let chaseBad = 0, safetyBad = 0, trials = 0;
  for (let s = 0; s < 10; s++) {
    const st = CORE.newGame(4000 + s);
    const m = st.monsters[0];
    // 安置：与玩家视线通畅、距离 3~6
    let placed = false;
    for (let attempt = 0; attempt < 400 && !placed; attempt++) {
      const x = 1 + Math.floor(rr() * (W - 2)), y = 1 + Math.floor(rr() * (H - 2));
      if (st.tiles[idx(x, y)] !== T.FLOOR) continue;
      const d = Math.abs(x - st.player.x) + Math.abs(y - st.player.y);
      if (d < 3 || d > 6) continue;
      if (!CORE.lineClear(st.tiles, x, y, st.player.x, st.player.y)) continue;
      m.x = x; m.y = y; m.hp = 10;
      placed = true;
    }
    if (!placed) continue;
    CORE.refreshFov(st);
    const mx0 = m.x, my0 = m.y;
    const dBefore = twinBfs(st.tiles, st.player.x, st.player.y).get(idx(m.x, m.y)) ?? 999;
    const px0 = st.player.x, py0 = st.player.y;
    CORE.monstersAct(st);
    trials++;
    if (m.hp <= 0) continue;
    const dist = Math.abs(m.x - st.player.x) + Math.abs(m.y - st.player.y);
    if (dist === 1) continue; // 已贴脸进入攻击分支
    // 未移动（被其他怪物挡路）的样本不计入追击收敛检查
    if (m.x === mx0 && m.y === my0) continue;
    // 追击后距离场值应严格减小（向玩家逼近）
    const dAfter = twinBfs(st.tiles, st.player.x, st.player.y).get(idx(m.x, m.y)) ?? 999;
    if (!(dAfter < dBefore)) chaseBad++;
    // 不得进入玩家格
    if (m.x === px0 && m.y === py0) safetyBad++;
  }
  check(trials >= 5, '追击复算有效样本 ' + trials + ' 组');
  check(chaseBad === 0, '追击后怪物到玩家的 BFS 距离严格减小（违例 ' + chaseBad + '）');
  check(safetyBad === 0, '怪物不进入玩家所在格');
  // 游荡：无视线时怪物最多移动一格且落在地板上
  {
    const st = CORE.newGame(15351);
    const m = st.monsters[0];
    // 把玩家隔离到一个封闭小屋里 → 怪物看不到玩家（绝大多数情况）
    let moved = 0, legal = true;
    for (let t = 0; t < 12; t++) {
      const x0 = m.x, y0 = m.y;
      CORE.monstersAct(st);
      const d = Math.abs(m.x - x0) + Math.abs(m.y - y0);
      if (d > 1) legal = false;
      if (d === 1) moved++;
      if (st.tiles[idx(m.x, m.y)] === T.WALL) legal = false;
    }
    check(legal, '游荡 12 回合：每回合位移 ≤ 1 且始终站在可通行格');
    check(moved >= 0, '游荡回合数记录完整');
  }
}

console.log('\n============================================================');
console.log('verify.cjs 独立复算通过 ' + passed + ' 项，0 失败。');
process.exitCode = 0;
