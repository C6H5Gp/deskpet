# 桌宠进度

安装、开发和发版以仓库根目录的 README 为准。本文件只保留过程记录。

更新：2026-09-21 23:15 Asia/Shanghai

## 点击穿透（验收通过）

- **默认**：新安装或未保存该键时默认开启；已显式保存 `clickThrough: false` 保持关闭
- **开穿透**：整窗（含本体）都穿，点击落到下层窗口
- **关穿透**：正常点击 / 拖动本体
- **验收**：用户 ook 通过（2026-09-21）
- **落点**：
  - 工作区热修：`desktop-init.js` / `electron/main.js` / `preload.js`（`F:\桌宠`）
  - 安装版 asar 已热修：`%LocalAppData%\Programs\deskpet\resources\app.asar`（约 22:09）
  - 备份：`_hotfix_backup\clickthrough-full-20260921220913`
- **备注**：尚未 git commit；后续穿透 / 窗口归属前端

## 整窗按光标距离透明化（替代径向透视）

更新：2026-12-14

点击穿透开启时，取消「光标处 70px 径向镂空」，改为整窗不透明度只跟随光标到**窗口中心**的距离：**越近越透明，越远越实**。

| 光标到窗口中心 | 整窗不透明度 |
|---|---|
| ≤ 70px | 0.18（最淡） |
| 225px | 约 0.59 |
| 320px（边缘中点） | 约 0.92 |
| ≥ 380px（含窗口四角） | 1.00（完全不透明） |

- 曲线：smoothstep（两端各留平台），alpha 再用 90ms 指数跟随逼近目标，抹平主进程 33ms 光标回报的台阶。
- 实现：`deskpet/desktop-init.js`（`FADE` 常量、`fadeTargetAlpha`、`setupWindowFade`）+ `deskpet/pet.html`（`html.deskpet-fade body { opacity: var(--deskpet-fade) }`）。
- **不动主进程**：`mainWindow.setOpacity` 会被 `electron/main.js:537-542` 的 800ms 看门狗强制复位成 1（另有 462 / 476-478 / 557 三处 `setOpacity(1)`），所以走渲染层 CSS。
- 关闭穿透（托盘）→ 移除 `deskpet-fade` class，整窗立即回到 1.0。
- 参数手感只改 `FADE`：`fadedWithinPx` / `opaqueBeyondPx` / `minOpacity`。

## 按光标距离唤醒渲染（v1.0.4）

更新：2026-12-21

**现象**：v1.0.3 之后用户反馈整机仍卡，隐藏桌宠后好转。

**实测（v1.0.3 运行中，桌宠可见）**：

- 桌宠自身 GPU 引擎：60 秒 27 次采样、5 分钟 136 次采样，**全部 0.0%**（停帧有效）。
- 同期 DWM p50 23.5%→27.2%、系统总 GPU ≈50–55%（Edge 15–37% + 动态壁纸 6–25% + DWM 为主）。
- 对照：窗口 95% 移出屏幕 DWM 23.2 / 总量 49.0%，缩到 320×320 无变化（22.8 / 23.7），全尺寸可见 24.5 / 49.7 —— **空载时桌宠的存在感约 1 个百分点**。
- 真正的持续开销：`desktop-init.js` 的 `api.onCursor` 每帧都调 `touchActivity()`，**鼠标在屏幕任何位置移动都会让渲染进程 30fps 跑**（并更新视线）；fade 的 CSS 变量每帧写在 `documentElement` 上；主进程 33ms 无条件发 `pet:cursor`。

**改动（提交 67177d1）**：

- `deskpet/desktop-init.js`：`NEAR.renderPx = 700` / `NEAR.fadePx = 450` 距离门控 —— 远离时不唤醒 ticker、不更新视线、不重算包围盒；fade 的 CSS 变量改写到 `#live2d-widget-canvas` 上；远离时写一次 1.0 就停 rAF。
- `electron/main.js`：光标离窗口中心 >`CURSOR_NEAR_PX`(900) 时**停止发送** `pet:cursor`，回到范围内立即补发；800ms 看门狗改成状态不符才重申置顶；穿透去掉 `forward:true`（光标位置本就由主进程轮询提供，那套鼠标转发是纯开销）。

**验证（开发版 + CDP，全程没有动真实光标）**：

| 状态 | 结果 |
|---|---|
| 窗口在右下，光标距中心 2200px | `deskpet.onCursor` 回调 **0 次**，ticker `false` |
| 把窗口移到光标旁边（距中心 320px） | 500ms 内 ticker `true`、opacity **0.922**（与曲线一致）、IPC 1 帧 |
| 光标不动等 5 秒 | ticker 回到 `false` |
| 移回右下 | IPC 不再增加 |

**发布**：v1.0.4（Release run 50660067155），已静默装到本机；上一版备份 `%TEMP%\deskpet-app-backup-103-20261221020129`。

## 显存 / GPU 占用治理

更新：2026-12-21

