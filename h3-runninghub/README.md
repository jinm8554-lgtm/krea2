# H3 视频工作台（RunningHub）

RunningHub 版 H3 视频生成工作台，可接入「八草AI创作工具箱」，与总站现有的
ReelBox 版并存。页面名「H3 视频工作台（RunningHub）」，挂载在 `/h3-runninghub/`。

- **15 秒及以内**走「YZ金鱼-MiniMax H3 终极篇-文武双全」
  （默认 workflowId `2110354436651560962`），单段生成。
- **超过 15 秒**走「MINIMAX H3 Motion Context V2」
  （默认 workflowId `2102239919971270657`），按 15 秒一段拆分串联；
  30 秒档 = 前后两段草稿各驱动 15 秒，后段承接前段。

## 验证范围（重要）

**本次交付没有向 RunningHub 发起真实生成提交**（会产生费用，且没有测试授权）。
验证只覆盖：节点映射核对（对两个工作流 JSON 逐节点核对）、请求构造
（`buildYzNodeInfo` / `buildMcNodeInfo` 的 nodeInfoList 单元验证）、
模拟接口全流程（创建 → 轮询 → 任务落库 → 删除保护，见 FEATURES.md）。
**没有真实出片验证。** 首次真实调用请用 5 秒测试提示词小额验证，确认
workflowId 与 Key 有效后再正式使用。

## 运行环境

- Node.js ≥ 20（已在 Node v24.22.1 验证；Windows / Linux 均可）
- npm（安装依赖用；后端本身零依赖，只用 Node 内置模块）
- 前端：React 19 + Vite，构建产物在 `dist/`（已随包交付，可直接运行）

## 安装与启动

```bash
npm install          # 生成 node_modules（不随包交付）
npm run build        # 类型检查 + 前端构建，产物到 dist/
npm start            # 启动后端：node server/index.js
```

打开 http://127.0.0.1:4173/h3-runninghub/

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `H3_RUNNINGHUB_PORT` | `4173` | 服务端口，监听本机 |
| `H3_RUNNINGHUB_DATA_DIR` | 项目下的 `data/` | 数据目录（任务、素材、配置、成片） |
| `H3_RUNNINGHUB_PUBLIC_ORIGIN` | 未设置 | 通过 HTTPS 站点转发时填写站点源 |
| `RH_MOCK` | 未设置 | 设为 `1` 时所有 RunningHub 调用走模拟，不触网、不产生费用 |

开发前端可用 `npm run dev`（Vite，端口 5173，`/h3-runninghub/api` 代理到本机 4173）。

## 配置

- **RunningHub API Key**：在页面右上角「API 设置」里填写，存在浏览器本地存储
  （键 `runninghub_api_key`，与总站共用）。Key 只随请求发给 RunningHub，
  不写入服务端数据、日志或导出内容。
- **AI 润色**：复用总站模型调用器的 OpenAI 兼容配置，浏览器存储键
  `krea2-openai-compatible-caller-v1`（`endpoint` / `apiKey` / `model`），
  同样在「API 设置」里填写。两个服务各用各的凭据。
- **workflowId**：由服务端 `data/config.json` 中的 `yzWorkflowId` 和 `mcWorkflowId` 配置。
- 配置示例见 `.env.example`（不含任何秘密）。

## 目录结构

```
h3-runninghub/
├── src/                 # React 前端（App.tsx、rh.ts、api.ts、polish.ts、styles.css）
│   └── main.tsx
├── server/              # 独立 Node.js 后端（零依赖）
│   ├── index.js         # 静态托管 + 同源 API（/h3-runninghub/api）
│   ├── rh.js            # RunningHub OpenAPI 客户端 + 模拟模式
│   └── store.js         # JSON 存储（配置/素材/任务）
├── workflows/           # 两个工作流的 ComfyUI JSON（节点映射依据）
├── dist/                # 前端构建产物（可直接运行）
├── data/                # 运行时数据目录（本包为空，只有 .gitkeep）
├── .env.example         # 不含秘密的配置示例
├── nginx.conf.example   # Nginx 反向代理 + 鉴权示例
├── FEATURES.md          # 功能对照表与验收记录
└── package.json / package-lock.json
```

