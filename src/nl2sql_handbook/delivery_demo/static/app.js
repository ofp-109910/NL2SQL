/* 前端只负责收集输入、发送HTTP和展示JSON。数据库、模型、密钥均由Python管理。
 * 所有来自后端的字符串都用textContent显示，避免把SQL或单元格当成HTML执行。
 */
"use strict";

const element = (id) => document.getElementById(id);
const form = element("query-form");
const database = element("database");
const question = element("question");
const submit = element("submit-query");
const refresh = element("refresh-health");
const examples = element("example-list");
const numberFormat = new Intl.NumberFormat("zh-CN");
let serviceReady = false;
let busy = false;
let checkingHealth = false;
let initialized = false;
let latestSQL = "";

const databaseLabels = { sales: "销售数据", library: "图书借阅", school: "选课成绩" };
// 示例只填入输入框，不自动发出模型请求；未知数据库不套用其他领域的示例。
const exampleQuestions = {
  sales: [
    ["统计已完成订单数", "共有多少笔已完成订单？只返回订单笔数一列。"],
    ["按城市统计销售额", "按城市统计已完成订单销售额和订单笔数，仅返回有已完成订单的城市。依次返回城市、销售额、订单笔数，金额保留SQL SUM原生NULL语义，按金额降序、城市升序且NULL最后。"],
    ["查看所有客户的成交情况", "列出所有客户的已完成订单笔数与销售额，包括无订单的客户。依次返回客户ID、名称、笔数、销售额；无已完成订单时笔数和金额为0，按客户ID升序。"]
  ],
  library: [
    ["统计尚未归还的借阅记录", "有多少条尚未归还的借阅记录？returned_on为NULL表示未归还，只返回记录数。"],
    ["按城市统计当前借书人数", "按城市统计当前持有未归还图书的不同读者人数，同一个读者只计一次。依次返回城市、人数，保留NULL城市，按城市升序且NULL最后。"],
    ["查看所有作者的图书种数", "列出所有作者及其图书种数，包括没有图书的作者，依次返回作者ID、姓名、图书种数，按作者ID升序。"]
  ],
  school: [
    ["统计学生人数", "共有多少名学生？只返回学生人数。"],
    ["按年级统计及格选课记录", "按年级统计2025春学期的及格选课记录数，仅返回存在及格记录的年级。依次返回年级、记录数，按年级升序。"],
    ["查看全部学生的选课记录数", "列出所有学生在2025春学期的选课记录数，包括该学期未选课的学生。依次返回学生ID、姓名、记录数，按学生ID升序。"]
  ]
};

function updateControls() {
  submit.disabled = busy || !serviceReady || !database.value || !question.value.trim();
  database.disabled = busy || !serviceReady;
  question.disabled = busy;
  refresh.disabled = busy || checkingHealth;
  element("clear-question").disabled = busy;
  examples.querySelectorAll("button").forEach((button) => { button.disabled = busy; });
  element("character-count").textContent = `${question.value.length} / 2000`;
  element("submit-label").textContent = busy ? "查询中" : "执行查询";
  element("submit-spinner").hidden = !busy;
  element("results-heading").parentElement.setAttribute("aria-busy", String(busy));
}

function showExamples() {
  examples.replaceChildren();
  for (const [title, text] of exampleQuestions[database.value] || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "example-button";
    button.textContent = title;
    button.addEventListener("click", () => {
      question.value = text;
      question.focus();
      updateControls();
    });
    examples.append(button);
  }
}

async function checkHealth() {
  checkingHealth = true;
  updateControls();
  const status = element("connection-status");
  status.className = "status";
  status.textContent = "正在连接服务";
  try {
    // 相对路径沿用当前页面的协议、主机和端口；这里不访问DeepSeek。
    const response = await fetch("/health", { cache: "no-store" });
    const value = await response.json();
    if (!response.ok || value.status !== "ok" || !Array.isArray(value.databases) ||
        !value.databases.length || !value.databases.every((item) => typeof item === "string")) {
      throw new Error("健康检查返回无效，请确认Python服务已启动。");
    }
    const previous = database.value;
    database.replaceChildren();
    for (const name of value.databases) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = databaseLabels[name] || name;
      database.append(option);
    }
    database.value = value.databases.includes(previous) ? previous :
      value.databases.includes("sales") ? "sales" : value.databases[0];
    element("model-name").textContent = value.model || "—";
    element("backend-version").textContent = value.version || "—";
    serviceReady = true;
    status.className = "status online";
    status.textContent = "服务已连接";
    if (!initialized) {
      question.value = (exampleQuestions[database.value] || [])[0]?.[1] || "";
      initialized = true;
    }
    showExamples();
    element("query-status").textContent = "准备就绪，可以开始查询。";
  } catch (error) {
    serviceReady = false;
    status.className = "status offline";
    status.textContent = "无法连接服务";
    element("query-status").textContent = "服务暂时不可用，请稍后重新连接。";
  } finally {
    checkingHealth = false;
    updateControls();
  }
}

