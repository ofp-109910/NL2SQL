# 本地 HTTP 服务

先按根目录 README 安装和配置 `.env`，再运行：

```bash
nl2sql init --evaluation
nl2sql serve
```

浏览器打开 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)，即可使用数据查询工作台。选择数据库、输入问题或点击示例填入，再点击“执行查询”。页面支持结果表格、空结果与截断提示、错误提示、折叠与复制 SQL，并显示模型版本、查询引擎、模型调用次数、Token 和耗时；窄屏自动改为单栏布局。

打开页面、加载数据库列表或点击示例不会调用模型，只有执行查询才产生 API 用量。密钥仍由 Python 后端读取，不传给浏览器。更新服务后需要停止旧进程并重新运行 `nl2sql serve`。

默认监听 `127.0.0.1:8765`，默认版本为 `rag_workflow_v2`。健康检查不调用模型，其 `version` 字段可确认生效实现：

```bash
curl --noproxy '*' http://127.0.0.1:8765/health
```

实际查询会产生模型 API 用量：

```bash
curl --noproxy '*' http://127.0.0.1:8765/query \
  -H 'Content-Type: application/json' \
  --data '{"question":"共有多少笔已完成订单？只返回订单笔数。","database":"sales"}'
```

Windows PowerShell 可以使用 `curl.exe`，或 `Invoke-RestMethod`，避免命令别名差异。服务数据库 ID 为 `sales/library/school`，使用评估合成库；它与最小示例的 10 笔订单数据库不同，不应套用最小示例的结果。请求只接受 `question` 与 `database`，不能传任意文件路径或 SQL。

## 页面与接口如何连接

HTML、CSS 和 JavaScript 都随 Python 包安装，不需要额外安装前端依赖或构建。页面和 JSON API 共用一个地址，前端通过相对路径请求 `/health` 和 `/query`，无需另配跨域。

| 文件 | 职责 |
|---|---|
| [index.html](../src/nl2sql_handbook/delivery_demo/static/index.html) | 数据库选择、问题表单、结果区域与折叠 SQL |
| [app.css](../src/nl2sql_handbook/delivery_demo/static/app.css) | 页面样式及桌面、手机布局 |
| [app.js](../src/nl2sql_handbook/delivery_demo/static/app.js) | 提交请求、等待状态、错误处理和结果渲染 |
| [server.py](../src/nl2sql_handbook/delivery_demo/server.py) | 静态资源白名单、JSON 接口和工作进程管理 |

浏览器先加载页面和 `/health` 返回的数据库列表；提交时只把 `question`、`database` 转为 JSON。后端启动独立工作进程完成查询，返回 SQL、真实结果与计量，JavaScript 再生成结果表格。可在浏览器开发者工具的 Network 面板查看请求与响应。

返回的文本用 `textContent` 显示，NULL 与 0 分别呈现。发起新请求时清除旧结果并禁止重复提交；失败时不展示上一次 SQL 或未批准候选。页面不显示原始 JSON，也不将等待计时伪装成模型执行阶段。关闭浏览器不会立即取消后端已接受的查询，仍由服务端硬超时约束。

静态资源从安装包目录读取，数据与日志仍写入 `outputs`。可编辑安装时修改 HTML/CSS/JS 后刷新即可，修改 Python 后需要重启；普通安装或 Docker 镜像需要重新安装或构建。不要直接双击 HTML 文件，应通过服务地址访问。

## 配置

```bash
nl2sql serve --config configs/service.example.json
```

模板路径以 JSON 所在目录为基准，并指向根目录 `outputs/data/evaluation`。改用自定义 `NL2SQL_OUTPUT_DIR` 时，可直接省略 `--config` 使用动态默认值；显式 JSON 则需要同时修改其中路径。

模型与密钥来自统一配置。JSON 可以显式指定 `model` 和单行密钥文件路径 `key_file`，但不放密钥正文。数据库和知识文件缺失时会在启动时报错，先执行初始化。

