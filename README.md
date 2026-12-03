<div align="center">
  <h1>轻影解析 · video-downloader-web</h1>

  <p><strong>粘贴分享链接或口令 → 自动去水印 / 解析全清晰度 → 在线预览与 FFmpeg 无损合并下载</strong></p>

  <p>
    本地全栈 Web 应用（Node.js + 原生前端 + FFmpeg）<br>
    支持 <strong>抖音无水印视频（最高 4K）/ 图文实况</strong> 与 <strong>B 站高清视频（免登录 720P / 扫码自动续期解锁 1080P+ &amp; 4K）</strong>
  </p>
</div>

<p align="center">
  <a href="https://github.com/Chenzhouhui/video-downloader-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Chenzhouhui/video-downloader-web/ci.yml?branch=main&style=flat-square&logo=github&label=CI" alt="CI"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22">
  <img src="https://img.shields.io/badge/FFmpeg-Required-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Telemetry-None-2ea44f?style=flat-square" alt="No Telemetry">
</p>

---

## 界面预览

<p align="center">
  <img src="docs/preview-home.png" width="31%" alt="首页与解析记录">
  &nbsp;
  <img src="docs/preview-parse.png" width="31%" alt="视频解析与在线预览">
  &nbsp;
  <img src="docs/preview-login.png" width="31%" alt="B 站扫码登录与自动续期">
</p>

<p align="center"><sub>首页与历史记录 · 解析结果与预览 · B 站扫码登录（支持自动续期）</sub></p>

---

## 功能亮点

- **抖音全清晰度无水印解析**：
  - 支持带中文文案的 App 分享口令（`https://v.douyin.com/...`）、PC/移动网页链接（`douyin.com/video/...`、`douyin.com/note/...`、`?modal_id=...`）。
  - 优先使用本机无头 Edge/Chrome（CDP）捕获页面签名 `/aweme/v1/web/aweme/detail/` 响应，获取完整清晰度阶梯（`2160P 4K` / `1440P` / `1080P` / `720P`）；失败时自动回退 `iesdouyin` `slidesinfo` 与 `_ROUTER_DATA`。
  - 支持图文笔记无水印原图与 Live Photo 实况视频提取，以及独立背景音乐下载。
- **B 站 WBI 签名与扫码自动续期**：
  - 支持 `b23.tv` 短链、`bilibili.com/video/BV...`、`av...`、裸 `BV`/`av` 号及多 P 分集选集（`?p=`）。
  - 完整实现 WBI 签名（`w_rid` / `wts`）与 `buvid3` / `buvid4` 指纹初始化；**未登录状态**即可直出 `720P` 有声 MP4。
  - **扫码一次、自动续期**：网页内 B 站 APP 扫码登录一次即可保存 `refresh_token`，服务启动时、每 6 小时后台巡检及解析前自动通过 `CorrespondPath`（RSA-OAEP SHA-256）完成 Cookie 续期闭环。
- **本地 FFmpeg 无损混流 & 安全流代理**：
  - 抖音 DASH 分片与 B 站 1080P/4K 音画分离流自动在本地下载并用 `ffmpeg -c copy -movflags +faststart` 秒级无损合成为标准有声 MP4。
  - 基于随机临时 Token 的流媒体代理（`/api/stream/:token`），自动附带平台防盗链 `Referer` 与 `User-Agent`，支持 `Range` 拖动在线预览及备用 CDN 自动切换。

---

## 平台支持能力

| 平台 | 支持链接形态 | 最高清晰度 | 特色能力 |
| --- | --- | --- | --- |
| **抖音** | `v.douyin.com` 短链口令、`douyin.com/video\|note`、`?modal_id=` | 最高 `4K` / `1080P`（取决于原片） | 自动去水印、DASH 音画自动合成、图文原图 + Live Photo 实况提取 |
| **哔哩哔哩** | `b23.tv` 短链、`bilibili.com/video/BV\|av`、裸 `BV`/`av` 号 | 免登录 `720P` / 登录后 `1080P60` / `4K` | 多 P 分集切换、WBI 防风控签名、扫码一次自动续期 Cookie |

---

## 环境要求

- **Node.js** `>= 22.0.0`（使用了内置全局 `fetch` 与 `WebSocket`；当前验证环境 `v24.16.0`）
- **FFmpeg**（用于将音画分离的 DASH 流无损合并为 MP4，请确保 `ffmpeg` 已加入系统 `PATH`）
- **Chrome / Edge（可选，推荐）**：用于抖音 1080P/4K 全阶梯清晰度捕获；未安装时会自动回退到纯 HTTP 接口

---

## 快速开始

### 方式一：命令行启动（Windows / macOS / Linux）

```bash
git clone https://github.com/Chenzhouhui/video-downloader-web.git
cd video-downloader-web
npm install
npm start
```

启动后在浏览器访问：**http://127.0.0.1:3456**

### 方式二：Windows 一键启动

安装依赖后，直接双击项目根目录的 `start.bat`，将自动打开浏览器并启动本地服务。

---

## 环境变量配置

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3456` | HTTP 服务监听端口 |
| `HOST` | `127.0.0.1` | 监听地址（如需局域网访问可设为 `0.0.0.0`） |
| `CHROME_PATH` | 自动探测 | 自定义本机 Chrome / Edge / Chromium 可执行文件路径 |

---

## 项目结构

```text
video-downloader-web/
├── server.js                  # HTTP 服务端入口与 API 路由
├── start.bat                  # Windows 一键启动脚本
├── src/
│   ├── mediaStore.js          # 临时媒体 Token 池与防盗链 Range 流代理
│   ├── jobManager.js          # 音视频并发下载与 FFmpeg 无损混流队列
│   └── parsers/
│       ├── detect.js          # 分享文案提取、平台识别与文件名清理
│       ├── douyin.js          # 抖音 CDP 捕获 / slidesinfo / _ROUTER_DATA 解析
│       └── bilibili.js        # B 站 WBI 签名、扫码登录与 Cookie 自动续期
├── public/                    # 原生前端静态页面（index.html / styles.css / app.js）
├── tests/                     # node:test 单元测试
└── docs/                      # README 预览截图
```

---

## 运行测试

```bash
npm test
```

---

## 隐私与免责声明

- **纯本地运行与隐私安全**：本工具无任何第三方远程服务器或统计上报；B 站登录凭证（`SESSDATA`、`refresh_token` 等）仅保存在本机 `data/bili-cookie.json`（已被 `.gitignore` 忽略，不会随代码提交）。
- **免责声明**：本项目仅供个人学习研究、本地网络技术交流及下载拥有合法版权或作者授权的视频内容使用。请严格遵守目标平台的服务条款与相关法律法规，勿用于任何商业盈利或侵权传播用途。
