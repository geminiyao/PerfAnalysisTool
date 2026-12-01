# 性能报告发布目录

每份报告放在独立的、带采集日期的目录中。该目录属于 Vite 的 public 资源，构建时原样复制到静态目录；当前应用的访问前缀是 `/cpu/`。

| 报告 | 目录 | 部署后的相对地址 |
| --- | --- | --- |
| 无极缩放性能热点 | `infinite-zoom-hotspots-20261201/` | `/cpu/report/infinite-zoom-hotspots-20261201/report.html` |
| 大地图重要度任务调度分析 | `map-entity-lifecycle-20261125/` | `/cpu/report/map-entity-lifecycle-20261125/report.html` |
| 固定高度滑动 · 大地图 CPU 分析 | `map220-city-slide-20261124/` | `/cpu/report/map220-city-slide-20261124/report.html` |
| 来回缩放 · 大地图 CPU 分析 | `map-roundtrip-zoom-20261124/` | `/cpu/report/map-roundtrip-zoom-20261124/report.html` |
| 无极缩放 CPU 验收对比 | `zoom-slide-acceptance-20261124/` | `/cpu/report/zoom-slide-acceptance-20261124/report.html` |
| 无极缩放层滑动 CPU 热点 · 关闭 VT 和名城 | `zoom-slide-vt-city-off-20261119/` | `/cpu/report/zoom-slide-vt-city-off-20261119/report.html` |
| 无极缩放层滑动 CPU 热点 · 初次采样 | `zoom-slide-cpu-20261119/` | `/cpu/report/zoom-slide-cpu-20261119/report.html` |
| 抢渡口压测性能采集报告 | `ferry-stress-20261006/` | `/cpu/report/ferry-stress-20261006/report.html` |
| 帝国1 vs 帝国2：内城全盛·精致 GPU对比 | `city-gpu-compare-20261002/` | `/cpu/report/city-gpu-compare-20261002/report.html` |
| 名城压测性能采集分析 · 2026-09-10 | `march-dual-hotspots-20260910/` | `/cpu/report/march-dual-hotspots-20260910/report.html` |

每份报告的 `README.md` 说明资源结构，`manifest.json` 记录文件大小与哈希，`validation.json` 记录已完成的验证。原始采集文件、系统 trace、符号文件和离线报告备份保留在采集工作目录，不属于发布资源。

网站左侧“性能报告”入口为 `/cpu/performance-reports`，从本目录的 `catalog.json` 读取报告卡片。新增报告时，将资源放入独立目录并更新目录清单即可；清单中使用 `/cpu/report/...` 静态地址，不需要数据库或新增后端接口。

卡片的 `collectedAt` 按北京时间填写，例如 `2026-11-24 11:01`。同日多份采样可写成 `2026-11-24 11:28–11:53`。取自原始文件或采样记录的保存时间时，用 `timeLabel` 标明来源。只有日期可查时保留日期，报告更新日期单独写入 `updatedAt`。

需要按首次发布日期展示和归档的报告填写 `publishedAt`（北京时间，`YYYY-MM-DD`）。采集信息继续使用 `collectedAt`。
