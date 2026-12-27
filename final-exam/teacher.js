(function () {
  "use strict";

  const EXAM_CODE = "115-1-final";
  const cfg = window.ECON_SUPABASE;
  const sdk = window.supabase;
  const client = cfg && sdk
    ? sdk.createClient(cfg.url, cfg.publishableKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      })
    : null;

  const app = document.getElementById("app");
  const modalBackdrop = document.getElementById("modalBackdrop");
  const modalTitle = document.getElementById("modalTitle");
  const modalBody = document.getElementById("modalBody");
  const modalActions = document.getElementById("modalActions");

  const state = {
    user: null,
    rows: [],
    generatedAt: null,
    activeTab: "logistics_trade", // logistics_trade (流通國貿) | fashion (時尚)
    search: "",
    statusFilter: "all",
    loading: false,
    error: ""
  };

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  function formatDateTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("zh-TW", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      });
    } catch {
      return String(iso);
    }
  }

  function statusLabel(status) {
    if (status === "submitted") return "已交卷";
    if (status === "in_progress") return "測驗中";
    return "尚未考試";
  }

  function statusBadge(status) {
    if (status === "submitted") return `<span class="badge ok">已交卷</span>`;
    if (status === "in_progress") return `<span class="badge warn">測驗中</span>`;
    return `<span class="badge neutral">尚未考試</span>`;
  }

  function openModal(title, bodyHtml, buttons) {
    modalTitle.textContent = title;
    modalBody.innerHTML = bodyHtml;
    modalActions.innerHTML = "";
    buttons.forEach(btn => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `btn ${btn.variant || "ghost"}`;
      el.textContent = btn.label;
      el.onclick = () => {
        closeModal();
        if (btn.onClick) btn.onClick();
      };
      modalActions.appendChild(el);
    });
    modalBackdrop.classList.add("open");
  }

  function closeModal() {
    modalBackdrop.classList.remove("open");
  }

  async function verifyTeacher(userId) {
    const { data, error } = await client
      .from("teacher_roles")
      .select("role,active")
      .eq("user_id", userId)
      .eq("active", true)
      .maybeSingle();
    return !error && data && (data.role === "teacher" || data.role === "admin");
  }

  // ==================== Teacher Login ====================
  function renderLogin(errorMsg = "") {
    app.innerHTML = `
      <main class="entry-shell">
        <section class="entry-grid">
          <div class="entry-hero">
            <div class="brand">
              <span class="brand-icon">師</span>
              <span>教師專用後台・權限管制區</span>
            </div>
            <h1>115-1 經濟學期末考<br><span>成績與錯題管理</span></h1>
            <p class="lead entry-lead">此後台受 Supabase 教師帳號與資料庫 RLS 雙重保護，僅限授權教師檢視各班成績、錯題明細與下載雙工作表 Excel（流通國貿／時尚）。</p>
            <div class="rule-grid">
              <div class="rule-box">
                <strong>雙工作表 Excel 匯出</strong>
                <small>自動依「流通國貿」與「時尚」分頁產出</small>
              </div>
              <div class="rule-box">
                <strong>即時作答監控</strong>
                <small>檢視各班未考、測驗中、已交卷與錯題統計</small>
              </div>
            </div>
          </div>

          <form class="card entry-card" id="teacherLoginForm">
            <h2>教師登入</h2>
            <p class="sub">請使用您原有的 Supabase 教師 Email 與專用密碼登入。</p>
            <label class="field-label" for="tEmail">教師 Email</label>
            <input id="tEmail" class="control" type="email" autocomplete="username" required placeholder="teacher@example.com">

            <label class="field-label" for="tPass">密碼</label>
            <input id="tPass" class="control" type="password" autocomplete="current-password" required placeholder="請輸入 Supabase 教師密碼">

            ${errorMsg ? `<div class="alert-banner err">${esc(errorMsg)}</div>` : `<div id="loginError"></div>`}

            <button type="submit" id="loginSubmitBtn" class="btn primary full">登入教師後台</button>
            <div class="entry-footer">
              <a href="./index.html">← 返回學生考試入口</a>
              <a href="./qrcode.html" target="_blank" rel="noopener">開啟投影 QR Code</a>
            </div>
          </form>
        </section>
      </main>
    `;

    document.getElementById("teacherLoginForm").onsubmit = async e => {
      e.preventDefault();
      if (!client) return renderLogin("Supabase 元件載入失敗，請重新整理。");
      const btn = document.getElementById("loginSubmitBtn");
      btn.disabled = true;
      btn.textContent = "驗證教師權限中…";
      const email = document.getElementById("tEmail").value.trim();
      const password = document.getElementById("tPass").value;
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.user) {
        return renderLogin("登入失敗，請確認教師 Email 與 Supabase 專用密碼是否正確。");
      }
      const allowed = await verifyTeacher(data.user.id);
      if (!allowed) {
        await client.auth.signOut();
        return renderLogin("此帳號不具備啟用中的教師權限，已安全登出。");
      }
      state.user = data.user;
      await loadReport();
    };
  }

  // ==================== Load Report ====================
  async function loadReport() {
    state.loading = true;
    state.error = "";
    renderDashboard();

    try {
      const { data, error } = await client.rpc("get_final_exam_teacher_report", {
        p_exam_code: EXAM_CODE
      });
      if (error) throw error;
      state.rows = Array.isArray(data?.rows) ? data.rows : [];
      state.generatedAt = data?.generated_at || new Date().toISOString();
      state.loading = false;
      renderDashboard();
    } catch (err) {
      state.loading = false;
      const msg = String(err?.message || err || "");
      state.error = msg.includes("Could not find the function") || msg.includes("PGRST202")
        ? "資料庫尚未建立期末考資料表，請先在 Supabase SQL Editor 執行 015_final_exam_platform.sql。"
        : `後台資料載入失敗：${msg}`;
      renderDashboard();
    }
  }

  function classRows(classCode) {
    return state.rows.filter(r => r.class_code === classCode);
  }

  function calcStats(rows) {
    const submitted = rows.filter(r => r.status === "submitted");
    const inProgress = rows.filter(r => r.status === "in_progress");
    const scores = submitted.map(r => r.score).filter(n => Number.isFinite(n));
    const avg = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : "—";
    const max = scores.length ? Math.max(...scores) : "—";
    const min = scores.length ? Math.min(...scores) : "—";
    return {
      total: rows.length,
      submitted: submitted.length,
      inProgress: inProgress.length,
      notStarted: rows.length - submitted.length - inProgress.length,
      avg,
      max,
      min
    };
  }

  function summarizeWrongShort(wrongItems) {
    if (!Array.isArray(wrongItems) || wrongItems.length === 0) return "無錯題";
    return wrongItems
      .map(w => `第${w.display_no}題(${w.question_id})`)
      .join("、");
  }

  function formatWrongDetailForExcel(wrongItems) {
    if (!Array.isArray(wrongItems) || wrongItems.length === 0) return "全對（無錯題）";
    return wrongItems
      .map(w => {
        const stuAns = w.student_choice_letter === "未作答"
          ? "未作答"
          : `(${w.student_choice_letter}) ${w.student_choice_text}`;
        const corAns = `(${w.correct_choice_letter}) ${w.correct_choice_text}`;
        return `【第${w.display_no}題｜${w.question_id} ${w.difficulty_label}】${w.question_text}｜學生答：${stuAns}｜正解：${corAns}`;
      })
      .join("\n");
  }

  // ==================== Export Dual-Sheet Excel ====================
  function exportExcel() {
    if (!window.XLSX) {
      openModal("匯出模組尚未就緒", "<p>Excel 匯出套件載入失敗，請重新整理頁面後再試。</p>", [{ label: "關閉" }]);
      return;
    }

    const wb = window.XLSX.utils.book_new();
    const sheets = [
      { classCode: "logistics_trade", sheetName: "流通國貿" },
      { classCode: "fashion", sheetName: "時尚" }
    ];

    sheets.forEach(({ classCode, sheetName }) => {
      const rows = classRows(classCode);
      const data = rows.map(r => {
        const wrongItems = Array.isArray(r.wrong_items) ? r.wrong_items : [];
        const isDone = r.status === "submitted";
        return {
          "學號": r.student_number,
          "姓名": r.student_name,
          "隨班生": r.is_transfer ? "＊" : "",
          "測驗狀態": statusLabel(r.status),
          "成績": isDone ? r.score : "",
          "答對題數": isDone ? r.correct_count : "",
          "答錯題數": isDone ? r.wrong_count : "",
          "錯誤題號摘要": isDone ? summarizeWrongShort(wrongItems) : "",
          "錯誤題項詳細明細": isDone ? formatWrongDetailForExcel(wrongItems) : "",
          "開始時間": formatDateTime(r.started_at),
          "交卷時間": formatDateTime(r.submitted_at),
          "交卷方式": r.submit_reason === "timeout_auto" ? "時間到自動交卷" : (r.submit_reason === "manual" ? "手動交卷" : "")
        };
      });

      const ws = window.XLSX.utils.json_to_sheet(data, {
        header: [
          "學號", "姓名", "隨班生", "測驗狀態", "成績",
          "答對題數", "答錯題數", "錯誤題號摘要", "錯誤題項詳細明細",
          "開始時間", "交卷時間", "交卷方式"
        ]
      });

      ws["!cols"] = [
        { wch: 13 }, // 學號
        { wch: 12 }, // 姓名
        { wch: 8 },  // 隨班生
        { wch: 10 }, // 測驗狀態
        { wch: 8 },  // 成績
        { wch: 10 }, // 答對題數
        { wch: 10 }, // 答錯題數
        { wch: 34 }, // 錯誤題號摘要
        { wch: 78 }, // 錯誤題項詳細明細
        { wch: 20 }, // 開始時間
        { wch: 20 }, // 交卷時間
        { wch: 16 }  // 交卷方式
      ];

      window.XLSX.utils.book_append_sheet(wb, ws, sheetName);
    });

    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
    window.XLSX.writeFile(wb, `115-1經濟學期末考成績與錯題_${stamp}.xlsx`);
  }

  // ==================== Wrong Detail & Reset Modals ====================
  function showWrongModal(row) {
    const wrongItems = Array.isArray(row.wrong_items) ? row.wrong_items : [];
    const html = `
      <div style="background:#f8fafc;border:1px solid #dbe5eb;border-radius:12px;padding:12px 14px;margin-bottom:14px">
        <strong>${esc(row.class_name)}</strong> ｜ ${esc(row.student_number)} <strong>${esc(row.student_name)}</strong>
        ｜ 成績：<strong>${esc(row.score)} 分</strong>（答對 ${esc(row.correct_count)} / ${esc(row.total_count)} 題）
      </div>
      ${wrongItems.length === 0
        ? `<div class="alert-banner info" style="margin:0">全數答對，無錯題紀錄。</div>`
        : wrongItems.map(w => `
            <div class="card wrong-card" style="padding:14px 16px;margin-bottom:10px">
              <div class="wrong-card-head">
                <strong>第 ${esc(w.display_no)} 題（${esc(w.question_id)}）</strong>
                <span class="badge neutral">${esc(w.chapter)} · ${esc(w.difficulty_label)}</span>
              </div>
              <p class="wrong-card-stem" style="font-size:0.96rem">${esc(w.question_text)}</p>
              <div class="answer-compare" style="font-size:0.88rem">
                <div class="ans-line yours"><strong>學生作答：</strong>${w.student_choice_letter === "未作答" ? "未作答" : `(${esc(w.student_choice_letter)}) ${esc(w.student_choice_text)}`}</div>
                <div class="ans-line correct"><strong>正確答案：</strong>(${esc(w.correct_choice_letter)}) ${esc(w.correct_choice_text)}</div>
              </div>
            </div>
          `).join("")
      }
    `;
    openModal("學生錯題明細", html, [{ label: "關閉", variant: "primary" }]);
  }

  function confirmResetStudent(row) {
    openModal(
      "重設學生作答鎖定",
      `
        <p style="margin:0 0 10px">確定要清除以下學生的作答紀錄並解除鎖定嗎？</p>
        <div style="background:#fef2f2;border:1px solid #fca5a5;border-radius:12px;padding:12px 14px;margin-bottom:12px;color:#991b1b">
          <div><strong>${esc(row.class_name)}</strong> · ${esc(row.student_number)} ${esc(row.student_name)}</div>
          <div>目前狀態：${esc(statusLabel(row.status))}${row.status === "submitted" ? `（成績 ${row.score} 分）` : ""}</div>
        </div>
        <label class="field-label" for="resetReason" style="margin-top:0">重設原因（將寫入稽核紀錄）</label>
        <input id="resetReason" class="control" type="text" placeholder="例如：學生設備當機、誤點進入" value="教師手動核准重考">
      `,
      [
        { label: "取消", variant: "ghost" },
        {
          label: "確定重設",
          variant: "danger",
          onClick: async () => {
            const reason = document.getElementById("resetReason")?.value.trim() || "教師手動重設";
            const { error } = await client.rpc("reset_final_exam_attempt", {
              p_student_number: row.student_number,
              p_exam_code: EXAM_CODE,
              p_reason: reason
            });
            if (error) {
              openModal("重設失敗", `<p style="color:#991b1b">${esc(error.message)}</p>`, [{ label: "關閉" }]);
            } else {
              await loadReport();
            }
          }
        }
      ]
    );
  }

  // ==================== Render Dashboard ====================
  function renderDashboard() {
    const ltRows = classRows("logistics_trade");
    const faRows = classRows("fashion");
    const ltStats = calcStats(ltRows);
    const faStats = calcStats(faRows);
    const allStats = calcStats(state.rows);

    const activeRows = classRows(state.activeTab).filter(r => {
      if (state.statusFilter !== "all" && r.status !== state.statusFilter) return false;
      if (state.search) {
        const q = state.search.trim().toLowerCase();
        return r.student_number.toLowerCase().includes(q) || r.student_name.toLowerCase().includes(q);
      }
      return true;
    });

    app.innerHTML = `
      <header class="teacher-topbar">
        <div class="brand">
          <span class="brand-icon">師</span>
          <span>115-1 經濟學期末考｜教師後台</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span style="font-size:0.85rem;color:#cbd5e1">${esc(state.user?.email || "")}</span>
          <a href="./qrcode.html" target="_blank" rel="noopener" class="btn secondary sm" style="text-decoration:none">投影 QR Code</a>
          <button type="button" id="refreshBtn" class="btn ghost sm">重新整理</button>
          <button type="button" id="exportExcelBtn" class="btn primary sm">⬇ 匯出 Excel（流通國貿＋時尚）</button>
          <button type="button" id="logoutBtn" class="btn outline sm" style="color:#fff;border-color:rgba(255,255,255,0.28)">安全登出</button>
        </div>
      </header>

      <main class="teacher-main">
        ${state.error ? `<div class="alert-banner err" style="margin-bottom:16px">${esc(state.error)}</div>` : ""}

        <section class="teacher-kpis">
          <div class="stat-card">
            <b>${allStats.total} 人</b>
            <small>兩班總考生（流通國貿 ${ltStats.total}｜時尚 ${faStats.total}）</small>
          </div>
          <div class="stat-card">
            <b style="color:var(--green)">${allStats.submitted} 人</b>
            <small>已完成交卷（流通 ${ltStats.submitted}｜時尚 ${faStats.submitted}）</small>
          </div>
          <div class="stat-card">
            <b style="color:var(--amber)">${allStats.inProgress} 人</b>
            <small>目前測驗中</small>
          </div>
          <div class="stat-card">
            <b>${ltStats.avg} 分</b>
            <small>流通國貿平均（最高 ${ltStats.max}／最低 ${ltStats.min}）</small>
          </div>
          <div class="stat-card">
            <b>${faStats.avg} 分</b>
            <small>時尚平均（最高 ${faStats.max}／最低 ${faStats.min}）</small>
          </div>
        </section>

        <section class="card" style="padding:20px">
          <div class="teacher-toolbar">
            <div class="tab-group">
              <button type="button" class="tab-btn ${state.activeTab === "logistics_trade" ? "active" : ""}" data-tab="logistics_trade">
                工作表 1：流通國貿（${ltStats.submitted}/${ltStats.total}）
              </button>
              <button type="button" class="tab-btn ${state.activeTab === "fashion" ? "active" : ""}" data-tab="fashion">
                工作表 2：時尚（${faStats.submitted}/${faStats.total}）
              </button>
            </div>

            <div class="filter-group">
              <input id="searchInput" class="control" type="search" placeholder="搜尋學號或姓名…" value="${esc(state.search)}">
              <select id="statusSelect" class="control">
                <option value="all" ${state.statusFilter === "all" ? "selected" : ""}>全部狀態</option>
                <option value="submitted" ${state.statusFilter === "submitted" ? "selected" : ""}>僅看已交卷</option>
                <option value="in_progress" ${state.statusFilter === "in_progress" ? "selected" : ""}>僅看測驗中</option>
                <option value="not_started" ${state.statusFilter === "not_started" ? "selected" : ""}>僅看尚未考試</option>
              </select>
            </div>
          </div>

          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>序號</th>
                  <th>學號</th>
                  <th>姓名</th>
                  <th>狀態</th>
                  <th>成績</th>
                  <th>答對/總題</th>
                  <th>錯題明細</th>
                  <th>開始時間</th>
                  <th>交卷時間</th>
                  <th>管理</th>
                </tr>
              </thead>
              <tbody>
                ${state.loading
                  ? `<tr><td colspan="10" style="text-align:center;padding:34px;color:var(--muted)">正在從受保護資料庫讀取最新成績…</td></tr>`
                  : activeRows.length === 0
                    ? `<tr><td colspan="10" style="text-align:center;padding:34px;color:var(--muted)">沒有符合條件的學生資料。</td></tr>`
                    : activeRows.map(r => {
                        const wrongCount = Array.isArray(r.wrong_items) ? r.wrong_items.length : 0;
                        const isDone = r.status === "submitted";
                        return `
                          <tr>
                            <td>${esc(r.sort_order)}</td>
                            <td style="font-family:ui-monospace,Consolas,monospace;font-weight:700">${esc(r.student_number)}</td>
                            <td><strong>${esc(r.student_name)}</strong>${r.is_transfer ? ` <span class="badge neutral" style="font-size:0.7rem">隨班</span>` : ""}</td>
                            <td>${statusBadge(r.status)}</td>
                            <td>${isDone ? `<strong style="font-size:1.05rem;color:${r.score >= 60 ? "var(--green)" : "var(--red)"}">${esc(r.score)} 分</strong>` : "—"}</td>
                            <td>${isDone ? `${esc(r.correct_count)} / ${esc(r.total_count)}` : "—"}</td>
                            <td class="wrong-preview">
                              ${isDone
                                ? (wrongCount === 0
                                    ? `<span style="color:var(--green);font-weight:700">全對</span>`
                                    : `<button type="button" class="btn secondary sm" data-wrong="${esc(r.student_number)}">檢視 ${wrongCount} 題錯題</button>
                                       <div style="margin-top:4px;font-size:0.78rem;color:var(--muted)">${esc(summarizeWrongShort(r.wrong_items))}</div>`)
                                : "—"}
                            </td>
                            <td style="white-space:nowrap;font-size:0.84rem">${esc(formatDateTime(r.started_at) || "—")}</td>
                            <td style="white-space:nowrap;font-size:0.84rem">${esc(formatDateTime(r.submitted_at) || "—")}</td>
                            <td>
                              ${r.status !== "not_started"
                                ? `<button type="button" class="btn outline sm" data-reset="${esc(r.student_number)}">重設</button>`
                                : `<span style="color:#94a3b8;font-size:0.8rem">—</span>`}
                            </td>
                          </tr>
                        `;
                      }).join("")
                }
              </tbody>
            </table>
          </div>

          <div style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:0.82rem;color:var(--muted)">
            <span>最後更新：${esc(formatDateTime(state.generatedAt) || "—")}</span>
            <span>匯出的 Excel 檔將自動建立「流通國貿」與「時尚」兩個獨立工作表，含每位同學成績與完整錯題明細。</span>
          </div>
        </section>
      </main>
    `;

    bindDashboardEvents();
  }

  function bindDashboardEvents() {
    document.getElementById("refreshBtn").onclick = loadReport;
    document.getElementById("exportExcelBtn").onclick = exportExcel;
    document.getElementById("logoutBtn").onclick = async () => {
      await client.auth.signOut();
      state.user = null;
      state.rows = [];
      renderLogin();
    };

    document.querySelectorAll("[data-tab]").forEach(btn => {
      btn.onclick = () => {
        state.activeTab = btn.dataset.tab;
        renderDashboard();
      };
    });

    const searchInput = document.getElementById("searchInput");
    if (searchInput) {
      searchInput.oninput = () => {
        state.search = searchInput.value;
        renderDashboard();
        const fresh = document.getElementById("searchInput");
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(fresh.value.length, fresh.value.length);
        }
      };
    }

    const statusSelect = document.getElementById("statusSelect");
    if (statusSelect) {
      statusSelect.onchange = () => {
        state.statusFilter = statusSelect.value;
        renderDashboard();
      };
    }

    document.querySelectorAll("[data-wrong]").forEach(btn => {
      btn.onclick = () => {
        const row = state.rows.find(r => r.student_number === btn.dataset.wrong);
        if (row) showWrongModal(row);
      };
    });

    document.querySelectorAll("[data-reset]").forEach(btn => {
      btn.onclick = () => {
        const row = state.rows.find(r => r.student_number === btn.dataset.reset);
        if (row) confirmResetStudent(row);
      };
    });
  }

  // ==================== Bootstrap ====================
  async function init() {
    if (!client) return renderLogin("Supabase 元件載入失敗，請確認網路連線。");
    const { data } = await client.auth.getSession();
    const user = data?.session?.user;
    if (user && !user.is_anonymous && (await verifyTeacher(user.id))) {
      state.user = user;
      await loadReport();
    } else {
      renderLogin();
    }
  }

  init().catch(() => renderLogin());
})();
