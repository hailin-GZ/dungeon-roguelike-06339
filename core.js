'use strict';
/* ============================================================================
 * 《雾窟回廊》 core.js —— 浏览器原生 Canvas 2D roguelike 地牢 · 纯逻辑内核
 * ----------------------------------------------------------------------------
 * · UMD：Node（module.exports）与浏览器全局（挂载为 Mist）双端可用；
 * · 不依赖 DOM / window / document；不用确定性之外的任何随机源；不读取系统时钟；
 * · 全部输出由 seed 决定：同 seed 同操作序列 ⇒ 完全相同的局面，可复现、可验收；
 * · 地牢生成（BSP 房间 + L 走廊 + 封门）、对称阴影投射 FOV、A* 寻路、
 *   回合状态机、伤害 / 经验 / 掉落公式，全部为纯函数或由 seed 驱动的确定函数。
 * 生成规约（brief.md R4 / README「已验证数值」同步记载，供独立复算参照）：
 *   genDungeon(seed, floor) 的每一步 rng 消耗顺序为
 *   ① BSP 逐层剖分（先序）：每次竖切消耗 1 次 rng 定切线，横切同；
 *   ② 叶节点房间（先序）：rw → rh → rx → ry 各消耗 1 次 rng；
 *   ③ 连接（后序遍历内部节点）：pickRoom(L) 逐层各 1 次 → pickRoom(R) 逐层各 1 次
 *      → 走廊取向 1 次（rng()<0.5 横先纵后，否则纵先横后）；
 *   ④ 房间表 rooms 为叶节点先序；start = rooms[0] 中心；楼梯房 = 距 start 平方距离
 *      最大者（并列取先出现者）；楼梯 = 楼梯房中心；
 *   ⑤ floor ≥ 2 时封门：楼梯房区域外沿的所有「已雕刻地板邻接」外沿瓦片设为 T_DOOR
 *      （钥匙一次开本层全部封门）；
 *   ⑥ 候选位 = 全部 T_FLOOR 瓦片 − start 房区域 − 楼梯瓦 − 封门瓦 − 距 start 欧氏
 *      距离 < 7 的瓦片；按行优先收集后用 rng 做 Fisher–Yates（i 从 n−1 降到 1，
 *      j = floor(rng() * (i + 1))，交换）；
 *   ⑦ 依洗乱序列先放怪物（数量 [7,9,11][floor−1]，种类掷 rng：<0.45 灰鼠、
 *      <0.75 石蝠、<0.95 骷髅、其余 floor=3 为窟主、否则骷髅），
 *      再放道具：治疗药水×2 → 炸药×1 → 铜钥匙×1（仅 floor≥2）。
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Mist = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  /* ---------------------------------------------------------------- 常量 */
  var VERSION = '1.0.0';
  var W = 48, H = 30;
  var T_WALL = 0, T_FLOOR = 1, T_STAIRS = 2, T_DOOR = 3;
  var FOV_RADIUS = 8;
  var MAX_FLOOR = 3;
  var RULES = {
    playerHp: 24, playerAtk: 5, playerDef: 1,
    potionHeal: 12, startPotions: 1, startBombs: 1,
    fovRadius: FOV_RADIUS,
    monsterSight: { rat: 6, bat: 7, skeleton: 8, ogre: 8 },
    monsterCounts: [7, 9, 11],
    potionsPerFloor: 2, bombsPerFloor: 1, keyFloors: [2, 3],
    xpBase: 8, xpStep: 4, levelHpUp: 4, levelAtkUp: 1,
    nextSeedStep: 101, spawnMinDist: 7
  };
  var MONSTERS = {
    rat:      { id: 'rat',      name: '灰鼠', ch: 'r', hp: 5,  atk: 3, def: 0, xp: 3 },
    bat:      { id: 'bat',      name: '石蝠', ch: 'b', hp: 8,  atk: 4, def: 0, xp: 5 },
    skeleton: { id: 'skeleton', name: '骷髅', ch: 's', hp: 14, atk: 6, def: 1, xp: 9 },
    ogre:     { id: 'ogre',     name: '窟主', ch: 'O', hp: 26, atk: 9, def: 2, xp: 16 }
  };
  var ITEM_INFO = {
    potion: { id: 'potion', name: '治疗药水', ch: '!' },
    key:    { id: 'key',    name: '铜钥匙',   ch: 'k' },
    bomb:   { id: 'bomb',   name: '炸药',     ch: '*' }
  };
  var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  /* ------------------------------------------------------- 确定性随机源 */
  function makeRng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngInt(rng, lo, hi) { return lo + Math.floor(rng() * (hi - lo + 1)); }

  /* ------------------------------------------------------------ 地牢生成 */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function center(r) { return { x: r.x + (r.w >> 1), y: r.y + (r.h >> 1) }; }
  function inRect(r, x, y) { return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h; }

  function genDungeon(seed, floor) {
    var rng = makeRng((seed ^ Math.imul(floor, 0x9E3779B9)) >>> 0);
    var tiles = new Array(W * H).fill(T_WALL);
    var idx = function (x, y) { return y * W + x; };
    var rooms = [];      // 叶节点房间，先序
    var corridors = [];  // { a, b, tiles: [{x,y}...] }，后序
    var leafCount = 0;

    function carveRect(r) {
      for (var y = r.y; y < r.y + r.h; y++)
        for (var x = r.x; x < r.x + r.w; x++) tiles[idx(x, y)] = T_FLOOR;
    }
    function carve(x, y) { if (tiles[idx(x, y)] === T_WALL) tiles[idx(x, y)] = T_FLOOR; }
    function corridorH(ax, ay, bx, by) { // 横先纵后
      var t = [], sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1, x, y;
      for (x = ax; x !== bx; x += sx) { carve(x, ay); t.push({ x: x, y: ay }); }
      for (y = ay; y !== by; y += sy) { carve(bx, y); t.push({ x: bx, y: y }); }
      carve(bx, by); t.push({ x: bx, y: by });
      return t;
    }
    function corridorV(ax, ay, bx, by) { // 纵先横后
      var t = [], sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1, x, y;
      for (y = ay; y !== by; y += sy) { carve(ax, y); t.push({ x: ax, y: y }); }
      for (x = ax; x !== bx; x += sx) { carve(x, by); t.push({ x: x, y: by }); }
      carve(bx, by); t.push({ x: bx, y: by });
      return t;
    }
    function pickRoom(node) {
      while (!node.room) node = rng() < 0.5 ? node.A : node.B;
      return node.room;
    }
    function split(r) {
      var canV = r.w > 24, canH = r.h > 16, A, B, cut;
      if (!canV && !canH) {
        var ix = r.x + 1, iy = r.y + 1, iw = r.w - 2, ih = r.h - 2;
        var rw = clamp(3 + Math.floor(rng() * (iw - 2)), 3, iw);
        var rh = clamp(3 + Math.floor(rng() * (ih - 2)), 3, ih);
        var rx = ix + Math.floor(rng() * (iw - rw + 1));
        var ry = iy + Math.floor(rng() * (ih - rh + 1));
        var room = { x: rx, y: ry, w: rw, h: rh, i: leafCount++ };
        rooms.push(room); carveRect(room);
        return { A: null, B: null, room: room, x: r.x, y: r.y, w: r.w, h: r.h };
      }
      if (canV && (!canH || r.w >= r.h)) {
        cut = r.x + 8 + Math.floor(rng() * (r.w - 16));
        A = split({ x: r.x, y: r.y, w: cut - r.x, h: r.h });
        B = split({ x: cut, y: r.y, w: r.x + r.w - cut, h: r.h });
      } else {
        cut = r.y + 6 + Math.floor(rng() * (r.h - 12));
        A = split({ x: r.x, y: r.y, w: r.w, h: cut - r.y });
        B = split({ x: r.x, y: cut, w: r.w, h: r.y + r.h - cut });
      }
      var ra = pickRoom(A), rb = pickRoom(B);
      var ca = center(ra), cb = center(rb);
      var ct = rng() < 0.5 ? corridorH(ca.x, ca.y, cb.x, cb.y)
                           : corridorV(ca.x, ca.y, cb.x, cb.y);
      corridors.push({ a: ra, b: rb, tiles: ct });
      return { A: A, B: B, room: null, x: r.x, y: r.y, w: r.w, h: r.h };
    }
    split({ x: 1, y: 1, w: W - 2, h: H - 2 });

    /* 起点 / 楼梯 */
    var startRoom = rooms[0];
    var start = center(startRoom);
    var stairsRoom = rooms[0], bestD = -1;
    rooms.forEach(function (r) {
      var c = center(r);
      var d = (c.x - start.x) * (c.x - start.x) + (c.y - start.y) * (c.y - start.y);
      if (d > bestD) { bestD = d; stairsRoom = r; }
    });
    var stairs = center(stairsRoom);
    tiles[idx(stairs.x, stairs.y)] = T_STAIRS;

    /* 封门（floor ≥ 2）：楼梯房区域外沿的已雕刻地板邻接瓦片 */
    var doorTiles = [];
    if (floor >= 2) {
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
        if (!inRect(stairsRoom, x, y) || tiles[idx(x, y)] !== T_FLOOR) continue;
        var hit = false, k, nx, ny;
        for (k = 0; k < 4; k++) {
          nx = x + DIRS[k][0]; ny = y + DIRS[k][1];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          if (!inRect(stairsRoom, nx, ny) && tiles[idx(nx, ny)] === T_FLOOR) hit = true;
        }
        if (hit) doorTiles.push({ x: x, y: y });
      }
      doorTiles.forEach(function (d) { tiles[idx(d.x, d.y)] = T_DOOR; });
    }

    /* 候选位与摆放 */
    var cand = [];
    for (var y2 = 0; y2 < H; y2++) for (var x2 = 0; x2 < W; x2++) {
      var t = tiles[idx(x2, y2)];
      if (t !== T_FLOOR) continue;
      if (inRect(startRoom, x2, y2)) continue;
      if (x2 === stairs.x && y2 === stairs.y) continue;
      var dd = (x2 - start.x) * (x2 - start.x) + (y2 - start.y) * (y2 - start.y);
      if (dd < RULES.spawnMinDist * RULES.spawnMinDist) continue;
      cand.push({ x: x2, y: y2 });
    }
    for (var i = cand.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = cand[i]; cand[i] = cand[j]; cand[j] = tmp;
    }
    var ci = 0, monsters = [], items = [];
    var mCount = RULES.monsterCounts[floor - 1];
    for (var m = 0; m < mCount; m++) {
      var p = cand[ci++];
      var roll = rng(), type;
      if (roll < 0.45) type = 'rat';
      else if (roll < 0.75) type = 'bat';
      else if (roll < 0.95) type = 'skeleton';
      else type = (floor === MAX_FLOOR) ? 'ogre' : 'skeleton';
      var st = MONSTERS[type];
      monsters.push({ type: type, x: p.x, y: p.y, hp: st.hp, maxHp: st.hp });
    }
    for (var it = 0; it < RULES.potionsPerFloor; it++) {
      var pp = cand[ci++]; items.push({ type: 'potion', x: pp.x, y: pp.y });
    }
    var bp = cand[ci++]; items.push({ type: 'bomb', x: bp.x, y: bp.y });
    if (RULES.keyFloors.indexOf(floor) >= 0) {
      var kp = cand[ci++]; items.push({ type: 'key', x: kp.x, y: kp.y });
    }

    return {
      seed: seed, floor: floor, w: W, h: H,
      tiles: tiles, rooms: rooms, corridors: corridors,
      start: start, stairs: stairs, doorTiles: doorTiles,
      monsters: monsters, items: items
    };
  }

  /* --------------------------------------------------------------- 视野 */
  function isOpaqueTile(t) { return t === T_WALL || t === T_DOOR; }

  /* 对称线扫视野（方向无关采样）：
   * 线段 O→C 以 t = k/(2N)（k = 1..2N−1，N = max(|dx|,|dy|)）采样，
   * 采样点集在方向反转下不变（t → 1−t 置换），故「可见」天然满足
   * A 见 B ⇔ B 见 A，为数学上严格对称的视野定义；
   * 单元格归属用整数有理数下取整，避免浮点方向偏差。
   * 采样密度：相邻样点轴向间距 ≤ 1/2 格，不可能跳过整格厚度的墙。 */
  function lineClear(tiles, x0, y0, x1, y1) {
    var adx = Math.abs(x1 - x0), ady = Math.abs(y1 - y0);
    var N = Math.max(adx, ady, 1), steps = 2 * N;
    for (var k = 1; k < steps; k++) {
      var cx = Math.floor((x0 * steps + (x1 - x0) * k) / steps);
      var cy = Math.floor((y0 * steps + (y1 - y0) * k) / steps);
      if (isOpaqueTile(tiles[cy * W + cx])) return false;
    }
    return true;
  }

  function computeFov(tiles, ox, oy, radius) {
    var vis = new Uint8Array(tiles.length);
    if (oy < 0 || ox < 0 || oy >= H || ox >= W) return vis;
    vis[oy * W + ox] = 1;
    var r2 = radius * radius;
    for (var y = Math.max(0, oy - radius); y <= Math.min(H - 1, oy + radius); y++) {
      for (var x = Math.max(0, ox - radius); x <= Math.min(W - 1, ox + radius); x++) {
        var dx = x - ox, dy = y - oy;
        if (dx * dx + dy * dy >= r2) continue;
        if (lineClear(tiles, ox, oy, x, y)) vis[y * W + x] = 1;
      }
    }
    return vis;
  }

  /* ------------------------------------------------------------- 寻路 */
  /* A*：4 向、单位代价、曼哈顿启发。返回 [x,y] 步序列（不含起点、含终点），
   * 不可达返回 null。blocked(x,y, tile) 可选回调（返回 true 视为不可通行）。 */
  function astar(tiles, sx, sy, tx, ty, blocked) {
    if (sx === tx && sy === ty) return [];
    var passable = function (x, y) {
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      var t = tiles[y * W + x];
      if (t === T_WALL) return false;
      if (blocked && blocked(x, y, t)) return false;
      return true;
    };
    if (!passable(tx, ty)) return null;
    var key = function (x, y) { return y * W + x; };
    var gScore = new Map(), came = new Map(), open = [];
    var h = function (x, y) { return Math.abs(x - tx) + Math.abs(y - ty); };
    var sk = key(sx, sy);
    gScore.set(sk, 0);
    open.push({ x: sx, y: sy, f: h(sx, sy), k: sk });
    var bestInOpen = 0;
    var closed = new Set();
    while (open.length > 0) {
      /* 取 f 最小者（并列取先入者），小图线性扫描足够 */
      var bi = 0;
      for (var i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
      var cur = open.splice(bi, 1)[0];
      if (cur.x === tx && cur.y === ty) {
        var path = [], k2 = cur.k;
        while (k2 !== sk) { path.push([k2 % W, Math.floor(k2 / W)]); k2 = came.get(k2); }
        return path.reverse();
      }
      closed.add(cur.k);
      for (var d = 0; d < 4; d++) {
        var nx = cur.x + DIRS[d][0], ny = cur.y + DIRS[d][1];
        if (!passable(nx, ny)) continue;
        var nk = key(nx, ny);
        if (closed.has(nk)) continue;
        var ng = gScore.get(cur.k) + 1;
        if (!gScore.has(nk) || ng < gScore.get(nk)) {
          gScore.set(nk, ng);
          came.set(nk, cur.k);
          open.push({ x: nx, y: ny, f: ng + h(nx, ny), k: nk });
        }
      }
      bestInOpen++;
    }
    return null;
  }

  /* BFS 距离场（校验与 UI 用） */
  function bfsDist(tiles, sx, sy, blocked) {
    var dist = new Int16Array(tiles.length).fill(-1);
    var q = [sy * W + sx]; dist[sy * W + sx] = 0;
    var head = 0;
    while (head < q.length) {
      var k = q[head++]; var x = k % W, y = Math.floor(k / W);
      for (var d = 0; d < 4; d++) {
        var nx = x + DIRS[d][0], ny = y + DIRS[d][1];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        var t = tiles[ny * W + nx];
        if (t === T_WALL || dist[ny * W + nx] >= 0) continue;
        if (blocked && blocked(nx, ny, t)) continue;
        dist[ny * W + nx] = dist[k] + 1;
        q.push(ny * W + nx);
      }
    }
    return dist;
  }

  /* --------------------------------------------------------------- 公式 */
  function damage(atk, def, v) { return Math.max(1, atk - def + v); }
  function xpNextFor(level) { return RULES.xpBase + level * RULES.xpStep; }
  function potionHeal(hp, maxHp) { return Math.min(maxHp, hp + RULES.potionHeal); }

  /* ----------------------------------------------------------- 游戏状态 */
  function makePlayer() {
    return {
      x: 0, y: 0, hp: RULES.playerHp, maxHp: RULES.playerHp,
      atk: RULES.playerAtk, def: RULES.playerDef,
      level: 1, xp: 0,
      potions: RULES.startPotions, bombs: RULES.startBombs, keys: 0,
      facing: [0, 1]
    };
  }

  function pushLog(state, msg) {
    state.log.push(msg);
    if (state.log.length > 40) state.log.splice(0, state.log.length - 40);
  }

  function refreshFov(state) {
    state.visible = computeFov(state.tiles, state.player.x, state.player.y, FOV_RADIUS);
    for (var i = 0; i < state.visible.length; i++)
      if (state.visible[i]) state.seen[i] = 1;
  }

  function enterFloor(state, floorNum) {
    var d = genDungeon(state.seed, floorNum);
    state.floorNum = floorNum;
    state.tiles = d.tiles;
    state.start = d.start; state.stairs = d.stairs; state.doorTiles = d.doorTiles;
    state.rooms = d.rooms;
    state.monsters = d.monsters;
    state.items = d.items;
    state.player.x = d.start.x; state.player.y = d.start.y;
    state.visible = new Uint8Array(W * H);
    if (!state.seen || state.seen.length !== W * H) state.seen = new Uint8Array(W * H);
    else state.seen.fill(0);
    state.locked = d.doorTiles.length > 0;
    pushLog(state, floorNum === 1 ? '你提着油灯走进雾窟回廊……'
                                  : '你沿石阶下行，来到第 ' + floorNum + ' 层。');
    if (state.locked) pushLog(state, '楼梯房被铜锁封门扣住了。');
    refreshFov(state);
    return state;
  }

  function newGame(seed) {
    var state = {
      version: VERSION, seed: seed, floorNum: 0,
      player: makePlayer(), phase: 'play', turn: 0,
      rng: makeRng((seed ^ 0x5DEECE66) >>> 0),
      log: [], seen: null, visible: null
    };
    enterFloor(state, 1);
    return state;
  }

  function nextRunSeed(state) { return (state.seed + RULES.nextSeedStep) >>> 0; }

  function monsterAt(state, x, y) {
    for (var i = 0; i < state.monsters.length; i++) {
      var m = state.monsters[i];
      if (m.hp > 0 && m.x === x && m.y === y) return m;
    }
    return null;
  }
  function itemAt(state, x, y) {
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (it.x === x && it.y === y) return i;
    }
    return -1;
  }
  function playerOccupied(state, x, y) {
    return state.player.x === x && state.player.y === y;
  }

  /* 经验结算（含连升） */
  function grantXp(state, gain) {
    var p = state.player, leveled = 0;
    p.xp += gain;
    while (p.xp >= xpNextFor(p.level)) {
      p.xp -= xpNextFor(p.level);
      p.level += 1;
      p.maxHp += RULES.levelHpUp;
      p.hp = p.maxHp;
      p.atk += RULES.levelAtkUp;
      leveled++;
    }
    return leveled;
  }

  /* 玩家回合。返回 { acted: 是否消耗回合, events: [...] } */
  function playerAction(state, action) {
    var p = state.player, events = [], acted = false;
    if (state.phase !== 'play') return { acted: false, events: events };
    if (action.type === 'move') {
      var dx = action.dx, dy = action.dy;
      p.facing = [dx, dy];
      var nx = p.x + dx, ny = p.y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) return { acted: false, events: events };
      var t = state.tiles[ny * W + nx];
      if (t === T_WALL) return { acted: false, events: events };
      var m = monsterAt(state, nx, ny);
      if (m) {
        var v = rngInt(state.rng, -1, 1);
        var dmg = damage(p.atk, MONSTERS[m.type].def, v);
        m.hp -= dmg;
        events.push({ kind: 'playerHit', target: m.type, dmg: dmg });
        pushLog(state, '你击中' + MONSTERS[m.type].name + '，造成 ' + dmg + ' 点伤害。');
        if (m.hp <= 0) {
          events.push({ kind: 'kill', target: m.type, xp: MONSTERS[m.type].xp });
          pushLog(state, MONSTERS[m.type].name + '倒下了。+' + MONSTERS[m.type].xp + ' 经验。');
          var lv = grantXp(state, MONSTERS[m.type].xp);
          if (lv > 0) { events.push({ kind: 'levelUp', level: p.level }); pushLog(state, '你升到了 ' + p.level + ' 级！伤势痊愈，气力增长。'); }
        }
        acted = true;
      } else if (t === T_DOOR) {
        if (p.keys > 0) {
          p.keys--;
          state.locked = false;
          state.doorTiles.forEach(function (dd) { state.tiles[dd.y * W + dd.x] = T_FLOOR; });
          p.x = nx; p.y = ny;
          events.push({ kind: 'unlock', doors: state.doorTiles.length });
          pushLog(state, '铜钥匙在锁孔里转动——封门开启，钥匙碎成了铜屑。');
          acted = true;
        } else {
          events.push({ kind: 'blockedDoor' });
          pushLog(state, '门被铜锁扣死了，你需要一把铜钥匙。');
          acted = false;
        }
      } else {
        p.x = nx; p.y = ny;
        acted = true;
        var it = itemAt(state, nx, ny);
        if (it >= 0) {
          var item = state.items[it];
          if (item.type === 'potion') { p.potions++; pushLog(state, '拾起一瓶治疗药水。'); }
          else if (item.type === 'bomb') { p.bombs++; pushLog(state, '拾起一管炸药。'); }
          else if (item.type === 'key') { p.keys++; pushLog(state, '拾起一把铜钥匙！'); }
          events.push({ kind: 'pickup', type: item.type });
          state.items.splice(it, 1);
        }
        if (t === T_STAIRS) {
          if (state.floorNum < MAX_FLOOR) {
            events.push({ kind: 'descend', to: state.floorNum + 1 });
            enterFloor(state, state.floorNum + 1);
          } else {
            state.phase = 'win';
            events.push({ kind: 'win' });
            pushLog(state, '洞口的冷风扑面而来——你走出了雾窟回廊！');
          }
        }
      }
    } else if (action.type === 'wait') {
      pushLog(state, '你贴着石壁屏住呼吸。');
      acted = true;
    } else if (action.type === 'potion') {
      if (p.potions <= 0) { pushLog(state, '背包里没有药水了。'); acted = false; }
      else {
        p.potions--;
        var before = p.hp;
        p.hp = potionHeal(p.hp, p.maxHp);
        events.push({ kind: 'heal', amount: p.hp - before });
        pushLog(state, '你饮下药水，恢复了 ' + (p.hp - before) + ' 点生命。');
        acted = true;
      }
    } else if (action.type === 'bomb') {
      var bx = p.x + action.dx, by = p.y + action.dy;
      if (bx < 0 || by < 0 || bx >= W || by >= H) { pushLog(state, '炸药无处安放。'); acted = false; }
      else {
        var bt = state.tiles[by * W + bx];
        if (bt !== T_WALL && bt !== T_DOOR) { pushLog(state, '那里不需要炸药。'); acted = false; }
        else if (p.bombs <= 0) { pushLog(state, '背包里没有炸药了。'); acted = false; }
        else {
          p.bombs--;
          state.tiles[by * W + bx] = T_FLOOR;
          if (bt === T_DOOR) {
            state.locked = false;
            state.doorTiles.forEach(function (dd) { if (state.tiles[dd.y * W + dd.x] === T_DOOR) state.tiles[dd.y * W + dd.x] = T_FLOOR; });
            pushLog(state, '轰！封门被炸得粉碎。');
          } else {
            pushLog(state, '轰！石墙塌出了一个缺口。');
          }
          events.push({ kind: 'bomb', x: bx, y: by, broke: bt === T_DOOR ? 'door' : 'wall' });
          acted = true;
        }
      }
    }
    if (acted && p.hp <= 0) { state.phase = 'dead'; }
    return { acted: acted, events: events };
  }

  /* 怪物回合：视距内 A* 追击，否则游荡 */
  function monstersAct(state) {
    var events = [], p = state.player;
    if (state.phase !== 'play') return events;
    state.monsters.forEach(function (m) {
      if (m.hp <= 0 || state.phase !== 'play') return;
      var st = MONSTERS[m.type];
      var dist = Math.abs(m.x - p.x) + Math.abs(m.y - p.y);
      if (dist === 1) {
        var v = rngInt(state.rng, -1, 1);
        var dmg = damage(st.atk, p.def, v);
        p.hp -= dmg;
        events.push({ kind: 'monsterHit', from: m.type, dmg: dmg });
        pushLog(state, MONSTERS[m.type].name + '撕咬你，造成 ' + dmg + ' 点伤害。');
        if (p.hp <= 0) {
          p.hp = 0;
          state.phase = 'dead';
          events.push({ kind: 'playerDead' });
          pushLog(state, '眼前一黑……你倒在了第 ' + state.floorNum + ' 层的雾气里。');
        }
        return;
      }
      var sees = dist <= RULES.monsterSight[m.type] && lineClear(state.tiles, m.x, m.y, p.x, p.y);
      if (sees) {
        var path = astar(state.tiles, m.x, m.y, p.x, p.y);
        if (path && path.length > 0) {
          var step = path[0];
          if (!monsterAt(state, step[0], step[1]) && !playerOccupied(state, step[0], step[1])) {
            m.x = step[0]; m.y = step[1];
          } else if (playerOccupied(state, step[0], step[1])) {
            /* 相邻由上面 dist===1 分支处理；此处兜底不动 */
          }
        }
      } else {
        var d = DIRS[rngInt(state.rng, 0, 3)];
        var nx = m.x + d[0], ny = m.y + d[1];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) return;
        if (state.tiles[ny * W + nx] !== T_FLOOR) return;
        if (monsterAt(state, nx, ny) || playerOccupied(state, nx, ny)) return;
        m.x = nx; m.y = ny;
      }
    });
    return events;
  }

  /* 完整一回合：玩家行动 → 存活则怪物行动 */
  function doTurn(state, action) {
    var res = playerAction(state, action);
    if (state.phase === 'play' && res.acted) monstersAct(state);
    if (res.acted) state.turn += 1;
    if (state.phase === 'play') refreshFov(state);
    return res;
  }

  function restart(state) { return newGame(nextRunSeed(state)); }

  return {
    VERSION: VERSION, W: W, H: H, MAX_FLOOR: MAX_FLOOR,
    T_WALL: T_WALL, T_FLOOR: T_FLOOR, T_STAIRS: T_STAIRS, T_DOOR: T_DOOR,
    RULES: RULES, MONSTERS: MONSTERS, ITEM_INFO: ITEM_INFO, DIRS: DIRS,
    makeRng: makeRng, rngInt: rngInt,
    genDungeon: genDungeon,
    computeFov: computeFov, los: lineClear, lineClear: lineClear, isOpaqueTile: isOpaqueTile,
    astar: astar, bfsDist: bfsDist,
    damage: damage, xpNextFor: xpNextFor, potionHeal: potionHeal,
    newGame: newGame, enterFloor: enterFloor, nextRunSeed: nextRunSeed,
    playerAction: playerAction, monstersAct: monstersAct, doTurn: doTurn,
    grantXp: grantXp, restart: restart, refreshFov: refreshFov,
    monsterAt: monsterAt, itemAt: itemAt
  };
});
