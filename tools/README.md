# 用棋盘格标定相机

在工位上固定相机、焦距、对焦位置、分辨率、裁剪和方向。移动平整的棋盘格标定板，拍摄 12 到 20 张清晰照片，让棋盘覆盖中心和边缘，分别向左右、上下倾斜。保留完整棋盘和浅色外边框。留两张不同姿态的照片验证结果。

脚本在本机生成普通针孔相机的内参与畸变系数。鱼眼镜头需另选模型。换镜头、改焦距、重新对焦、缩放、裁剪或更换图像方向后应重新核对参数。不要将公开样例的参数应用到自己的相机。

## 安装与使用

在仓库根目录执行。下面使用 Bash、Python 3.10 和独立虚拟环境。依赖装好后，标定与使用参数都可以离线进行。浏览器读取已有参数时无需安装 Python。

```bash
work=$(mktemp -d)
python3 -m venv "$work/venv"
source "$work/venv/bin/activate"
python -m pip install numpy==2.2.6 opencv-python-headless==4.12.0.88
python -B -m unittest discover -s tests -p test_calibrate.py
```

例如实际棋盘是横向 10 格、纵向 7 格，单格边长 20 毫米。填写**内角点数** 9 × 6。将照片放在同一个目录，替换命令中的 `./chess`。输出路径须是尚不存在的 JSON 文件。

```bash
python tools/calibrate.py --input ./chess --cols 9 --rows 6 --square-mm 20 \
  --holdout 2 --output "$work/camera.json"
```

- 目录仅扫描第一层的 PNG、JPEG、WebP，共 8 至 120 张。照片须同尺寸，单张最多 12 MiB、200 万像素，长边最多 4096 像素。
- `--holdout 2` 将**按文件名排序的最后两张**留作复核。建议编号补零。省略此选项会用所有合格照片拟合。
- 把相机 JSON 导入 Label Lens，用同一成像设置、相同尺寸的照片比对。原始照片已做镜头校正时，避免重复应用。
- JSON 中的 `fx, fy, cx, cy` 以像素计。畸变系数顺序为 `k1, k2, p1, p2, k3`。本工具固定 `k3 = 0` 以限制高阶外推。输出保留误差、视角数与覆盖率，不写入原图、路径或文件名。

## 如何读结果

**重投影 RMS** 表示观测角点与模型投影之间的均方根距离。留出图的两列误差共用同一组内参，分别在零畸变和标定模型下重新估计棋盘位姿。若标定后的误差增加，请核实拍摄设置和角点质量。误差单位为像素，不能直接用于推断工件毫米尺寸、缺陷检出率或工位定位精度。

以下是本工具的筛查阈值。角点凸包小于画面 2% 或找不到完整棋盘会跳过。相近视角去重后至少保留 8 张，角点凸包并集至少覆盖画面 20%。视角变化不足、焦距或主点异常、边缘映射可能折叠、拟合 RMS 超过 1 px 或任一照片 RMS 超过 2 px 时停止输出。留出图必须可用且与其他照片保持不同视角。

## 复现公开样例

使用 [OpenCV 4.12.0 的棋盘照片](https://github.com/opencv/opencv/tree/4.12.0/samples/data) 中的 13 张左相机图，编号跳过 10。接着上述安装步骤在同一 Bash 终端执行。这里用 1 作为单位格长，仅验证内参与像素误差，示例不提供实际标尺。

```bash
mkdir "$work/opencv-left"
for id in 01 02 03 04 05 06 07 08 09 11 12 13 14
do
  curl -fL "https://raw.githubusercontent.com/opencv/opencv/4.12.0/samples/data/left${id}.jpg" \
    -o "$work/opencv-left/left${id}.jpg" || break
done
python tools/calibrate.py --input "$work/opencv-left" --cols 9 --rows 6 \
  --square-mm 1 --holdout 2 --output "$work/opencv-left.json"
```

本次实测有 11 个拟合视角，图像 640 × 480，角点区域覆盖率 43.0%，拟合 RMS 0.234 px，单张最大 0.351 px。脚本与页面还会在 65 × 65 采样网格上检查映射是否折叠，映射回原图的点不足 60% 时拒绝参数。不同版本可能略有差异。

| 留出帧 | 零畸变 RMS | 标定模型 RMS |
| --- | ---: | ---: |
| left13.jpg | 0.927 px | 0.351 px |
| left14.jpg | 1.334 px | 0.218 px |

### 交叉核对去畸变实现

在上述环境中安装好 Node.js 20 或更高版本，运行以下命令。测试将相同解码像素分别交给网页算法和 [OpenCV](https://docs.opencv.org/4.x/d9/d0c/group__calib3d.html) 的 `initUndistortRectifyMap` 与 `remap`。两边均沿用原始内参矩阵，比对共同有效区与边缘有效性。无需把图片上传到任何第三方。

```bash
python -B tests/check_rectification.py --profile "$work/opencv-left.json" \
  "$work/opencv-left/left13.jpg" "$work/opencv-left/left14.jpg"
```

两张图各有 307,200 个共同有效像素。RGB 通道平均绝对差分别为 0.077 和 0.079，99 分位差均为 1，最大差均为 2（满量程 255）。插值量化会带来细小差别。这里检查两种实现能否对齐，实际工位仍需用自己的照片标定与复核。
