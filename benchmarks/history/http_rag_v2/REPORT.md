# HTTP真实联网验收

入口：本机HTTP → 隔离子进程 → rag_workflow_v2 → DeepSeek → 只读DuckDB。

| 题目 | HTTP状态 | 两组数据完整结果一致 | 模型调用 |
|---|---:|---|---:|
| sales-04 | 200 | True | 3 |
| library-12 | 200 | True | 3 |
| school-09 | 200 | True | 3 |

全部通过：True。验收服务器已关闭；结构化事件见requests.jsonl。
仅合成数据；没有把参考SQL/隐藏结果发给模型。本次未进行Docker镜像构建或容器运行验收。
