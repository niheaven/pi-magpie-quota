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
- **路由组** — `auto/deepseek-flash` 这类请求别名匹配不到卡片时，回退到最近一次响应头 `X-Magpie-Model` 报告的实际模型，标签追加 `·上次路由`。
- **页脚标签** — 余额卡给金额；额度卡给方块进度条、瓶颈窗口剩余百分比与最近重置倒计时。主题色圆点标记档位（绿 ≥50%、黄 25–50%、红 <25%）；剩余 ≤25% 或网关消耗预测一周内烧穿窗口时亮 `⚠`；旧读数标旧；免费套餐追加 `·free`。
- **刷新** — 会话开始、切换模型、一次用户回合结束后各读一次，60 秒 TTL 内命中缓存；无空闲轮询、无定时器。
- **`/magpie`** — 强制刷新后列出全部卡片，当前模型的卡片置顶（`▸`）；选中任一张展开窗口明细，可在列表内继续刷新或关闭。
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
test/format.test.ts   node --test 纯函数测试，仅合成数据
```

## 开发

```bash
npm run check     # tsc --noEmit + node --test
```

## 许可证

[MIT 许可证](LICENSE)
