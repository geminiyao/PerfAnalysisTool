# 无极缩放性能热点

[阅读报告](report.html)

报告汇集 Xiaomi MIX Fold 4 的代表性 Unity Profiler 样本。八个热点直接连到「无极缩放」，图标 MeshUI 与名牌 MeshUI 各占一个节点。各分支采用各自录制的帧、线程及 marker 口径，耗时不可相加。CreateGPUProgram 的两张图分别记录渲染侧程序创建和主线程 Weather_Blend。

网站目录入口为 `/cpu/performance-reports`，由同级 `catalog.json` 提供卡片。保留 `report.html` 和 `assets/` 即可离线查看，点击截图可打开原尺寸 Timeline。
