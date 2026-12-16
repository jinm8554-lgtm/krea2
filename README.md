# 八草AI创作工具箱

首页是 H3 视频工作台，使用独立的 ReelBox 服务。Krea 2 文生图入口位于 `krea2.html`，使用 RunningHub 工作流 `2080711492936511490`。

## 启动

安装 Node.js 22.17 或更新版本后，在项目目录运行：

```powershell
.\start-krea2.ps1
```

脚本会打开 `http://127.0.0.1:5173/`。ReelBox 版使用本机 3789 端口，优先复用 D 盘原工作台的数据。RunningHub 版使用 4173 端口和独立的数据目录。其他环境可分别运行 `node h3-video-workbench/server.mjs`、`node h3-runninghub/server/index.js` 和 `node preview.mjs`。

## 工作方式

- 提交：`POST /openapi/v2/run/workflow/2080711492936511490`
- 查询：每 3 秒轮询 `POST /openapi/v2/query`，最多 10 分钟
- 输出：检测到 ZIP 结果后，在浏览器中下载并使用 JSZip 解压，将其中的 PNG/JPG/WebP/GIF/AVIF 图片展示在结果区域；也保留原 ZIP 下载入口。

API Key 在右上角的“API 设置”中填写。只有在你点击“保存设置”后，才会写入此浏览器的 `localStorage`；项目文件不含任何 API Key。请勿在公共电脑保存密钥。

## H3 视频工作台

打开首页或从任意工具页选择“H3 视频工作台”。在右上角打开 ReelBox 连接设置，使用工作台原有的独立卡密。手动输入的卡密只保存在 H3 后端进程内存中，重启服务后需重新连接。素材库和生成记录保存在该后端的数据目录中。镜头草稿保存在当前站点地址的浏览器存储中。

素材库按人物、背景、视频和音频分类。旧图片按名称初分为人物或背景，点开素材可调整。删除会清理素材库中的文件，待提交、排队或生成中的任务所用素材需等任务结束后再删除。

两版 H3 工作台的“AI 润色”复用 API 设置中的 OpenAI 兼容模型配置。15 秒档位填入一段，30 秒档位填写前后两段。润色会发送草稿、画幅和已选参考图，有图时需要模型支持图片输入。视频和音频只发送素材名称。模型服务须允许页面跨域访问。

如果部署到现有 HTTPS 站点，运行 `node h3-video-workbench/server.mjs`，并设置 `H3_PUBLIC_ORIGIN` 为站点的 HTTPS 源，将 `H3_DATA_DIR` 指向静态站点目录外的可写路径。工作台采用单用户连接和素材库，Nginx 需要对整个路径启用访问认证。将这段配置加入站点的 HTTPS `server` 块，并将认证文件路径替换为实际路径：

```nginx
location = /h3-video-workbench {
    return 308 /h3-video-workbench/;
}

location ^~ /h3-video-workbench/ {
    auth_basic "H3 Workbench";
    auth_basic_user_file /etc/nginx/krea2-h3.htpasswd;
    client_max_body_size 100m;
    proxy_pass http://127.0.0.1:3789/;
    proxy_set_header Host $host;
    proxy_set_header Authorization "";
}
```

## H3 视频工作台（RunningHub）

统一导航中的第二项访问 `/h3-runninghub/`。它读取总站的 RunningHub API Key 和模型调用器配置。素材和任务保存在独立目录 `h3-runninghub/data/`，也可用 `H3_RUNNINGHUB_DATA_DIR` 指定。

部署时运行 `node h3-runninghub/server/index.js`，设置 `H3_RUNNINGHUB_PUBLIC_ORIGIN` 为站点的 HTTPS 源，将 `H3_RUNNINGHUB_DATA_DIR` 指向静态目录之外。按 [Nginx 示例](h3-runninghub/nginx.conf.example) 保留 URI 前缀并对整段路径启用鉴权，主站根目录继续提供 `/site-header.js`。前端产物随项目提供。修改源码后，在 `h3-runninghub/` 运行 `npm ci` 和 `npm run build` 更新产物。

## 指令收集箱

服务器按整库 JSON 请求的字节数计算容量，默认 64 MiB。`H3_INSTRUCTION_LIBRARY_LIMIT_MIB` 可设为 1 至 200 的整数。部署时请让 `/h3-runninghub/` 的 Nginx `client_max_body_size` 至少达到该值，并重启 RunningHub 工作台后端使设置生效。

## 图片高清化

打开“图片高清化”（`image-upscaler.html`），上传 PNG、JPG 或 WebP 图片，选择 2× 或 4× 倍率后提交。默认倍率为 4×，使用共享的 RunningHub API Key。结果可直接下载，也会存入与 Krea 2、一键消除共用的本地图片池。

该页面调用 AI 应用 `POST /openapi/v2/run/ai-app/2128920274170359810`，映射节点 `1.image` 为上传接口返回的 `fileName`，节点 `2.upscale_factor` 为 `x2` 或 `x4`。其余模型和预处理设置使用云端默认配置，任务状态通过 `POST /openapi/v2/query` 查询。支持直接图片和 ZIP 两种结果格式。

结果卡片的“原图对比”可打开滑块窗口：拖动分界线对比，滚轮围绕鼠标位置缩放，拖动画面同步平移；也可使用缩放按钮和“适应窗口”。新任务会在本地图片池中一并保留原图，刷新后仍可配对查看；旧结果可在对比窗口中手动选择原图，仅作本地预览。