**现象**：v1.0.2 在空闲（没人动鼠标、无动作播放）时仍 60fps 持续渲染；GPU 进程常驻约 160MB，GPU 3D 引擎 15–26%，renderer 与 GPU 进程各约 13–33% 单核。

**定位**：

- 模型 `deskpet/model/pet.lpk`（`config.mlve` 里 `type: STD2_0`，文件名 seed = `hash(id + 文件名)` 的 LCG-XOR 加密）内 `model3.json` 引用两张图集：WebP **4096×4096**（RGBA 64MB）+ PNG **4096×2048**（RGBA 32MB），合计 96MB；而窗口只有 640×640（本机 DPI 96，canvas 也是 640×640）。
- `deskpet/libs/lpkr.min.js` 的 `new PIXI.Application({...})` 没传 `autoStart:false`，Application 的 ticker 每帧 `render()`；`pixi-live2d-display` 的 `autoUpdate` 又挂在 `PIXI.Ticker.shared` 上跑 moc/physics；`electron/main.js` 是 `backgroundThrottling:false` → 两者叠加，永不空闲。
- v1.0.2 的 fade 给 `body` 上了 `will-change: opacity`（常驻合成层）+ 常驻 rAF，进一步放大每帧整窗重合成。

**改动**：

- `deskpet/desktop-init.js`
  - `applyTextureBudget()`：加载后按长边 2048 降采样模型纹理并 `destroy()` 旧 baseTexture；可用 `DESKPET_TEX_CAP` 覆盖（4096 = 关闭）。
  - `setupIdlePause()`：空闲 3s 且 `motionManager.isFinished()` 时同时停 `app.ticker` 与 `PIXI.Ticker.shared`（`model.autoUpdate=false`），光标 / 点击 / 按键 / `playMotion` 唤醒；`app.ticker.maxFPS = 30`。
  - fade 的 rAF 收敛后停帧，光标事件再续。
- `deskpet/pet.html`：透明度从 `body` 挪到 `#live2d-widget-canvas`，去掉 `will-change`。
- `electron/preload.js`：暴露 `deskpet.env.texCap`。
- `electron/main.js`：光标 IPC 只在光标或窗口几何变化时发送（不再 30fps 空转）。
- `scripts/gpu-probe.ps1`：按主进程 pid 圈进程树，采 GPU 内存 / 引擎利用率 / 各进程 CPU，用于 before-after。

**验收（同机 A/B：开发版 + 独立 `--user-data-dir`，停帧后采 6s，两组各跑两轮）**：

| 指标 | 4096（关闭降采样） | 2048（默认） |
|---|---|---|
| 纹理实际尺寸（CDP） | 4096×4096, 4096×2048 | 2048×2048, 2048×1024 |
| GPU Local Usage | 186.3 / 186.8 MB | 153.0 / 153.6 MB |
| GPU 进程工作集 | 289.2 / 289.4 MB | 186.3 / 216.2 MB |
| 空闲 GPU 3D 引擎 | 0% | 0% |
| 空闲 CPU（三进程合计） | 6.3% 单核 | 5.4–6.9% 单核 |

- 停帧本身：旧版（持续渲染）引擎 26.5% → 停帧后 0%，三进程 CPU 33.2% → 5–7% 单核。
- 纹理降采样：`GPU Local −33MB`、`GPU 进程工作集 −73～103MB`（`GPU Process Memory` 计数器本身有 ±20MB 抖动，以工作集为准）。
- 视觉：2048 与 4096 同姿势截图无可辨差异（角色在 608×483 内渲染）。
- 停帧/唤醒链路已用 CDP 验证：`started:false → 调用 __deskpetResume() → started:true`。

- 长时间空闲（停帧 6 分钟，同一进程）GPU Local 继续被系统回收：145 → 102 → 44 → **38.4 MB**（min 1–6 依次 145.1 / 145.1 / 44.3 / 102.9 / 102.9 / 38.4），此时 `GPU_Eng_% = 0`、三进程合计 7.5% 单核；旧版持续渲染时该值稳定在 159.8–160.4 MB 不下降。
- 注意：`\GPU Process Memory(*)\Local Usage` 在本机（UMA iGPU + 多个虚拟显示适配器）单次读数抖动可达 ±100MB，判定以「同一进程多点采样 + GPU 进程工作集」为准，不要拿单次读数下结论。

## 穿透时径向桌面透视（已作废）

更新：2026-09-22，2026-12-14 被上一条取代

点击穿透开启时，角色在光标周围约 70px（中心段全透，外圈较硬） 做径向镂空：中心完全透明（看见下层），向外线性渐变到完全不透明。关闭穿透（托盘或设置）后立即去掉镂空；整窗仍忽略鼠标，`setIgnoreMouseEvents(true, { forward: true })` 只用来接收移动。

## 下一步

- 需要时再补 `GROK_BOT_PARITY.md` 骨架；穿透语义变更请同步本文件
