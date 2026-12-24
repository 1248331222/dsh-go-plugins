# dflash（九头蛇刷机）

dsh-go 原生插件：在对话里选一个刷机包，交给 AI 通过九头蛇（Dioxamine 增强版）的本地执行桥完成刷机，主面板实时显示进度。

## 组成

- **输入框上方胶囊「刷机」** + 状态条「九头蛇：已连接/未连接」。
- **文件管理器**（弹窗、不分页、默认从 `/sdcard` 开始）：文件夹在前、文件在后，显示大小与时间；点文件选中并自动关闭回主面板。
- **主面板**：连接状态、已选刷机包、实时进度、`选择刷机包` / `开始`。
- **内置 MCP（自动注册）**：插件加载时自动向 `mcp-manager` 注册 `flash` server（`flash_connect / flash_inspect / flash_extract / flash_readText / flash_plan / flash_run / flash_approve / flash_resume / flash_status`），无需手写 profile 配置；卸载插件自动撤掉。

## 依赖

- dsh-go 手机 App（支持原生插件桥、视图 v2）。
- 九头蛇（Dioxamine 增强版，`io.github.rhythmcache.dioxamine.enhanced`）打开「暴露执行接口」开关：
  - 写出 `/sdcard/Download/DSH-Go/dioxamine-bridge.json`（`{enabled,port,token}`），并提供 `GET /ping`、`POST /jobs`、`GET /jobs/:id`（含 `progress`）。

## 安装

一行命令（Release）：

```sh
dsh plugin --profile web add https://github.com/1248331222/dsh-go-plugins/releases/download/dflash-v0.1.0/dsh-go-plugin-dflash-0.1.0.tgz
```

离线包（本地 tgz）：

```sh
dsh plugin --profile web add /sdcard/Download/DSH-Go/dsh-go-plugin-dflash-0.1.0.tgz
```

也可在 App：`设置 › 插件 › 已安装 › 从本地导入` 选该 `.tgz`。安装后**重启引擎**。

> 若之前装过开发版 `local-dflash`，先 `dsh plugin --profile web remove local-dflash`，避免出现两个同名胶囊/MCP。

## 使用

1. 九头蛇里打开「暴露执行接口」，确认状态条显示「九头蛇：已连接」。
2. 点胶囊「刷机」→「选择刷机包」→ 从 `/sdcard` 进目录点包 → 自动回主面板。
3. 点「开始」→ 输入框出现开场白（含包路径），点发送。
4. AI 调 `flash_extract` 在 DSH Go 侧解压/扫镜像、读脚本、出步骤，你确认后 `flash_run`；主面板显示 `刷机进度：flashFile <分区> xx%`。
5. 出错时 AI 按诊断手册解释、给方案、修复，直到 `bootCheck` 确认开机。

## 目录

```
lib/index.js        插件（UI / 文件管理器 / 进度读取 / 自动注册 MCP）
mcp/                内置 MCP 服务端（含解压、监督器、错误手册、九头蛇客户端）
cordis.patch.yml    Cordis bundle patch
```

## 许可

MIT
