---
name: unity-device-profiler
description: "按任务设计 Unity Android 真机性能实验，通过 ADB/Poco ExecuteLua 自动控制指定场景、分阶段采集 raw、转换 pdata、逐帧分析热点与尖刺并输出可离线分享的证据报告。适用于加载、战斗/单位压测、UI、滑图、GC、渲染和其他场景；也支持仅分析已有 raw/pdata。"
---

# Unity 真机场景采集与 Profiler 分析

这是两种可组合的能力：**围绕本次任务构造并自动执行采集实验**，以及**从 Profiler 原始数据分析问题、给出可追溯结论**。场景、操作、marker 和结论均由当前任务决定。不要把名城、压测、资源清单或某次历史脚本当作必选流程。

## 先确定任务模式

- 用户要求采集并分析：走实验设计 → 采集 → 分析 → 交付。
- 已有 raw/pdata：直接分析，不操作设备；已有 raw 缺 pdata 时先转换。
- 只要求采集、解释指标、讨论方案或修改报告：只做所需部分，不擅自触发真机实验。
- 优先从当前会话、工程代码、已有 GM/测试脚本和设备只读状态推导操作入口。只有入口、规模或约束仍有实质歧义时集中询问；不要要求用户预先给出所有 marker。

当前环境的分析工程默认为 `K:/AI/PerfAnalysisTool_Codebuddy`，但这是可替换的工具位置。工作目录可以是其他项目。运行前验证路径与依赖；不要假定上次设备、包版本、FPS 或场景仍然有效。

## 1. 将用户目标转成可验证实验

先写本次输出目录中的 `experiment.json`，再执行。它至少记录：问题与成功条件、设备/包/代码位置、运行目标帧率与分析预算、省电控制策略及原始状态、阶段及实际操作、重复次数、负载变量、缓存/预热条件、采样覆盖要求、恢复方案、关注 marker 或发现策略。普通采集的省电策略默认是采集中关闭、结束后恢复。

阶段围绕因果问题设计。例如加载可测进入/往返/稳定，单位压测可测基线/增量/持续/释放，UI 可测打开/交互/关闭。不要强制所有任务采用相同阶段或时长。多条件实验固定其他变量，条件顺序需避免轮次/缓存偏差；首次出现与稳态可分别保留。

正式采集默认一轮：单场景录一份，A/B 对照在相同条件下各录一份。使用已安装的 frame_budget_ab.py 时，默认传入 `--pairs 1`。用户指定多轮时按指定次数执行。每份录制中的动作次数沿用测试用例，短试采单独记录。

## 2. 自动执行采集

读 [references/capture.md](references/capture.md)，使用已存在的 ADB + Poco ExecuteLua 和 `ProfilerUtil.StartUnattendedRawLog/StopUnattendedRawLog` 链路。场景操作由 agent 根据本次工程/GM 实现为新输出目录中的适配脚本；不能原样运行含历史坐标、设备号、开关和固定文件名的脚本。

- **Android 真机录 Unity raw 时默认同步采 CPU 频率。** 本机工作区 K:/AI/PerfAnalysisTool_Codebuddy 的 scripts/auto_collector/map_collect.py live 和 frame_budget_ab.py 默认每 250 ms 原生采样一次，显式开关为 `--cpu-frequency`。用户要求关闭或测开销的关闭组用 `--no-cpu-frequency`。只有需要频点事件时选 `--perfetto-frequency`。自定义场景入口复用同目录 cpu_frequency.FrequencyCapture(serial, folder, pid)，参照 map_collect.capture_one 在 Unity 开录前 start()，在动作结束后传入本次 frequencyAnchors 和 events 调用 finish()，最后 close()。采样成功才把 raw、data、report 相对路径记入同次 report-input.json 的 sources.cpuFrequency，并保存对应 meta.json、Unity 源文件哈希与实测 phases。采样不可用时保留 Unity 数据并记录原因。
- 四种地图场景的录制有 report-input.json 时优先走工作区 artifacts/map-scene-report-20261201/import_runs.py 导出可离线复查的 Timeline。存在同次有效频率数据时，单帧 Timeline View 下方自动显示可展开的整段频率图。简版 analyze_pdata.py 报告也会识别输入 pdata 同目录的录制清单。
- **采集默认关闭游戏内自动省电。** 这是用户明确要求的默认行为，无需再次确认。勘察/等待负载和试采前保存原省电开关、实际省电状态及目标帧率，通过现有运行时接口关闭省电并回读验证；整个采集会话保持关闭，结束、异常或取消时恢复原开关并核验。仅分析已有文件不操作设备；用户明确要求测省电模式时按指定条件执行。接口与恢复口径见 [references/capture.md](references/capture.md)。不修改游戏持久设置或系统省电策略。
- 先做短试采：证明动作生效、阶段 marker 存在、raw 可转换、目标工作确实进入采样，且省电关闭、目标帧率符合实验条件。不能把初始省电状态下的15 FPS直接当作正常游戏目标，也不能无条件强制60 FPS。试采失败时修复采集方式，不能继续批量生成无效文件。
- 在设备端记录实际阶段、Unity frameCount、realtime、目标帧率、省电开关/实际状态及负载/相机等可观察状态；不要只凭主机 sleep 推测阶段。每段开始前和采集中检查省电及帧率，异常变化时停止本任务录制、保留并标记受影响数据，不混入预期条件统计。阶段命名建议 `UP_PHASE|captureId|phase`。
- 每次生成新的输出目录和文件名；停止并确认 flush 后拉取。保留失败采样及原因，不覆盖正式原件，不自动清空设备/游戏数据。
- 只改变完成当前实验所需的运行状态；默认不修改游戏源码、GM 源文件或美术资产。需要代码改动才能增加观测能力时，先完成已有能力可做的分析，再说明缺口。
- 捕获异常/超时/中断后也执行清理和恢复，并只读核验。已有别人的 binary capture 时不能直接调用 Start，因为该 API 会先 Stop 当前录制。

