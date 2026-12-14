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

## 穿透时径向桌面透视（已作废）

更新：2026-09-22，2026-12-14 被上一条取代

点击穿透开启时，角色在光标周围约 70px（中心段全透，外圈较硬） 做径向镂空：中心完全透明（看见下层），向外线性渐变到完全不透明。关闭穿透（托盘或设置）后立即去掉镂空；整窗仍忽略鼠标，`setIgnoreMouseEvents(true, { forward: true })` 只用来接收移动。

## 下一步

- 需要时再补 `GROK_BOT_PARITY.md` 骨架；穿透语义变更请同步本文件
