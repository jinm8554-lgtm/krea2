# Krea 2 · RunningHub 调用台

这是一个纯前端的 RunningHub 工作流调用页面，已按工作流 `2080711492936511490` 配置可编辑参数：正/负提示词、尺寸、批次、采样参数和运行实例。

## 启动

请从 `D:\RH` 目录启动一个本地 HTTP 服务后打开页面，避免浏览器以 `file://` 协议限制网络请求：

```powershell
python -m http.server 5173
```

访问 `http://localhost:5173`，粘贴自己的 RunningHub API Key，即可开始生成。

## 工作方式

- 提交：`POST /openapi/v2/run/workflow/2080711492936511490`
- 查询：每 3 秒轮询 `POST /openapi/v2/query`，最多 10 分钟
- 输出：检测到 ZIP 结果后，在浏览器中下载并使用 JSZip 解压，将其中的 PNG/JPG/WebP/GIF/AVIF 图片展示在结果区域；也保留原 ZIP 下载入口。

API Key 在右上角的“API 设置”中填写。只有在你点击“保存设置”后，才会写入此浏览器的 `localStorage`；项目文件不含任何 API Key。请勿在公共电脑保存密钥。

## 图片高清化

从主创作台或二次元页面进入“图片高清化”（`image-upscaler.html`），上传 PNG、JPG 或 WebP 图片，选择 2× 或 4× 倍率后提交。默认倍率为 4×，自动共享主创作台保存的 RunningHub API Key；结果可直接下载，也会存入与主创作台、一键消除共用的本地图片池。

该页面调用 AI 应用 `POST /openapi/v2/run/ai-app/2128920274170359810`，映射节点 `1.image` 为上传接口返回的 `fileName`，节点 `2.upscale_factor` 为 `x2` 或 `x4`。其余模型和预处理设置使用云端默认配置，任务状态通过 `POST /openapi/v2/query` 查询。支持直接图片和 ZIP 两种结果格式。

结果卡片的“原图对比”可打开滑块窗口：拖动分界线对比，滚轮围绕鼠标位置缩放，拖动画面同步平移；也可使用缩放按钮和“适应窗口”。新任务会在本地图片池中一并保留原图，刷新后仍可配对查看；旧结果可在对比窗口中手动选择原图，仅作本地预览。
