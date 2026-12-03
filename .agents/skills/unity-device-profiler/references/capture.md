# 根据任务构造采集，而不是重放上次测试

## 环境探测与输出隔离

工具工程默认 `K:/AI/PerfAnalysisTool_Codebuddy`；历史游戏 C# / Lua 位于 `G:/AOEYZ_Trunk/AOE3D/Assets`，美术工程位于 `K:/AOEYZ_trunk/AOE3DArt/Assets`。均须检查实际存在和当前任务指向，不强制这些位置。

用 `scripts/pipeline.py doctor --repo ...` 检查工具路径。默认只查本机文件；显式 `--adb 路径` 才执行 `adb devices -l`。确认当前包名、版本、SoC、进程、场景、相机/负载/FPS；设备号、芯片、帧率和包版本以本次回读为准。

每次建立 `output/<任务名>_<YYYYMMDD_HHMMSS>`。设备输出为该包可写目录下的新子目录。多设备时必须选定 serial；同一设备禁止两个采集任务并行。检查 `adb forward --list`，复用匹配转发或分配新本地端口，不抢占其他设备的端口；清理只撤销本任务新增的转发。

## Poco 协议（已验证的本地链路）

`adb -s SERIAL forward tcp:LOCAL_PORT tcp:5001` 后，在 localhost 的 LOCAL_PORT 使用 TCP：

- 4 字节小端无符号长度 + UTF-8 JSON。
- 请求 `{"jsonrpc":"2.0","method":"ExecuteLua","params":["return ..."],"id":1}`。
- 精确读取返回长度，处理 EOF、超时、JSON-RPC error；常见 result 是数组，返回第一项。
- `scripts/poco_rpc.py --port PORT --file adapter.lua` 可执行。代码通过文件或函数参数传入，不拼接多层 shell 转义。
- RPC 超时不代表操作没发生。有副作用的调用不得盲目自动重试；先查询任务状态/所有权。

## 场景适配契约

由本次 agent 查代码/GM，写场景适配器，并在新输出目录保存。适配器应有这些职责，不要求采用某个固定类名：

1. `snapshot`：只读保存本次可能变化的运行状态，包括省电开关、实际省电状态、targetFrameRate，并检测是否已有 Profiler binary capture。
2. `prepare/reset`：默认先关闭游戏内自动省电并验证，再进入起点或负载基线；等待自然波次时也保持关闭。区分预热与首次触发，负载没有归零就不能把下一段宣称为独立重复。
3. `execute phases`：每段开始前核验省电关闭及预期目标帧率，采集中持续记录；用实际回读验证动作/负载。预期1000个单位而实际300个时按300个记录或修复，不能沿用计划标签。
4. `stop/cleanup`：停止任务协程/计时器及本任务创建的临时对象，再停止并 flush raw。
5. `restore/verify`：恢复初始状态，保存最终回读和差异。只删除/释放本测试创建且已明确记录的临时对象。

相机、targetFrameRate、timeScale、画质、省电及动态性能开关、Profiler.enabled/binaryLog/logFile 等按实际触及范围保存/恢复。采集中临时关闭游戏省电是用户已要求的默认控制；其他画质、预算开关或锁帧不能为了对齐上次实验而擅自切换，明确的 A/B 变量除外。

## 默认省电控制

AOE的自动省电可能在约60秒没有触摸后把目标降为15 FPS；脚本移镜、静止观察和等待负载不一定产生触摸输入。初始 `Application.targetFrameRate` 只描述当时状态，不能直接当作正常帧率预算。当前包接口仍须回读验证，其他项目查找等价接口，不盲用AOE类名。

在任务独占状态表保存原始值，检测没有其他录制后，使用现有运行时接口：

```lua
local perf = CS.AOE.GameCore.Performance
-- 仅在本采集会话首次进入时保存，后续轮次不能覆盖。
state.powerSavingBefore = {
    enabled = perf:IsPowerSavingModeOpen(),
    active = perf:IsInPowerSavingMode(),
    targetFps = CS.UnityEngine.Application.targetFrameRate,
}
-- 先保存恢复信息，再执行；纳入设备端收尾和主机finally。
perf:SetPowerSavingMode(false)
-- 等待游戏更新后回读并保存：
-- IsPowerSavingModeOpen()==false、IsInPowerSavingMode()==false、targetFrameRate。
```

关闭省电后让游戏恢复自身正常帧率策略，不仅写 `Application.targetFrameRate=60` 来掩盖省电状态。用户指定目标时核对该目标；未指定时依据正常策略回读确定分析预算。若仍出现无法解释的15 FPS或接口不可用，先排查控制入口，不能开始大批正式录制并默认数据有效。

每段开始前检查，采样点同时记录目标帧率、省电开关及实际省电状态。若省电重新开启或目标偏离预期，设备端停止本任务录制并标记异常，主机保留原件和变化时点；解决后补采。正常动态帧率切换需分条件记录，不把混合目标合并为固定目标结果。专门测试省电时按用户指定条件执行。