## 数据目录与备份

默认项目下的 `data/`（可用 `H3_RUNNINGHUB_DATA_DIR` 改）：

- `config.json`：两个 workflowId
- `assets.json`：素材元数据；`assets/`：素材原文件
- `tasks.json`：任务记录；`outputs/<任务ID>/`：已下载的成片
- **不含** API Key、用户素材之外的任何秘密

备份：停掉服务，整体复制数据目录即可；恢复时拷回后重启。
数据目录与 ReelBox 版、总站相互独立；任务命名空间为 `h3-runninghub`
（任务 ID、数据文件、API 路径均带此前缀/独立目录）。

## 访问限制

- 默认 `HOST=127.0.0.1`，只监听本机；不要直接把端口暴露到公网。
- 对外开放请走 Nginx 反向代理并加鉴权，示例见 `nginx.conf.example`
  （HTTP Basic Auth + `client_max_body_size 200m` + 600s 超时）。
- 素材、任务与成片的 API 都在同源 `/h3-runninghub/api` 下，没有单独的
  公开 token；访问控制由部署层的监听地址 / 反向代理鉴权负责。
- 上传限制：单文件 ≤ 200MB，仅图片/视频/音频。

## 节点映射核对表

以 `workflows/` 里的两个导出 JSON 为准（逐节点核对，脚本见 FEATURES.md）：

**文武双全（2110354436651560962）**

| 参数 | 节点 | 字段 |
| --- | --- | --- |
| 提示词 | Text 263（→ SetNode 266「提示词」→ 节点 265 prompt 输入） | `text` |
| 时长 | PrimitiveFloat 259「视频时长（秒）」 | `value` |
| 画幅 | ResolutionSelector 252 | `aspect_ratio` / `megapixels` |
| 图片 1–9 | LoadImage 51/49/50/43/19/23/199/200/201 | `image` |
| 视频 1–3 | VHS_LoadVideo 27/25/26 | `video` |
| 音频 1–3 | LoadAudio 48/14/15 | `audio` |

> 修正：原 README 写提示词节点为 265 是错的。265 是
> `MiniMaxH3ReferenceToVideo`，它的 prompt 由 263 经 266/267 传入；
> 调用入口是 **263.text**。265 自身的 prompt 控件只是默认值。

**Motion Context V2（2102239919971270657）**

| 参数 | 节点 | 字段 |
| --- | --- | --- |
| 轨道分段 | easy multiTrackEditor 37 | `track_data`（JSON：每段 `user_prompt`、`images`、`continuity_mode`） |
| 分辨率 | 节点 37 | `resolution`（如 `1344 x 768 (16:9)`） |
| 分段数 | easy multitrackProject 15 | `segment_count`（导出值 -1，调用时写实际段数） |
| 步数 | BasicScheduler 22（beta，8 步） | 工作流内置，不改 |

每段最长 15 秒（360 帧 @24fps），首段 continuity `shot`，后续 `context`；
30 秒档 = 两段，前段草稿驱动 0–15 秒，后段草稿驱动 15–30 秒，不再把
同一段提示词复制到每段。

## 已知限制

- 共享 workflowId 在 RunningHub 上可能返回 **code 380（workflow not exists）**：
  先把工作流收藏/复制到自己的「我的工作流」，再把那边的 workflowId 填进
  服务端配置文件。页面会显示 RunningHub 返回的错误。
- Motion Context V2 当前映射只接 1 张参考图；多图、参考视频、音频暂未接线
  （详见 FEATURES.md）。
- RunningHub 返回的成片链接是临时链接；本项目会在成功后立即下载到本地
  `data/outputs/`，下载失败的才保留临时链接并明确标注。
- AI 润色由浏览器直接调用模型端点，若端点不支持跨域（CORS），润色会报错；
  此时请改用支持浏览器跨域的端点，或把端点放到同域代理后。
