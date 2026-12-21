# dsh-go-plugins

给 [dsh-go](https://github.com/ccch1mneyyy/dsh-go) 手机 App 写的原生插件。

## 插件

| 插件 | 版本 | 说明 |
| --- | --- | --- |
| [小浣熊](plugins/raccoon) | 0.1.0 | 扫码登录商汤小浣熊，看积分、领奖励、用它的模型 |

## 安装

```sh
git clone https://github.com/1248331222/dsh-go-plugins.git
dsh plugin --profile web add "link:$PWD/dsh-go-plugins/plugins/raccoon"
```

也可以在 dsh-go 里用「设置 › 插件 › 添加插件」，填插件目录。

## 这是什么

dsh-go 的原生插件用 `package.json` 的 `dshGo` 字段声明 App 里出现什么（胶囊、状态条、面板、菜单项），`lib/index.js` 在引擎里处理点按、推数据。App 只画声明和 JSON 视图，不执行插件代码。

这类插件主要用 DSH 的 `ctx.dshGo` 接口；需要提供模型或工具的插件则同时是 Cordis bundle。

## 许可

各插件均为 MIT，见各自目录。
