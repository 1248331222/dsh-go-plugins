# dsh-go-plugins

给 [dsh-go](https://github.com/ccch1mneyyy/dsh-go) 手机 App 写的原生插件。

## 插件

| 插件 | 版本 | 说明 |
| --- | --- | --- |
| [小浣熊](plugins/raccoon) | 0.1.0 | 扫码登录商汤小浣熊，看积分、领奖励、用它的模型 |
| [dflash](plugins/dflash) | 0.1.0 | 选刷机包并让 AI 通过九头蛇（Dioxamine 增强版）桥刷机，主面板实时进度 |

## 一行命令安装

```sh
# 小浣熊
dsh plugin --profile web add https://github.com/1248331222/dsh-go-plugins/releases/download/v0.1.0/dsh-go-plugin-raccoon-0.1.0.tgz
# dflash（九头蛇刷机）
dsh plugin --profile web add https://github.com/1248331222/dsh-go-plugins/releases/download/dflash-v0.1.0/dsh-go-plugin-dflash-0.1.0.tgz
```

`dsh plugin add` 直接接受 Release 的 tgz URL，无需先下载、无需 `/tmp` 中转。安装后重启引擎（`设置 › 本机引擎`）。

## 安装（其他方式）

### 手机 App 本地导入

下载安装包：[**dsh-go-plugin-raccoon-0.1.0.tgz**](https://github.com/1248331222/dsh-go-plugins/releases/download/v0.1.0/dsh-go-plugin-raccoon-0.1.0.tgz) · [**dsh-go-plugin-dflash-0.1.0.tgz**](https://github.com/1248331222/dsh-go-plugins/releases/download/dflash-v0.1.0/dsh-go-plugin-dflash-0.1.0.tgz)

1. 先卸载已装的同名插件（`设置 › 插件 › 已安装`）
2. `设置 › 插件 › 已安装` → 顶部「**从本地导入**」→ 选刚下载的 `.tgz`
3. 核对包名与来源后安装
4. 重启引擎（`设置 › 本机引擎`）

> 全部版本见 [Releases](https://github.com/1248331222/dsh-go-plugins/releases)。

### 命令行（克隆仓库）

```sh
git clone https://github.com/1248331222/dsh-go-plugins.git
dsh plugin --profile web add "link:$PWD/dsh-go-plugins/plugins/raccoon"
```

## 这是什么

dsh-go 的原生插件用 `package.json` 的 `dshGo` 字段声明 App 里出现什么（胶囊、状态条、面板、菜单项），`lib/index.js` 在引擎里处理点按、推数据。App 只画声明和 JSON 视图，不执行插件代码。

这类插件主要用 DSH 的 `ctx.dshGo` 接口；需要提供模型或工具的插件则同时是 Cordis bundle。

## 许可

各插件均为 MIT，见各自目录。
