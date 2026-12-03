# 帝国远征地图采集

在工具仓库根目录执行一条命令。

```powershell
python -X utf8 scripts/auto_collector/map_collect.py live
```

手机解锁，游戏停在已加载的外城。通过 ADB 和 Poco 运行四个场景各一次。静止记录 4 秒，普通层和缩放层各滑屏一个往返，高度分别为 36、81，无极缩放在 32 和 170 间往返一次。结束后恢复相机和游戏省电开关。可用 `--scene still` 单测一个场景，多设备时用 `--device 序列号`。

每个场景默认只录一份 Unity `.raw`，多个往返连续记录在同一文件。所有场景录完后一次启动转换器，生成 `.pdata` 和逐份 `report-input.json`。将 `.raw` 加载到 Unity Profiler 即可查看 Timeline。仅需 CSV 时显式使用 `--timings-only`。

`frames.csv` 保存帧间隔、Draw Calls、Batches、SetPass Calls、三角形数和顶点数。渲染计数在下一帧读取，对应行内的 `startDeviceFrame`。可用时同时记录此帧间隔内 `System.GC.CollectionCount(0)` 的增量和间隔末的托管堆已用字节。按实测阶段标记对齐的计数器随清单交付。`meta.json` 保存相机实到坐标、高度和采后恢复状态。

`map_collect.py live` 和 `frame_budget_ab.py` 默认启用原生采样（等同于 `--cpu-frequency`）。测量关闭采样的对照组可用 `--no-cpu-frequency`。需要 Android arm64 及本机 NDK（可设置 `ANDROID_NDK_HOME`）。设备侧独立进程每 250 ms 读取共享调频策略当前值、上下限、在线核心，以及可读取的游戏进程与 UnityMain 亲和性。Unity 在 raw 开始前及停止后各取一次设备启动时钟锚点。动作阶段沿用原始 marker，首尾间的频率为离散观测。短于采样间隔的变化可能漏记，权限缺失保留为空。

成功采到频率时，清单通过 `sources.cpuFrequency` 引用 `cpu-frequency.tsv`、`cpu-frequency.json` 和可单独打开的 `cpu-frequency.html`。原生采样不可用时在 `meta.json` 记录原因，Unity raw 可正常交付。策略上限低于硬件最高值的原因需要额外证据。线程实际在哪个核上运行需要调度跟踪。

需要频点变化的时间线时，给 `map_collect.py live` 或 `frame_budget_ab.py` 加 `--perfetto-frequency`。手机上的 Perfetto 录制 `power/cpu_frequency`、`power/cpu_frequency_limits`，同时用 `linux.sys_stats` 每 250 ms 读取频率。此选项默认关闭，与 `--cpu-frequency` 互斥，需要设备支持 Perfetto 的 `--background-wait`，主机 Python 安装 `perfetto` 和 `protobuf`。实际配置保存在 `cpu-frequency.pbtxt`，将 `cpu-frequency.pftrace` 拖入 Perfetto 可复查。清单的 `sources.perfetto.alignment` 记录 Unity 与设备 BOOTTIME 的时钟映射、实测动作起止、各段轮询核与事件数。上限事件为零表示该段没有观测到变化，持续生效的上限可能在开始录制前已设置。

Prism 单份报告会在同次录制有频率数据时提供「CPU 频率」视图。视图按清单 ID 和 Unity raw 的 SHA-256 匹配。原生采样展示每个调频策略的实测上限，Perfetto 视图使用 250 ms 轮询和已观测的内核上限事件。缺少硬件最高频率时，对应灰线留空。采集机和报告服务可通过相同的 `PERF_DATA_DIR` 使用同一份报告库。对旧采集目录运行 `map_collect.py finish <采集目录>` 可补齐视图。

标准入口 `python -X utf8 artifacts/map-scene-report-20261201/import_runs.py <report-input.json> --output <新报告.zip>` 会自动打包同次录制的频率图。Prism 和离线包都在单帧 Timeline View 下方显示可展开的整段频率图。可一次传多份清单，视图随当前录制切换。已有离线包可用 `scripts/auto_collector/frequency_report.py <report-input.json> --bundle <原报告.zip> --output <新报告.zip>` 复用 Timeline。

要单独测量频率录制开销，可运行一对滑屏对照。

```powershell
python -X utf8 scripts/auto_collector/frequency_ab.py
```

A 只录 Unity raw，B 同录 Unity raw 和精简频率 trace。两边各预热一个往返，再按（2295, 293）至（2366, 293）、高度 59.9 连续平移三个往返，每程 4 秒。默认先 A 后 B，可用 `--order BA` 指定反序。`comparison.json` 只统计实测滑屏阶段，包含帧耗和主线程 PlayerLoop 的均值、P95，以及 Draw Calls、三角形均值和设备温控状态。每组的清单和 raw 分别在 A、B 子目录。单对差值同时包含路线负载、温控及先后次序的影响。

本次压测先在（2333, 290）以高度 59.9 静止采 300 帧，再以同一高度滑屏三个往返，最后在压测点按真机上下限缩放三个往返。每份 raw 开始前在实际起点截取 `map-before.png`，每个采样帧检查游戏的 `PopupBox_MsgBox`。出现遮挡会终止该份采集。

```powershell
python -X utf8 scripts/auto_collector/map_collect.py live --scene still pan-normal zoom --center 2333 290 --height 59.9 --still-frames 300 --origin 2295 293 --destination 2366 293 --pan-cycles 3 --full-zoom --zoom-cycles 3
```

需要 Python 3.11+、adb 和已安装的 unity-device-profiler 技能。既有 Profiler 录制仍可通过同一脚本的 `finish` 或 `replay` 子命令处理。轻量计时使用设备帧号，适合看流畅度；逐帧 Timeline 使用已有 Profiler 清单。
