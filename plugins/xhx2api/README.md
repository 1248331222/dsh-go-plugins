# 小熊反代 · dsh-go 插件

在 **dsh-go** 手机 App 的原生界面里监控一台**已经在运行**的
[xiaohuanxiong2api](https://github.com/haoxinyu1/xiaohuanxiong2api) 反代服务。

它是本合集仓库（`dsh-go-plugins`）的第一代插件。

## 它做什么

- 输入框上方的**状态条**：点按打开面板
- 输入框加号里的**工具入口**
- **原生面板**：健康状态、账号数、模型目录、余额摘要、签到、最近请求

面板只读取反代自己暴露的 HTTP 接口，**不启动、不停止、不安装、不修改**那个服务，也不碰账号登录态。

## 安装

要求 dsh-go 本机引擎（DSH `0.3.0-alpha.1` 以上，`0.4` 以下）。

```sh
dsh plugin --profile web add "link:/path/to/dsh-go-plugins/plugins/xhx2api"
```

或者在 dsh-go 里用「设置 › 插件 › 添加插件」，填这个包的本地目录。装上即生效，不用重启；改了 `lib/` 里的代码才要重启引擎。

## 配置

密钥只从**环境变量**读取，不写进插件文件、视图或日志。在启动 DSH 的环境里设置：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `XHX2API_BASE_URL` | 反代服务地址 | `http://127.0.0.1:3066` |
| `XHX2API_API_KEY` | 读 `/v1/models` 用的 key（反代设了才需要写） | 空 |
| `XHX2API_ADMIN_KEY` | 读管理接口用的 key | 空 |

不设 `XHX2API_ADMIN_KEY` 时，插件仍能读 `/healthz` 和 `/v1/models`，只是不读账号、余额、签到这些管理数据。

## 边界

- 反代服务本身要按它自己的文档单独部署和维护；本插件不包含它。
- 上游是非官方的个人自用反代，请自行遵守商汤小浣熊的服务条款和当地法律。
- 本插件不含任何账号、token、api_key 或 admin key。

## 许可

MIT
