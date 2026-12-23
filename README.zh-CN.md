# Magpie Quota for Pi

[English](README.md) · [MIT 许可证](LICENSE)

在 [Pi](https://github.com/earendil-works/pi) 页脚查看当前 [Magpie](https://github.com/yetone/magpie) 模型的剩余额度或余额。运行 `/magpie` 可查看各额度窗口和重置时间。切换到其他服务商时，页脚会清除这条信息。

## 安装

需要 Pi 1.10 及以上版本和 Node.js 20 及以上版本。

1. 在 Magpie 的 **Agents** 页面打开 **Pi** 开关。
2. 在终端运行以下命令安装扩展。

   ```bash
   pi install git:github.com/niheaven/pi-magpie-quota
   ```

3. 启动 Pi，或在已有会话中运行 `/reload`。选择 `magpie` 提供的模型。

如果想直接试用本地源码，在仓库根目录运行 `pi -e ./index.ts` 即可，无需安装。

## 行为

- **数据源** — `GET {root}/v1/magpie/quotas/cards`；root 与密钥取自宿主 `magpie` provider 的凭据。
- **归属** — 模型 id 以 `卡片provider/` 为前缀段即属该卡片（最长前缀优先；网关对同一 provider 返回两张卡时，优先无 error 且有读数的那张）。
- **路由组** — 模型 ID 没有直接匹配的卡片时，插件使用本次选择后成功的 HTTP 响应中最近一次返回的 `X-Magpie-Model`，并标注 `·上次路由`。切换模型后会清除这条记录，等待新路由。
- **页脚** — 钱包显示余额。进度条显示各共享窗口中最低的剩余比例，倒计时对应同一窗口。剩余 ≤25% 或一周内有额度到期时显示 `⚠`。旧读数用灰点和 `（旧）` 标记，免费套餐显示 `·free`。
- **重置倒计时** — 页脚和 `/magpie` 详情采用相同规则。剩余不足 1 小时时，按分钟向上取整。满 1 小时后按小时显示，满 24 小时后按天显示。小时和天数四舍五入到一位小数，整数省略 `.0`，例如 `1.5 小时`、`6.5 天`、`7 天`。
- **刷新** — 会话开始、切换模型、收到新路由和用户回合结束时，插件会复用 60 秒内的结果。查询失败时，只保留同一网关和密钥的读数并标旧。可以用 `/magpie` 立即重试。
- **`/magpie`** — 刷新列表，选中卡片查看明细。当前卡片置顶（`▸`）。同一渠道保留所有有额度或余额的卡片，零值也保留。如果全部没有读数，留一张供排查。
- **语言** — 界面语言在加载时按宿主 locale 选定（`LC_ALL` > `LC_MESSAGES` > `LANG` > ICU locale）：`zh*` 用中文，其余英文。

## 局限

- 扩展读取网关快照，超过 14 小时的读数会标记为过期。
- 无配置项、无定时刷新；时间相关的展示只在上述事件推进。
- 只读：不会触发网关侧刷新或卡片重读。

## 项目结构

```text
index.ts         扩展入口：事件、页脚着色、/magpie 浏览
lib/cards.ts     cards 端点读取（5s 超时、60s TTL、并发去重、失败保留旧读数）+ 容错解码
lib/format.ts    纯投影：模型匹配、瓶颈读数、进度条、标签与明细行
lib/i18n.ts      中英文字符串表与 locale 选择
test/            使用虚构数据测试格式、缓存、事件和菜单
```

## 开发

```bash
npm run check     # tsc --noEmit + node --test
```

## 许可证

[MIT 许可证](LICENSE)
