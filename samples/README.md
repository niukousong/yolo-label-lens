# VisA PCB4 实拍样本与复核记录

## 样本与许可

照片和标注来自 Yang Zou、Jongheon Jeong、Latha Pemula、Dongqing Zhang、Onkar Dabeer 的 [VisA 数据集](https://github.com/amazon-science/spot-diff)，相关论文为 [SPot-the-Difference Self-Supervised Pre-training for Anomaly Detection and Segmentation](https://arxiv.org/abs/2207.14315)，ECCV 2022。

Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.

数据采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。参见 [原始声明](https://github.com/amazon-science/spot-diff/blob/main/NOTICE)和[数据许可全文](https://github.com/amazon-science/spot-diff/blob/main/LICENSE-DATASET)。本目录保留 6 张 1358 × 1104 的原始 JPEG。来源为 [VisA 官方归档](https://amazon-visual-anomaly.s3.us-west-2.amazonaws.com/VisA_20220922.tar)和[保留原始目录结构的镜像](https://huggingface.co/datasets/imaadd05/visa-anomaly-detection/tree/197d09f02d17a1c004410cc4f5c4023330fd922e/pcb4)。上游目录为 `pcb4/Data/Images/Normal` 和 `pcb4/Data/Images/Anomaly`。图像级标注见 [image_anno.csv](https://huggingface.co/datasets/imaadd05/visa-anomaly-detection/blob/197d09f02d17a1c004410cc4f5c4023330fd922e/pcb4/image_anno.csv)。

本演示自行选图、划分集合、将像素掩码转换为检测框、添加比对框和局部对照。界面、离线版与 README 截图中使用的 VisA 图像也按上述许可署名。这些图展示不同样件，没有拍摄同一块板的拆装过程。

| 训练侧 | 原标注 | 验证侧 | 原标注 |
| --- | --- | --- | --- |
| 0452.JPG | normal | 057.JPG | missing |
| 049.JPG | missing | 0060.JPG | normal |
| 005.JPG | damage | 083.JPG | extra |

[原始掩码](https://huggingface.co/datasets/imaadd05/visa-anomaly-detection/tree/197d09f02d17a1c004410cc4f5c4023330fd922e/pcb4/Data/Masks/Anomaly)按同类非零像素的八连通区域取最小外接矩形。映射依据 [PCB4 类别编号](https://github.com/amazon-science/spot-diff/blob/main/utils/id2class.py)。将缺件、损伤、多余物的掩码值 3、4、5 分别映射为本例的 0、1、2。矩形保存于 [visa.js](../visa.js)，运行时转为 YOLO 五列格式。两个正常样本各配一份空 TXT。

## 复现实拍比对

在仓库根目录按[测试步骤](../README.md#代码和测试)运行 `node tests/quality.browser.mjs`。也可以在「装配比对」选择 0452.JPG 作为参考，依次导入其余五张照片作为待测图。勾选实拍模式，阈值 42，最小区域 120 px²。以下是 Chrome 156 的一次实测。解码和绘制差异可能影响数字。

| 待测图 | 标注区域 | 算法候选 | 含候选中心的标注框 | 框外候选 | 平移 dx / dy |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0060.JPG · 正常对照 | 0 | 0 | 0 | 0 | −6 / 6 |
| 005.JPG · 损伤 | 1 | 2 | 0 | 2 | −6 / −5 |
| 049.JPG · 缺件 | 2 | 2 | 2 | 0 | −2 / 6 |
| 057.JPG · 缺件 | 3 | 5 | 3 | 2 | 3 / 1 |
| 083.JPG · 多余物 | 1 | 9 | 1 | 8 | −5 / −1 |

检测过程只接收两张照片。算法运行完，再用候选矩形的中心点对照待测图的公开标注。每个标注框最多计一次。中心落入只反映位置关系，无法衡量框的贴合程度或判断器件类别。057.JPG 的三处缺件均有响应，另外有两处框外候选。005.JPG 的损伤漏检，083.JPG 出现较多额外响应。遇到 ±6 像素的搜索边界时，先复核拍摄位置和朝向。

这组样本参与过开发调试，规模很小。结果用于演示复核流程，不能推算产线准确率。上线前应采集独立批次、曝光、机位和多种缺陷类型的样本，按实际验收口径统计漏检与误报。