全部阶段结束或异常/取消后，先停止本任务录制，再由设备端收尾和主机 `finally` 恢复原开关：

```lua
perf:SetPowerSavingMode(state.powerSavingBefore.enabled)
-- 回读开关后才标记已恢复；重复收尾不得覆盖powerSavingBefore。
```

恢复开关不等于立即重现“已空闲60秒”的历史状态。保存恢复后的开关、实际省电状态及目标帧率，由游戏自然恢复正常/空闲策略；不要单独写回初始省电下的15 FPS，造成状态与帧率策略不一致。断线无法恢复时保留原状态及手工恢复入口，明确未恢复项目。仅分析文件不执行上述操作；不改玩家持久设置、系统省电或游戏源码。

## 设备端录制骨架

录制调用：

```lua
CS.AOE.ProfilerUtil.StartUnattendedRawLog(devicePath)
-- 使用游戏已有的异步/协程入口执行操作和等待
CS.AOE.ProfilerUtil.StopUnattendedRawLog()
```

Start 的当前实现先调用 Stop，因此必须先查现有录制。建议把唯一 runId、running、phase、cancel、error、events 放在本任务独占的 `_G` 表内，录制协程采用 `xpcall(..., debug.traceback)`；错误路径也收尾。不要在长时间 RPC 内同步阻塞游戏主线程。

帧内阶段标记：

```lua
ProfilerUtil.BeginSample('UP_PHASE|' .. captureId .. '|' .. phase)
ProfilerUtil.EndSample()
WaitForUpdate(1)
```

同时记录 `Time.frameCount`、`Time.realtimeSinceStartup` 及实际业务状态。是否每帧标记取决于精度和开销；短试采检查真实样本后再固定方式。**AOE 当前部分 FTList 包装会使直接 CS.UnityEngine.Profiling.Profiler.BeginSample / CustomSampler 标记为空**，历史试采中 Lua ProfilerUtil 能写入；不要把这当作其他版本的永恒事实，必须在 raw/pdata 中验证。

示意阶段循环：

```lua
local deadline = Time.realtimeSinceStartup + duration
while Time.realtimeSinceStartup < deadline do
    if state.cancel then error('cancelled') end
    ProfilerUtil.BeginSample('UP_PHASE|' .. state.captureId .. '|' .. state.phase)
    ProfilerUtil.EndSample()
    WaitForUpdate(1)
end
```

异步动作完成应由回调/状态验证，不能仅靠计划 duration。Lua 侧错误收尾和主机 finally 双层保护；主机断线后恢复可能失败，要留下未恢复项目和手工恢复入口，不能写“已恢复”。

## 试采 → 正式采集 → 转换

试采单独目录/标记：动作生效、raw 大小非零、转换成功、阶段标记可见、目标负载/marker 有覆盖、FPS 与预期一致。若 marker 不存在，查是否异步尾部/线程/包装空实现，不立即判定目标开销为零。

正式采集的轮数按 SKILL.md 执行。不同任务时长应由事件覆盖与样本需求决定；压测持续段可更长。每轮/条件独立 raw，基线/首次触发/稳定/释放阶段不要混成一个不透明平均数。冷热缓存分类需证据，不能把同进程第二轮自动叫热启动或把 ForceUnload 自动叫完全冷启动。

停止并回读完成状态，再 `adb pull`，记录路径、大小、SHA256、设备状态、实际阶段及异常。保留 sidecar、Lua 脚本、捕获日志。尾部片段显式标注，统计排除依据公开。

`scripts/pipeline.py convert --repo TOOL_REPO --unity UNITY_EXE --input a.raw b.raw --out-log-dir NEW_LOG_DIR` 使用已有 `unity-converter` 的 `AOE.Editor.Performance.RawToPdataBatchmode.ConvertManifest`；每次只运行一个该项目的 Unity converter，不关闭别人的 Unity 进程。输出同名 pdata/counters。脚本拒绝覆盖已有 pdata，已有结果可直接分析。

## 历史参考，按需读而非直接执行

在工具工程下：

- `output/viewtree_ab_20260907_155633/run-viewtree-ab.ps1`：Poco 控制与 A/B 思路，内含历史开关/坐标，恢复逻辑不应原样照搬。
- `output/mingcheng_pan_20260907_164609/capture_mingcheng.py`：可验证阶段、试采、停止/恢复；内含固定设备、19 类名城和输出名，仅作为实现例子。
- `Assets/Scripts/CS/Common/ProfilerUtil.cs`（游戏工程）：核对当前 Start/Stop 行为和编辑器限定分支。

压测、战斗、UI 不需要读取名城配置或调用 GetAllDeferentMingChengCityPos；只有本次目标明确涉及名城覆盖时才使用。