## 3. 数据分析：先核对证据，再下结论

读 [references/analysis.md](references/analysis.md)。本 skill 自带独立 pdata v7 分析器，重新按 depth 建父子关系，不依赖旧 skill 的 self/调用树正确性：

```powershell
python -X utf8 <skill目录>/scripts/analyze_pdata.py --input <a.pdata> <b.pdata> <c.pdata> --out <新分析目录> --target-fps <实际采用的分析目标> --marker '<本次目标正则>'
```

`--resources` 额外纳入带 `[res]` 路径的资源操作；这只是加载类任务的可选项。未指定 marker 时先自动发现累计 self 较高的 marker，并检查最慢帧。用 `--help` 查看当前参数。只提供 v7 文件给此脚本，其他版本用仓库兼容解析器或显式扩展后验证。

也可使用工程已有的 `.claude/skills/unity-profiler-analysis`、compare/scoring 工具作为补充；需要时再读对应 skill。它们的结论不是权威真值。自动源映射找不到、计数器未解包、调用树帧号对不上时，回到原始数据与代码核对，不能带着错误继续推断。

分析必须同时回答：

1. **场景是否测到？** 实际负载、阶段、轮次、marker 覆盖与缺失；采不到不等于没有问题。
2. **帧为什么慢？** 超预算帧、GC、主/渲染/工作线程、同步等待、热路径与多个小调用累计。目标 marker 很轻也要查全帧，不能强行归因给用户最初怀疑的模块。
3. **哪些工作持续重，哪些偶发？** 单次调用与含零调用帧的逐帧口径分开，给 N、P50/P95/P99/max、各轮情况及样本限制；不能只按 max 定优化优先级。
4. **证据如何复查？** 每项判断引用 raw/pdata 文件、线程、显示帧、marker 和同一帧的带时间父子链，注明缺失的原始文件。
5. **可以优化哪里？** 联查代码/资产，区分已证实机制、[推断] 和待验证实验；同步加载、克隆激活、异步发起/完成不能混为一种成本。不要把慢等同于面数/贴图超标。

## 4. 交付和复核

默认保留 `experiment.json`、capture manifest、初始/恢复快照、原始文件索引/哈希、逐帧 CSV、目标调用 CSV、统计 JSON、尖刺链和中文 Markdown 结论。无需为缺失的环节伪造文件或数据。

需要网页时生成**数据内嵌的静态 HTML**和离线 ZIP。默认以用例为阅读入口：每个用例独立展示结论、有效采样总时长、平均/P95/峰值帧耗时与 FPS、分轮时间曲线、对应渲染计数器、负载和可用的温控/频率观测、真实现场截图，以及经归因的业务热点。各轮和不同目标帧率不得混在一张无区分曲线或热点榜中。温控缺测留空，截图注明采集时点。持续成本与偶发尖刺分开列表，明确调用次数、慢调用门槛、涉及帧数与单次峰值。父节点必须以全部直接子项累计加自身核对，不能只展示一条最大子链。列明热点覆盖、剩余开销和 30/60 FPS 预算差距，不承诺修完少数项就达标。默认深色，说明用直白短句，并列事实用紧凑表格。再提供帧号和调用链。PlayerLoop 只作为总量口径，普通线程空等不作为业务热点；实际卡顿中的同步等待仍应作为阻塞证据呈现，并注明根因边界。通用 marker 表仅用于可展开的证据附录，可按 P50/max 筛查，不能直接充当最终分析报告。不能把 localhost 当分享链接；注明 HTML 未包含 raw/pdata、路径属于采集机。自动分析器生成的是测量摘要，agent 仍需补充经核对的原因与建议，可使用 `--findings <文本文件>` 重新渲染结论。

最后验证原始文件存在、帧号映射、数据与显示一致、统计无重复相加、已知异常没有被平均值隐藏、恢复结果及离线报告交互。区分“脚本/历史文件回归通过”和“本次真机实测通过”。仅有前者时不能宣称后者。

## 工具与任务提示词

- [scripts/poco_rpc.py](scripts/poco_rpc.py)：本地转发端口上的 ExecuteLua；无自动重试，避免重复执行有状态操作。
- [scripts/pipeline.py](scripts/pipeline.py)：依赖检查、raw 转换和可选统一 PerfProfile 构建；不隐式改变设备或工程配置。
- [scripts/analyze_pdata.py](scripts/analyze_pdata.py)：通用逐帧/marker/资源证据统计和静态报告。
- [scripts/test_analysis.py](scripts/test_analysis.py)：不连接设备的解析/帧号/统计/Poco 协议回归；修改相关工具后运行。
- [references/prompts.md](references/prompts.md)：跨会话直接使用的短提示词。

这些指导服务于当前用户指令。不要因为 skill 默认输出、例子或历史经验而扩大本次任务，也不要在授权已明确时重复请求确认。
