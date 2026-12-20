/**
 * Electron 桌宠初始化：按包围盒缩放并贴齐窗口右下，避免角色往中间缩
 */
(function () {
  const FIT_PADDING = 16;

  /**
   * 整窗透明参数：鼠标越靠近窗口中心，整窗越透明；离得越远越实。
   * 距离按窗口客户区 CSS 像素算；DOM mousemove 与主进程光标两路都换算成同一坐标系。
   */
  const FADE = {
    fadedWithinPx: 70,    // 中心 70px 内：最淡
    opaqueBeyondPx: 380,  // 超过 380px：完全不透明（窗口半对角线约 452px）
    minOpacity: 0.18,     // 贴中心时的整窗不透明度
    easeMs: 90,           // 跟随时间常数，抹平 30fps 光标台阶
    writeStep: 0.004,     // 变化小于此值不写样式，减少 style recalc
  };

  /** 距离 → 目标整窗不透明度：贴中心最淡，远离全实（smoothstep，两端各有平台） */
  function fadeTargetAlpha(distPx) {
    const span = Math.max(1, FADE.opaqueBeyondPx - FADE.fadedWithinPx);
    let t = (distPx - FADE.fadedWithinPx) / span;
    if (!(t > 0)) return FADE.minOpacity;
    if (t >= 1) return 1;
    t = t * t * (3 - 2 * t);
    return FADE.minOpacity + (1 - FADE.minOpacity) * t;
  }

  /**
   * 距离门控：光标离窗口中心多远才值得动。
   * - renderPx：超过它完全不唤醒渲染（视线也不更新）——鼠标在屏幕别处移动时桌宠保持零帧
   * - fadePx：超过它整窗恒为 1，不再逐帧写样式
   * 窗口 640×640，半对角线约 452px；700 大致是「光标出现在桌宠附近一圈」。
   */
  const NEAR = {
    renderPx: 700,
    fadePx: 450,
  };

  /** 光标在窗口客户区里的坐标 → 到窗口中心的距离（px） */
  function cursorDistance(localX, localY) {
    const cx = (window.innerWidth || 0) / 2;
    const cy = (window.innerHeight || 0) / 2;
    if (!(cx > 0) || !(cy > 0)) return 0;
    if (!Number.isFinite(localX) || !Number.isFinite(localY)) return 0;
    return Math.hypot(localX - cx, localY - cy);
  }

  /**
   * 整窗透明：点击穿透开启时，光标越靠近窗口中心整窗越透明，离得越远越实。
   * 光标位置优先用转发来的 mousemove，窗口外用主进程全局光标补齐。
   */
  function setupWindowFade() {
    const api = window.deskpet;
    if (!api || !api.onCursor || !api.onClickThrough || !api.getClickThrough) return;

    const root = document.documentElement;
    let enabled = false;
    let localX = NaN;
    let localY = NaN;
    let alpha = 1;
    let applied = NaN;
    let raf = 0;
    let lastTick = 0;
    let lastCursorAt = 0;
    let lastDomMove = 0;
    /** getClickThrough 返回前若已收到托盘事件，丢弃过期的初始值 */
    let clickThroughRev = 0;

    /** CSS 变量写在 canvas 上：只让这一个节点失效，不再每帧 recalc 整棵树 */
    function fadeTarget() {
      return document.getElementById('live2d-widget-canvas') || root;
    }

    function writeAlpha(value) {
      if (Math.abs(value - applied) < FADE.writeStep) return;
      applied = value;
      fadeTarget().style.setProperty('--deskpet-fade', value.toFixed(3));
    }

    function tick(now) {
      raf = 0;
      const dt = lastTick ? Math.min(64, Math.max(0, now - lastTick)) : 16;
      lastTick = now;
      if (enabled && !document.hidden) {
        const cx = (window.innerWidth || 0) / 2;
        const cy = (window.innerHeight || 0) / 2;
        if (cx > 0 && cy > 0 && Number.isFinite(localX) && Number.isFinite(localY)) {
          const target = fadeTargetAlpha(Math.hypot(localX - cx, localY - cy));
          alpha += (target - alpha) * (1 - Math.exp(-dt / FADE.easeMs));
          if (target === 1 && alpha > 0.999) alpha = 1;
          writeAlpha(alpha);
        }
      }
      // 光标静止且已收敛就停帧，下一次光标/窗口事件再续，省掉常驻 rAF
      if (now - lastCursorAt < 400 || Math.abs(alpha - applied) > 0.002) {
        raf = requestAnimationFrame(tick);
      } else {
        lastTick = 0;
      }
    }

    function schedule() {
      if (!enabled || raf) return;
      lastTick = 0;
      raf = requestAnimationFrame(tick);
    }

    function setLocal(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      localX = x;
      localY = y;
      lastCursorAt = performance.now();
      schedule();
    }

    function setEnabled(on) {
      clickThroughRev += 1;
      const next = !!on;
      if (next === enabled) return;
      enabled = next;
      if (!enabled) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        lastTick = 0;
        alpha = 1;
        applied = NaN;
        root.classList.remove('deskpet-fade');
        root.style.removeProperty('--deskpet-fade');
        fadeTarget().style.removeProperty('--deskpet-fade');
        return;
      }
      root.classList.add('deskpet-fade');
      schedule();
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedule();
    });

    api.onClickThrough((payload) => {
      setEnabled(!!(payload && payload.enabled));
    });

    api.onCursor((payload) => {
      if (!payload) return;
      const lx = payload.x - payload.winX;
      const ly = payload.y - payload.winY;
      const dist = cursorDistance(lx, ly);

      // 远离窗口：整窗本该是 1，写一次就停，不唤醒渲染、不跑 rAF
      if (dist > NEAR.fadePx) {
        if (enabled) {
          alpha = 1;
          writeAlpha(1);
          if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
          lastTick = 0;
        }
        return;
      }

      // 只有靠近到能看清的范围才唤醒渲染（视线跟随也在这个范围里）
      if (dist <= NEAR.renderPx) touchActivity();

      // 窗口内 mousemove 更跟手；刚收到 DOM 事件时忽略这帧 IPC，避免两路坐标来回跳
      if (performance.now() - lastDomMove < 50) return;
      setLocal(lx, ly);
    });

    window.addEventListener(
      'mousemove',
      (ev) => {
        lastDomMove = performance.now();
        touchActivity();
        setLocal(ev.clientX, ev.clientY);
      },
      { passive: true, capture: true }
    );

    const revAtRequest = clickThroughRev;
    api.getClickThrough().then((on) => {
      if (clickThroughRev !== revAtRequest) return;
      setEnabled(!!on);
    }).catch(() => {});
  }

  setupWindowFade();

  function fillContainer() {
    const container = document.getElementById('live2d-widget-container');
    const canvas = document.getElementById('live2d-widget-canvas');
    if (container) {
      container.style.cssText =
        'position:fixed;inset:0;left:0;right:0;bottom:0;width:100%;height:100%;z-index:1;pointer-events:none;user-select:none;';
    }
    if (canvas) {
      canvas.style.cssText =
        'width:100%;height:100%;pointer-events:auto;display:block;touch-action:none;cursor:grab;';
    }
  }

  /** 纹理长边上限（像素）。模型自带 4096 级图集，640 窗口用不到；2048 后两张图集合计约 24MB。 */
  const TEX_CAP_DEFAULT = 2048;

  /** 渲染层调参入口（electron/preload.js 暴露 deskpet.env；缺省走代码常量） */
  function envNumber(key, fallback) {
    const api = window.deskpet;
    const v = api && api.env ? api.env[key] : undefined;
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
  }

  /**
   * 按长边上限降采样模型纹理，并释放旧 baseTexture 的 GL 纹理。
   * 纹理来自 LPK 解出的 data URL 图像（同源），canvas 不会被污染。
   * @returns {number} 省下的字节数
   */
  function applyTextureBudget(widget) {
    const PIXI = window.PIXI;
    const model = widget && widget.model;
    const list = model && Array.isArray(model.textures) ? model.textures.slice() : null;
    if (!list || !list.length || !PIXI || !PIXI.Texture) return 0;

    const cap = envNumber('texCap', TEX_CAP_DEFAULT);
    let saved = 0;

    for (let i = 0; i < list.length; i++) {
      const tex = list[i];
      const base = tex && tex.baseTexture;
      const src = base && base.resource && base.resource.source;
      const w = (src && (src.naturalWidth || src.width)) || 0;
      const h = (src && (src.naturalHeight || src.height)) || 0;
      if (!w || !h || Math.max(w, h) <= cap) continue;

      const k = cap / Math.max(w, h);
      const nw = Math.max(1, Math.round(w * k));
      const nh = Math.max(1, Math.round(h * k));
      try {
        const canvas = document.createElement('canvas');
        canvas.width = nw;
        canvas.height = nh;
        canvas.getContext('2d').drawImage(src, 0, 0, nw, nh);
        const shrunk = PIXI.Texture.from(canvas);
        if (shrunk && shrunk.baseTexture) shrunk.baseTexture.resolution = 1;
        list[i] = shrunk;
        saved += (w * h - nw * nh) * 4;
        try {
          tex.destroy(true);
        } catch (err) {
          // 旧纹理回收失败不影响画面
        }
      } catch (err) {
        console.warn('[deskpet] 纹理降采样失败 index=' + i, err);
      }
    }

    model.textures = list;
    const im = model.internalModel;
    if (im && Array.isArray(im.textures) && im.textures.length === list.length) {
      im.textures = list;
    }
    if (saved > 0) {
      console.log('[deskpet] 纹理上限 ' + cap + 'px，省下 ' + (saved / 1048576).toFixed(1) + ' MB');
    }
    return saved;
  }

  /**
   * 按模型实际包围盒缩放，并贴齐窗口右下角（透明余量留在左上，便于探出屏幕贴齐桌面右下）
   */
  /**
   * 按模型实际包围盒缩放，并保证整只落在窗口内（右下对齐，禁止飞出窗外）。
   */
  /**
   * 按模型包围盒缩放到窗口内，右下对齐。不要改 anchor（会把 Live2D 变换搞飞）。
   */
  function fitModelToView(widget) {
    const model = widget && widget.model;
    const app = widget && widget.app;
    if (!model || !app) return false;

    const screenW = app.screen.width;
    const screenH = app.screen.height;
    const pad = FIT_PADDING;
    if (!(screenW > 0) || !(screenH > 0)) return false;

    // 用原始像素尺寸估缩放，避免错误 anchor / 脏 bounds
    let baseW = 0;
    let baseH = 0;
    try {
      if (model.internalModel && model.internalModel.width && model.internalModel.height) {
        baseW = model.internalModel.width;
        baseH = model.internalModel.height;
      }
    } catch (e) {
      // ignore
    }

    model.scale.set(1);
    try {
      if (typeof model.updateTransform === 'function') model.updateTransform();
    } catch (e) {
      // ignore
    }
    let b = model.getBounds(true);
    if (!(baseW > 1) || !(baseH > 1)) {
      if (!b || !(b.width > 1) || !(b.height > 1)) return false;
      baseW = b.width;
      baseH = b.height;
    }

    const scale = Math.min(
      (screenW - pad * 2) / baseW,
      (screenH - pad * 2) / baseH,
      1
    );
    if (!(scale > 0) || !Number.isFinite(scale)) return false;
    model.scale.set(scale);

    try {
      if (typeof model.updateTransform === 'function') model.updateTransform();
    } catch (e) {
      // ignore
    }
    b = model.getBounds(true);
    if (!b || !(b.width > 1) || !(b.height > 1)) return false;

    // 先居中，再推到右下，最后夹紧
    model.position.set(
      model.position.x + (screenW / 2 - (b.x + b.width / 2)),
      model.position.y + (screenH / 2 - (b.y + b.height / 2))
    );
    try {
      if (typeof model.updateTransform === 'function') model.updateTransform();
    } catch (e) {
      // ignore
    }
    b = model.getBounds(true);
    model.position.set(
      model.position.x + ((screenW - pad) - (b.x + b.width)),
      model.position.y + ((screenH - pad) - (b.y + b.height))
    );
    try {
      if (typeof model.updateTransform === 'function') model.updateTransform();
    } catch (e) {
      // ignore
    }
    b = model.getBounds(true);
    let dx = 0;
    let dy = 0;
    if (b.x < pad) dx += pad - b.x;
    if (b.y < pad) dy += pad - b.y;
    if (b.x + dx + b.width > screenW - pad) dx -= b.x + dx + b.width - (screenW - pad);
    if (b.y + dy + b.height > screenH - pad) dy -= b.y + dy + b.height - (screenH - pad);
    if (dx || dy) {
      model.position.set(model.position.x + dx, model.position.y + dy);
    }

    try {
      if (app.renderer && app.stage) app.renderer.render(app.stage);
    } catch (e) {
      // ignore
    }
    return true;
  }

  /** 纹理/包围盒可能晚几帧才就绪 */
  function fitModelToViewWithRetry(widget, attempt) {
    const n = attempt || 0;
    const ok = fitModelToView(widget);
    // 拟合成功后再上报，避免未缩放前的超大包围盒把整窗当成命中区
    if (ok) reportHitBounds(widget);
    if (ok || n >= 40) {
      if (!ok) reportHitBounds(widget);
      return;
    }
    setTimeout(() => fitModelToViewWithRetry(widget, n + 1), 100);
  }


  /**
   * 全屏视线跟踪：根据屏幕光标相对窗口中心更新 focusController
   * （点击穿透时窗口收不到 mousemove，必须用主进程光标）
   */
  function setupScreenTracking(widget) {
    const api = window.deskpet;
    if (!api || !api.onCursor) return;

    let boundsTick = 0;
    api.onCursor((payload) => {
      if (!payload) return;
      // 远离桌宠：不更新视线、也不重算包围盒（省掉每 6 帧一次的 getBounds）
      if (cursorDistance(payload.x - payload.winX, payload.y - payload.winY) > NEAR.renderPx) {
        return;
      }
      // 动作会微变包围盒，隔几帧同步一次即可
      if (boundsTick % 6 === 0) {
        reportHitBounds(widget);
      }
      boundsTick += 1;

      // 点击穿透由主进程按 hitBounds 切换 setIgnoreMouseEvents，渲染侧不调 setMouseIgnore

      const model = widget && widget.model;
      const focus =
        model &&
        model.internalModel &&
        model.internalModel.focusController;
      if (!focus || typeof focus.focus !== 'function') return;

      const cx = payload.winX + payload.winW / 2;
      const cy = payload.winY + payload.winH / 2;
      // 以当前显示器宽高的一半为满偏量，鼠标到屏边即看向极限
      const rangeX = Math.max(payload.screenW / 2, 1);
      const rangeY = Math.max(payload.screenH / 2, 1);
      let fx = (payload.x - cx) / rangeX;
      let fy = (payload.y - cy) / rangeY;
      fx = Math.max(-1, Math.min(1, fx));
      fy = Math.max(-1, Math.min(1, fy));
      // Live2D 垂直方向与屏幕相反
      focus.focus(fx, -fy);
    });
  }

  /**
   * 把模型包围盒上报给主进程（拖动 / 动态点击穿透用）
   */
  function reportHitBounds(widget) {
    const api = window.deskpet;
    if (!api || !api.setHitBounds) return;
    const model = widget && widget.model;
    if (!model || typeof model.getBounds !== 'function') return;

    const bounds = model.getBounds(true);
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return;

    const PAD = 12; // 略扩命中，避免角色边缘点到空白穿透
    api.setHitBounds({
      x: bounds.x - PAD,
      y: bounds.y - PAD,
      width: Math.max(0, bounds.width + PAD * 2),
      height: Math.max(0, bounds.height + PAD * 2),
    });
  }

  /**
   * 在动作组中按名称片段查找索引
   * @param {Record<string, Array<{ Name?: string }>>} groups
   * @param {string} group
   * @param {string} namePart
   * @returns {number}
   */
  function findMotionIndex(groups, group, namePart) {
    const list = groups && groups[group];
    if (!Array.isArray(list)) return -1;
    return list.findIndex((m) => (m && m.Name ? m.Name : '').includes(namePart));
  }

  /**
   * 全局键鼠 → 播放「桌面」组动作
   * 打字→按键1/2/3，回车→回车，鼠标左键→右、右键→左
   */
  function setupInputReaction(widget) {
    const api = window.deskpet;
    if (!api || !api.onInput || !widget) return;

    const group = '桌面';
    const keyNames = ['按键1', '按键2', '按键3'];
    let keyIndices = null;
    let enterIndex = -1;
    let leftIndex = -1;
    let rightIndex = -1;

    function ensureIndices() {
      if (keyIndices) return;
      const groups = widget.motionGroups || {};
      keyIndices = keyNames
        .map((n) => findMotionIndex(groups, group, n))
        .filter((i) => i >= 0);
      enterIndex = findMotionIndex(groups, group, '回车');
      leftIndex = findMotionIndex(groups, group, '/左.motion3');
      rightIndex = findMotionIndex(groups, group, '/右.motion3');
      if (leftIndex < 0) leftIndex = findMotionIndex(groups, group, '左');
      if (rightIndex < 0) rightIndex = findMotionIndex(groups, group, '右');
    }

    api.onInput((payload) => {
      ensureIndices();
      if (!widget.playMotion || !payload) return;

      if (payload.type === 'enter') {
        if (enterIndex >= 0) widget.playMotion(group, enterIndex);
        return;
      }

      if (payload.type === 'left') {
        if (leftIndex >= 0) widget.playMotion(group, leftIndex);
        return;
      }

      if (payload.type === 'right') {
        if (rightIndex >= 0) widget.playMotion(group, rightIndex);
        return;
      }

      if (payload.type === 'type' && keyIndices && keyIndices.length) {
        const idx = keyIndices[Math.floor(Math.random() * keyIndices.length)];
        widget.playMotion(group, idx);
      }
    });
  }

  /** 空闲停帧参数 */
  const IDLE = {
    pauseAfterMs: 3000, // 最后一次交互后多久允许停帧
    minUptimeMs: 5000,  // 启动后多久才允许停（等纹理/包围盒稳定）
    tickMs: 500,        // 检查间隔
  };

  /** 唤醒渲染（光标/点击/按键调用）；未初始化时是空操作 */
  function touchActivity() {
    if (typeof window.__deskpetResume === 'function') window.__deskpetResume();
  }

  /**
   * 空闲时停掉渲染循环。
   * pixi 的 Application.ticker 负责 render，Live2DModel.autoUpdate 挂在
   * PIXI.Ticker.shared 上负责 moc/physics，两个都停才是真正的零帧。
   */
  function setupIdlePause(widget) {
    const app = widget && widget.app;
    const model = widget && widget.model;
    if (!app || !app.ticker) return;

    const PIXI = window.PIXI;
    const shared = PIXI && PIXI.Ticker ? PIXI.Ticker.shared : null;
    const born = performance.now();
    let lastActive = born;
    let paused = false;

    function animating() {
      const mm = model && model.internalModel && model.internalModel.motionManager;
      if (!mm || typeof mm.isFinished !== 'function') return true; // 拿不到播放状态就不停
      try {
        return !mm.isFinished();
      } catch (err) {
        return true;
      }
    }

    function resume() {
      lastActive = performance.now();
      if (!paused) return;
      paused = false;
      try { if (shared) shared.start(); } catch (err) { /* ignore */ }
      try { model.autoUpdate = true; } catch (err) { /* ignore */ }
      app.ticker.start();
    }

    function pause() {
      if (paused) return;
      paused = true;
      try { model.autoUpdate = false; } catch (err) { /* ignore */ }
      app.ticker.stop();
      try { if (shared) shared.stop(); } catch (err) { /* ignore */ }
    }

    // 动起来时也只要一半帧率
    app.ticker.maxFPS = 30;

    const playMotion = widget.playMotion;
    if (typeof playMotion === 'function') {
      widget.playMotion = function () {
        resume();
        return playMotion.apply(widget, arguments);
      };
    }
    window.addEventListener('pointerdown', resume, true);
    window.__deskpetResume = resume;

    setInterval(function () {
      if (paused) return;
      if (performance.now() - born < IDLE.minUptimeMs) return;
      if (performance.now() - lastActive < IDLE.pauseAfterMs) return;
      if (animating()) return;
      pause();
    }, IDLE.tickMs);
  }

  function start() {
    if (typeof Live2DWidget === 'undefined' || !Live2DWidget.init) {
      console.error('Live2DWidget 未加载');
      return;
    }

    const w = window.innerWidth || 640;
    const h = window.innerHeight || 640;

    const widgetOptions = {
      lpkFile: './model/pet.lpk',
      width: w,
      height: h,
      position: 'right',
      bottom: 0,
      // 初始 scale 仅占位，加载后由 fitModelToView 覆盖
      scale: 0.25,
      modelX: 0.5,
      modelY: 0.5,
      modelYOffset: 0,
      mobileWidth: w,
      mobileHeight: h,
      mobileScale: 0.25,
      mobilePosition: 'right',
      mobileBottom: 0,
      mobileModelX: 0.5,
      mobileModelY: 0.5,
      mobileModelYOffset: 0,
      draggable: false,
      hitAreaMapping: {
        左手: '书',
        右手: '右耳',
        左耳: '左耳',
        右耳: '右耳',
        头: '生日帽',
        身体: '跟宠',
      },
      excludeMotions: ['Idle'],
      libUrls: {
        cubismCore: './libs/cubismcore.min.js',
        pixi: './libs/pixi.min.js',
        live2d: './libs/live2d.min.js',
        pixiLive2d: './libs/pixi-live2d-display.min.js',
        jszip: './libs/jszip.min.js',
      },
    };

    window.DESKPET_CONFIG = { options: widgetOptions };

    Live2DWidget.init(widgetOptions)
      .then((widget) => {
        fillContainer();
        // 先把 4096 级图集降到窗口够用的尺寸，再测包围盒（渲染一次就会上传纹理）
        applyTextureBudget(widget);
        // 等一帧再测量，确保纹理与 bounds 就绪
        fitModelToViewWithRetry(widget, 0);
        setupScreenTracking(widget);
        setupInputReaction(widget);
        setupIdlePause(widget);
        window.__deskpetWidget = widget;
      })
      .catch((err) => {
        console.error('桌宠初始化失败:', err);
      });
  }

  if (document.readyState === 'complete') {
    start();
  } else {
    window.addEventListener('load', start);
  }
})();
