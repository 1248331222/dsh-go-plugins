# dsh-go-plugins

给 [dsh-go](https://github.com/ccch1mneyyy/dsh-go) 手机 App 写的原生小插件合集。

每个插件都在 `plugins/` 下自成一体，可以单独安装，不必克隆整个仓库的用法。

## 插件列表

| 插件 | 版本 | 说明 |
| --- | --- | --- |
| [小熊反代](plugins/xhx2api) | 0.1.0 | 在手机原生界面监控一台已在运行的 xiaohuanxiong2api 反代服务 |

> 「小熊反代」是本合集的第一代插件。

## 安装某个插件

插件是普通的 npm 包目录，用 dsh-go 本机引擎安装：

```sh
git clone https://github.com/1248331222/dsh-go-plugins.git
dsh plugin --profile web add "link:$PWD/dsh-go-plugins/plugins/xhx2api"
```

也可以在 dsh-go 里用「设置 › 插件 › 添加插件」，填插件的本地目录。

## 这些插件是什么

dsh-go 的原生插件用 `package.json` 里的 `dshGo` 字段声明 App 里出现什么（胶囊、状态条、面板、菜单项），`lib/index.js` 在引擎里处理点按、推数据。App 只画声明和 JSON 视图，不执行插件代码。

这类插件通常只需要 DSH 的 `ctx.dshGo` 接口，和模型供应商类的 Cordis 插件是两回事。

## 许可

各插件均为 MIT，见各自目录下的 `package.json`。