默认实现为 **`rag_workflow_v2`**：检索业务知识 → 选择结构与整理需求 → 补齐关系 → 生成并执行 SQL → 语义复核，必要时在预算内改写或重选结构。服务通过 `workflow_v2.worker` 为每题新建工作进程，兼容基础实现。

支持七个基础实现 `workflow/agent/join_workflow/join_agent/rag_workflow/rag_agent/multi_agent`，以及 `workflow_v2/join_workflow_v2/rag_workflow_v2`。只扩展服务可选版本，不改变七版历史评估器的注册表。统一查询 CLI 的 `query` 默认仍为 `workflow_v2`，它与服务的默认 RAG 版本各自明确配置。

两份公开配置模板与省略 `version` 时的默认值均为 `rag_workflow_v2`。已有本地 JSON 如果显式填写 `rag_workflow`，升级后仍选择基础版；需要改为 `rag_workflow_v2` 并重启服务。`/health` 和 `/query` 响应均包含实际配置的版本。

默认关闭额外自然语言解释，但语义复核会向模型发送当前结果最多前 10 行及截断、预览标记。普通成功路径通常调用模型三次；纠错或结构回退会增加调用，复核额度耗尽时返回失败，不交付未批准候选。

默认并发 2、整题 90 秒、模型调用 24 次、SQL 尝试 4 次、返回 100 行。每题独立子进程；输出金额和日期为字符串。成功响应包含真实 SQL、列名、数据和计量。

| 状态码 | 含义 |
|---|---|
| 200 | 查询执行完成，仍应核对业务语义 |
| 400/413/415 | 参数、大小或媒体类型不合法 |
| 429 | 并发额度用尽 |
| 502 | 模型或工具执行失败 |
| 504 | 整题超时，工作进程被回收 |
| 500 | 服务内部错误，可用请求 ID 查日志 |

默认日志为 `outputs/logs/requests.jsonl`，只记录请求 ID、状态、耗时和计量，不写问题、SQL、结果或密钥。按 Ctrl+C 关闭服务。本项目没有用户鉴权和多租户隔离，交付范围是本机受控演示。

## 验证

以下离线测试使用脚本模型或本机模拟供应商，实际运行 HTTP、SDK、工作进程和 DuckDB，不调用付费 API：

```bash
python -m unittest -v tests.test_service tests.test_http_distribution
```

覆盖页面与静态资源加载不调用模型、静态路由不泄露配置或源码、语义修复、复核失败拒绝交付、显式旧版兼容，以及默认 HTTP 入口确实进入修复版工作进程；原有参数、并发、期限、精度和日志隐私检查继续保留。

原实验项目在 2026-12-02 保存的 [修复版真实 HTTP 验收](../benchmarks/history/http_rag_v2/REPORT.md) 包含 `sales-04`、`library-12`、`school-09`：三题均为 HTTP 200、版本 `rag_workflow_v2`，通过双数据实例评分，各调用模型三次。这是同步前原项目的实测记录；可安装版本的验证范围见 [验证说明](verification.md)。

如需在自己的环境重新验证，以下命令会调用真实模型并产生 API 用量：

```bash
python -m nl2sql_handbook.delivery_demo.acceptance
```

报告写入 `outputs/service/acceptance/时间戳/`，验收结束关闭临时服务。新版验收独立保存，不覆盖旧版 HTTP 记录或七版评估成绩。

## 容器材料

仓库附有 Dockerfile，但本次环境未完成 Docker 构建与容器验收。它不是 README 的必经步骤。

```bash
docker build -t nl2sql-handbook .
docker run --rm -p 127.0.0.1:8765:8765 --env-file .env nl2sql-handbook
```

镜像启动时生成合成评估库，不包含作者数据库或密钥；密钥在运行时注入。容器以非 root 用户运行，输出位于 `/app/outputs`。