function resetResult() {
  latestSQL = "";
  element("error-panel").hidden = true;
  element("result-content").hidden = true;
  element("request-reference").hidden = true;
  element("empty-state").hidden = false;
  element("row-count").textContent = "等待查询";
  element("sql-output").textContent = "";
  element("sql-details").open = false;
  element("copy-sql").textContent = "复制 SQL";
  element("result-table").querySelector("thead").replaceChildren();
  element("result-table").querySelector("tbody").replaceChildren();
}

function formatMetric(value, suffix = "") {
  return typeof value === "number" && Number.isFinite(value) ? numberFormat.format(value) + suffix : "—";
}

function showResult(value) {
  if (typeof value.sql !== "string" || !Array.isArray(value.columns) || !Array.isArray(value.rows) ||
      !value.rows.every((row) => Array.isArray(row) && row.length === value.columns.length)) {
    throw new Error("查询结果暂时无法显示，请稍后重试。");
  }
  const heading = document.createElement("tr");
  value.columns.forEach((name) => {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = String(name);
    heading.append(cell);
  });
  element("result-table").querySelector("thead").replaceChildren(heading);
  const body = document.createDocumentFragment();
  value.rows.forEach((row) => {
    const line = document.createElement("tr");
    row.forEach((item) => {
      const cell = document.createElement("td");
      cell.textContent = item === null ? "NULL" : typeof item === "object" ? JSON.stringify(item) : String(item);
      if (item === null) cell.className = "null-value";
      line.append(cell);
    });
    body.append(line);
  });
  element("result-table").querySelector("tbody").replaceChildren(body);
  element("empty-state").hidden = true;
  element("result-content").hidden = false;
  element("no-rows").hidden = value.rows.length !== 0;
  element("truncation-notice").hidden = !value.truncated;
  element("row-count").textContent = `返回 ${value.rows.length} 行`;
  const metrics = value.metrics || {};
  element("metric-duration").textContent = typeof metrics.elapsed_ms === "number" ? `${(metrics.elapsed_ms / 1000).toFixed(2)} s` : "—";
  element("metric-calls").textContent = formatMetric(metrics.model_calls, " 次");
  element("metric-tokens").textContent = formatMetric(metrics.tokens?.total_tokens);
  latestSQL = value.sql;
  element("sql-output").textContent = value.sql;
  element("request-reference").textContent = value.request_id ? `查询编号：${value.request_id}` : "";
  element("request-reference").hidden = !value.request_id;
}

function showFailure(status, value) {
  let hint = value.error || "请求未完成，请稍后重试。";
  if (status === 429) hint = "服务正在处理其他查询，请稍后再次执行。";
  if (status === 504) hint = "后端处理超时，工作进程已回收。可以缩小问题范围后重试。";
  if (value.error_type === "ValidationError") {
    hint = "查询服务配置异常，请检查服务配置后重试。";
  }
  element("empty-state").hidden = true;
  element("error-panel").hidden = false;
  element("error-title").textContent = "查询未完成";
  element("error-message").textContent = hint;
  element("error-reference").textContent = value.request_id ? `查询编号：${value.request_id}` : "";
  element("row-count").textContent = "未返回结果";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !serviceReady || submit.disabled || !form.reportValidity()) return;
  // 这两个字段与curl -d中的JSON完全相同，浏览器不能指定SQL或密钥。
  const request = { database: database.value, question: question.value.trim() };
  resetResult();
  element("row-count").textContent = "处理中";
  busy = true;
  updateControls();
  const started = performance.now();
  const updateWaiting = () => { element("query-status").textContent = `正在查询，请稍候… ${((performance.now() - started) / 1000).toFixed(1)} 秒`; };
  updateWaiting();
  const timer = window.setInterval(updateWaiting, 500);
  let completed = false;
  try {
    // fetch返回Promise。await等待HTTP响应，不会阻塞浏览器绘制页面。
    const response = await fetch("/query", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request)
    });
    const text = await response.text();
    let value;
    try { value = JSON.parse(text); }
    catch { throw new Error("查询服务返回异常，请稍后重试。"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("查询结果格式异常，请稍后重试。");
    if (response.ok) { showResult(value); completed = true; }
    else showFailure(response.status, value);
  } catch (error) {
    const message = error instanceof TypeError ? "无法连接查询服务，请确认服务已启动，然后重试。" : error.message;
    showFailure(0, { error: message });
  } finally {
    window.clearInterval(timer);
    busy = false;
    const duration = ((performance.now() - started) / 1000).toFixed(2);
    element("query-status").textContent = completed ? `查询完成，总用时 ${duration} 秒。` : `查询未完成，用时 ${duration} 秒。请查看错误提示。`;
    updateControls();
  }
});

question.addEventListener("input", updateControls);
question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!submit.disabled) form.requestSubmit();
  }
});
database.addEventListener("change", () => { showExamples(); updateControls(); });
refresh.addEventListener("click", checkHealth);
element("clear-question").addEventListener("click", () => {
  question.value = "";
  resetResult();
  element("query-status").textContent = "输入问题或选择一个示例。";
  question.focus();
  updateControls();
});
element("copy-sql").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(latestSQL);
    element("copy-sql").textContent = "已复制";
    window.setTimeout(() => { element("copy-sql").textContent = "复制 SQL"; }, 1600);
  } catch { element("query-status").textContent = "浏览器未允许复制，请选中SQL文字手动复制。"; }
});

checkHealth();
