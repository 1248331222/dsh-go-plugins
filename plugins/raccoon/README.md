# 小浣熊 · dsh-go 插件

在 **dsh-go** 手机 App 的原生界面里用商汤小浣熊（[xiaohuanxiong.com](https://xiaohuanxiong.com)）账号：

- 点胶囊**扫码登录**，不出 App
- 面板里看**可用积分**和积分构成（奖励 / 每日 / 会员 / 充值）
- 一键领取**登录奖励**（一次性）
- 查看**积分明细**
- 状态条实时显示剩余积分
- 登录后的模型直接出现在 DSH 模型选择器里，就绪即用

## 安装

要求 dsh-go 本机引擎（DSH `^0.3.0-rc.2` 且 `< 0.4.0`）。

**下载安装包**：[dsh-go-plugin-raccoon-0.1.0.tgz](https://github.com/1248331222/dsh-go-plugins/releases/download/v0.1.0/dsh-go-plugin-raccoon-0.1.0.tgz)

在手机上：

1. 先卸载已装的同名插件（`设置 › 插件 › 已安装`）
2. `设置 › 插件 › 已安装` → 顶部「**从本地导入**」→ 选下载好的 `.tgz`
3. 核对包名与来源，点安装
4. 重启引擎（`设置 › 本机引擎`）

命令行安装：

```sh
git clone https://github.com/1248331222/dsh-go-plugins.git
dsh plugin --profile web add "link:$PWD/dsh-go-plugins/plugins/raccoon"
```

装好后如果胶囊没出现，在 `设置 › 本机引擎` 重启一次引擎。

## 使用

1. 点输入框上方的「**小浣熊**」胶囊
2. 点「**扫码登录**」，用微信扫描面板里的二维码并在手机上确认
3. 登录成功后模型自动启用，回到对话在模型选择器里选「小浣熊」下的模型

> 二维码在手机屏幕上，可以用截图后微信「扫一扫 › 相册」识别，或用另一台设备扫。

## 关于「签到」

小浣熊**没有每日签到领积分的机制**。查证过的接口：

| 接口 | 内容 |
| --- | --- |
| `GET /api/web/points/v1/balance` | 可用积分与各积分池 |
| `GET /api/web/points/v1/tasks` | 邀请任务 + 新手任务（不确定时） |
| `GET /api/web/points/v1/bills` | 消耗账单 |
| `POST /api/web/desktop/v1/login/points/grant` | 一次性登录奖励 |
| `*/checkin`、`*/sign` | 均返回 404，不存在 |

积分来源是**登录奖励 + 邀请 + 每日赠送额度**。其中 `daily_points` 由服务端自动发放，不需要手动领取，插件只如实显示。本插件不会做一个点了没反应的假签到按钮。

## 数据与凭据

- 登录凭据存在 DSH 凭据库（`dsh-raccoon-connect/account`），不写入插件目录。
- 模型目录快照与模型启停设置写入 `<profile>/.dsh-raccoon-connect/state/`。
- 对话请求走插件内置的回环地址转换服务，不对外暴露。
- 插件不读取、不记录、不上传你的密码或任何 token 明文；错误信息在显示前会把 token 形状的内容替换为 `[token]`。

## 上游与许可

本插件基于 [`@jamesguooo/dsh-raccoon-connect`](https://www.npmjs.com/package/@jamesguooo/dsh-raccoon-connect)（MIT）改造，修复了其 bundle 名称缺少 scope 导致无法加载的问题，并新增 dsh-go 原生界面。

MIT
