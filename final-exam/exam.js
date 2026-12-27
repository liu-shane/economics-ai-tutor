(function () {
  "use strict";

  const EXAM_CODE = "115-1-final";
  const EXAM_TITLE = "115-1 經濟學期末考線上測驗";
  const LETTERS = ["A", "B", "C", "D"];
  const CLASSES = [
    { code: "logistics_trade", name: "流通與國貿", desc: "流通與國貿班級" },
    { code: "fashion", name: "時尚", desc: "時尚班級" }
  ];

  const cfg = window.ECON_SUPABASE;
  const sdk = window.supabase;
  const client = cfg && sdk
    ? sdk.createClient(cfg.url, cfg.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false }
      })
    : null;

  const app = document.getElementById("app");
  const modalBackdrop = document.getElementById("modalBackdrop");
  const modalTitle = document.getElementById("modalTitle");
  const modalBody = document.getElementById("modalBody");
  const modalActions = document.getElementById("modalActions");

  const state = {
    view: "entry", // entry | exam | result
    selectedClass: "",
    studentId: "",
    lookupResult: null,
    lookupLoading: false,
    exam: null, // { attempt_id, class_code, class_name, student_number, student_name, expires_at, questions, ... }
    answers: {}, // { "1": 0..3, ... }
    currentIndex: 0,
    timerId: null,
    serverOffsetMs: 0,
    submitting: false,
    syncStatus: "尚未更動",
    saveTimer: null,
    result: null
  };

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  function tokenKey(sid) {
    return `econFinalExamToken:${EXAM_CODE}:${String(sid || "").toUpperCase()}`;
  }

  function getOrCreateSessionToken(sid) {
    const key = tokenKey(sid);
    let token = localStorage.getItem(key);
    if (!token || token.length < 24) {
      const bytes = new Uint8Array(24);
      if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      token = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(key, token);
    }
    return token;
  }

  function getExistingSessionToken(sid) {
    return localStorage.getItem(tokenKey(sid)) || null;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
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

  function friendlyRpcError(err) {
    const msg = String(err?.message || err || "");
    if (msg.includes("EXAM_ALREADY_SUBMITTED")) {
      return "此學號已完成期末考並交卷，每人限考一次，無法重複進入。";
    }
    if (msg.includes("EXAM_IN_PROGRESS_LOCKED")) {
      return "此學號目前正在測驗中，為確保一人一次考試規則，其他人無法進入。";
    }
    if (msg.includes("STUDENT_NOT_FOUND")) {
      return "查無此班級與學號資料，請確認是否選錯班級或輸入有誤。";
    }
    if (msg.includes("INVALID_CLASS")) {
      return "請先選擇正確的班級。";
    }
    if (msg.includes("INVALID_STUDENT_NUMBER")) {
      return "學號格式不正確（須為 1 碼英文字母加 8 碼數字）。";
    }
    if (msg.includes("Could not find the function") || msg.includes("PGRST202")) {
      return "期末考雲端資料庫尚未初始化，請老師先於 Supabase 執行 015_final_exam_platform.sql。";
    }
    return `系統連線異常：${msg || "請稍後再試"}`;
  }

  // ==================== Entry View ====================
  function renderEntry() {
    stopTimer();
    state.view = "entry";

    const lookup = state.lookupResult;
    let idBoxClass = "identity-box";
    let idBoxHtml = "";
    let actionDisabled = true;
    let actionLabel = "確認身分並開始考試";
    let actionClass = "primary";

    if (state.lookupLoading) {
      idBoxClass += " show";
      idBoxHtml = `<div class="identity-name-row"><span style="font-weight:800">正在核對學生名冊與作答狀態…</span></div>`;
    } else if (lookup) {
      idBoxClass += " show";
      if (!lookup.found) {
        idBoxClass += " err";
        idBoxHtml = `
          <div class="identity-name-row">
            <span class="badge err">查無身分</span>
          </div>
          <p class="identity-msg">${esc(lookup.message)}</p>
        `;
      } else if (lookup.can_start) {
        idBoxClass += " ok";
        actionDisabled = false;
        actionLabel = "確認姓名無誤，開始期末考（計時 50 分鐘）";
        idBoxHtml = `
          <div class="identity-name-row">
            <div>
              <div style="font-size:0.8rem;color:#166534;font-weight:800">${esc(lookup.class_name)} · ${esc(lookup.student_number)}</div>
              <div class="identity-name">${esc(lookup.student_name)}</div>
            </div>
            <span class="badge ok">✓ 核對成功・可進入測驗</span>
          </div>
          <p class="identity-msg">${esc(lookup.message)}</p>
        `;
      } else if (lookup.can_resume) {
        idBoxClass += " warn";
        actionDisabled = false;
        actionLabel = `繼續原試卷作答（剩餘 ${formatTime(lookup.remaining_seconds || 0)}）`;
        actionClass = "amber";
        idBoxHtml = `
          <div class="identity-name-row">
            <div>
              <div style="font-size:0.8rem;color:#9a3412;font-weight:800">${esc(lookup.class_name)} · ${esc(lookup.student_number)}</div>
              <div class="identity-name">${esc(lookup.student_name)}</div>
            </div>
            <span class="badge warn">進行中・可續考</span>
          </div>
          <p class="identity-msg">${esc(lookup.message)}</p>
        `;
      } else if (lookup.status === "submitted") {
        idBoxClass += " err";
        actionLabel = "此學號已完成交卷（已鎖定）";
        idBoxHtml = `
          <div class="identity-name-row">
            <div>
              <div style="font-size:0.8rem;color:#991b1b;font-weight:800">${esc(lookup.class_name)} · ${esc(lookup.student_number)}</div>
              <div class="identity-name">${esc(lookup.student_name)}</div>
            </div>
            <span class="badge err">已交卷・禁止重複進入</span>
          </div>
          <p class="identity-msg">${esc(lookup.message)}（交卷時間：${esc(formatDateTime(lookup.submitted_at))}）</p>
        `;
      } else {
        idBoxClass += " err";
        actionLabel = "此學號正在測驗中（已鎖定）";
        idBoxHtml = `
          <div class="identity-name-row">
            <div>
              <div style="font-size:0.8rem;color:#991b1b;font-weight:800">${esc(lookup.class_name)} · ${esc(lookup.student_number)}</div>
              <div class="identity-name">${esc(lookup.student_name)}</div>
            </div>
            <span class="badge err">測驗中・禁止重複進入</span>
          </div>
          <p class="identity-msg">${esc(lookup.message)}</p>
        `;
      }
    }

    app.innerHTML = `
      <main class="entry-shell">
        <section class="entry-grid">
          <div class="entry-hero">
            <div class="brand">
              <span class="brand-icon">經</span>
              <span>115-1 經濟學期末考測驗平台</span>
            </div>
            <h1>經濟學期末考<br><span>線上正式測驗</span></h1>
            <p class="lead entry-lead">請先選擇所屬班級並輸入學號，系統將自動顯示姓名供核對。按下確認開始後立即計時 50 分鐘，每人限考一次。</p>
            <div class="rule-grid">
              <div class="rule-box">
                <strong>25 題選擇題</strong>
                <small>CH03～CH05 隨機命題，選項亦採隨機排列</small>
              </div>
              <div class="rule-box">
                <strong>限時 50 分鐘</strong>
                <small>進入後右上方倒數計時，時間到自動交卷</small>
              </div>
              <div class="rule-box">
                <strong>每人限考一次</strong>
                <small>測驗中與交卷後即鎖定學號，禁止他人進入</small>
              </div>
              <div class="rule-box">
                <strong>交卷即時看成績</strong>
                <small>立即顯示成績與錯題明細，並回傳教師後台</small>
              </div>
            </div>
          </div>

          <div class="card entry-card">
            <h2>考生身分驗證</h2>
            <p class="sub">步驟 1：選擇班級 → 步驟 2：輸入學號 → 步驟 3：核對姓名開始作答</p>

            <label class="field-label">1. 請選擇班級</label>
            <div class="class-picker" id="classPicker">
              ${CLASSES.map(c => `
                <button type="button" class="class-btn ${state.selectedClass === c.code ? "selected" : ""}" data-class="${c.code}">
                  ${esc(c.name)}
                  <small>${esc(c.desc)}</small>
                </button>
              `).join("")}
            </div>

            <label class="field-label" for="studentIdInput">2. 請輸入學號</label>
            <div class="sid-row">
              <input
                id="studentIdInput"
                class="control"
                type="text"
                inputmode="text"
                autocapitalize="characters"
                autocomplete="off"
                spellcheck="false"
                maxlength="9"
                placeholder="例如：D11513116"
                value="${esc(state.studentId)}"
              >
              <button type="button" class="btn secondary" id="lookupBtn">查詢姓名</button>
            </div>
            <small class="helper-text">輸入完整 9 碼學號（1 碼英文＋8 碼數字）後將自動帶出姓名。</small>

            <div id="identityBox" class="${idBoxClass}">${idBoxHtml}</div>
            <div id="entryError"></div>

            <button type="button" id="startExamBtn" class="btn ${actionClass} full" ${actionDisabled ? "disabled" : ""}>
              ${esc(actionLabel)}
            </button>

            <div class="entry-footer">
              <span>範圍：CH03 效用、CH04 彈性、CH05 生產與成本</span>
              <a href="./teacher.html">教師後台登入 →</a>
            </div>
          </div>
        </section>
      </main>
    `;

    bindEntryEvents();
  }

  let lookupSeq = 0;

  async function runLookup() {
    const sid = state.studentId.normalize("NFKC").trim().toUpperCase();
    state.studentId = sid;

    if (!state.selectedClass) {
      state.lookupResult = { found: false, message: "請先點選上方班級（流通與國貿／時尚）。" };
      renderEntry();
      return;
    }
    if (!/^[A-Z][0-9]{8}$/.test(sid)) {
      state.lookupResult = { found: false, message: "學號格式須為 1 碼英文字母加 8 碼數字（例如 D11513116）。" };
      renderEntry();
      return;
    }
    if (!client) {
      state.lookupResult = { found: false, message: "Supabase 連線模組載入失敗，請重新整理頁面。" };
      renderEntry();
      return;
    }

    const mySeq = ++lookupSeq;
    state.lookupLoading = true;
    renderEntry();

    try {
      const existingToken = getExistingSessionToken(sid);
      const { data, error } = await client.rpc("lookup_final_exam_student", {
        p_class_code: state.selectedClass,
        p_student_number: sid,
        p_session_token: existingToken,
        p_exam_code: EXAM_CODE
      });
      if (mySeq !== lookupSeq) return;
      state.lookupLoading = false;
      if (error) {
        state.lookupResult = { found: false, message: friendlyRpcError(error) };
      } else {
        state.lookupResult = data;
      }
      renderEntry();
    } catch (err) {
      if (mySeq !== lookupSeq) return;
      state.lookupLoading = false;
      state.lookupResult = { found: false, message: friendlyRpcError(err) };
      renderEntry();
    }
  }

  function bindEntryEvents() {
    document.querySelectorAll("[data-class]").forEach(btn => {
      btn.onclick = () => {
        state.selectedClass = btn.dataset.class;
        state.lookupResult = null;
        renderEntry();
        const input = document.getElementById("studentIdInput");
        if (input) input.focus();
        if (/^[A-Z][0-9]{8}$/.test(state.studentId)) {
          runLookup();
        }
      };
    });

    const input = document.getElementById("studentIdInput");
    if (input) {
      input.addEventListener("input", () => {
        const clean = input.value.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 9);
        if (input.value !== clean) input.value = clean;
        state.studentId = clean;
        if (clean.length === 9 && state.selectedClass) {
          runLookup();
        } else if (state.lookupResult) {
          state.lookupResult = null;
          const box = document.getElementById("identityBox");
          const btn = document.getElementById("startExamBtn");
          if (box) box.className = "identity-box";
          if (btn) {
            btn.disabled = true;
            btn.textContent = "確認身分並開始考試";
          }
        }
      });

      input.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          runLookup();
        }
      });
    }

    const lookupBtn = document.getElementById("lookupBtn");
    if (lookupBtn) lookupBtn.onclick = () => runLookup();

    const startBtn = document.getElementById("startExamBtn");
    if (startBtn) {
      startBtn.onclick = () => {
        if (!state.lookupResult || (!state.lookupResult.can_start && !state.lookupResult.can_resume)) return;
        const info = state.lookupResult;
        if (info.can_resume) {
          beginExam();
          return;
        }
        openModal(
          "確認開始期末考",
          `
            <p style="margin:0 0 10px">請再次確認您的身分資訊：</p>
            <div style="background:#f8fafc;border:1px solid #dbe5eb;border-radius:12px;padding:12px 14px;margin-bottom:12px">
              <div><strong>班級：</strong>${esc(info.class_name)}</div>
              <div><strong>學號：</strong>${esc(info.student_number)}</div>
              <div><strong>姓名：</strong>${esc(info.student_name)}</div>
            </div>
            <p style="margin:0;color:#991b1b;font-weight:700;font-size:0.92rem">
              按下「立即開始作答」後將鎖定本學號並開始 50 分鐘倒數計時。每人限考一次，其他裝置或他人將無法重複進入。
            </p>
          `,
          [
            { label: "再確認一下", variant: "ghost" },
            { label: "立即開始作答", variant: "primary", onClick: beginExam }
          ]
        );
      };
    }
  }

  async function beginExam() {
    const startBtn = document.getElementById("startExamBtn");
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.textContent = "正在派發個人專屬試卷…";
    }
    const errHost = document.getElementById("entryError");
    if (errHost) errHost.innerHTML = "";

    try {
      const token = getOrCreateSessionToken(state.studentId);
      const beforeMs = Date.now();
      const { data, error } = await client.rpc("start_final_exam", {
        p_class_code: state.selectedClass,
        p_student_number: state.studentId,
        p_session_token: token,
        p_exam_code: EXAM_CODE
      });
      if (error) throw error;

      // Synchronize timer with server remaining_seconds to prevent client clock skew
      const expiresMs = new Date(data.expires_at).getTime();
      const nowEstMs = beforeMs + Math.round((Date.now() - beforeMs) / 2);
      const expectedExpiresFromRemaining = nowEstMs + (Number(data.remaining_seconds) || 0) * 1000;
      state.serverOffsetMs = expiresMs - expectedExpiresFromRemaining;

      state.exam = data;
      state.answers = {};
      if (data.draft_answers && typeof data.draft_answers === "object") {
        Object.entries(data.draft_answers).forEach(([k, v]) => {
          const n = Number(v);
          if (Number.isInteger(n) && n >= 0 && n <= 3) {
            state.answers[String(k)] = n;
          }
        });
      }
      state.currentIndex = 0;
      state.submitting = false;
      state.syncStatus = data.resumed ? "已還原先前作答進度" : "試卷已派發・即時雲端備份中";

      renderExam();
      startTimer();
    } catch (err) {
      const msg = friendlyRpcError(err);
      if (errHost) {
        errHost.innerHTML = `<div class="alert-banner err">${esc(msg)}</div>`;
      }
      await runLookup();
    }
  }

  // ==================== Exam View ====================
  function getRemainingSeconds() {
    if (!state.exam) return 0;
    const expiresMs = new Date(state.exam.expires_at).getTime();
    const serverNowMs = Date.now() + state.serverOffsetMs;
    return Math.max(0, Math.ceil((expiresMs - serverNowMs) / 1000));
  }

  function startTimer() {
    stopTimer();
    updateTimerDisplay();
    state.timerId = setInterval(() => {
      const rem = updateTimerDisplay();
      if (rem <= 0 && !state.submitting) {
        stopTimer();
        submitExam("timeout_auto");
      }
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
  }

  function updateTimerDisplay() {
    const rem = getRemainingSeconds();
    const el = document.getElementById("timerValue");
    const pill = document.getElementById("timerPill");
    if (el) el.textContent = formatTime(rem);
    if (pill) {
      pill.classList.remove("warning", "danger");
      if (rem <= 300) pill.classList.add("danger");
      else if (rem <= 600) pill.classList.add("warning");
    }
    return rem;
  }

  function answeredCount() {
    return Object.keys(state.answers).length;
  }

  function renderExam() {
    state.view = "exam";
    const exam = state.exam;
    const total = exam.questions.length;
    const q = exam.questions[state.currentIndex];
    const currentAnswer = state.answers[String(q.display_no)];
    const done = answeredCount();
    const rem = getRemainingSeconds();
    const timerCls = rem <= 300 ? "danger" : rem <= 600 ? "warning" : "";

    app.innerHTML = `
      <header class="exam-topbar">
        <div class="exam-student-info">
          <div class="exam-student-title">${esc(EXAM_TITLE)}</div>
          <div class="exam-student-meta">
            <span>班級：${esc(exam.class_name)}</span>
            <span>學號：${esc(exam.student_number)}</span>
            <span>姓名：${esc(exam.student_name)}</span>
            <span>進度：${done} / ${total} 題</span>
          </div>
        </div>
        <div id="timerPill" class="timer-pill ${timerCls}" aria-live="polite">
          <div>
            <span class="timer-label">剩餘作答時間</span>
            <span id="timerValue" class="timer-value">${formatTime(rem)}</span>
          </div>
        </div>
      </header>

      <main class="exam-main">
        <section class="card question-card">
          <div class="q-header">
            <span class="q-index">第 ${q.display_no} 題 ／ 共 ${total} 題</span>
            <span class="badge info">${esc(q.chapter)} · ${esc(q.chapter_name)}</span>
          </div>
          <div class="q-progress">
            <span style="width:${Math.round((done / total) * 100)}%"></span>
          </div>
          <h2 class="q-stem">${esc(q.question_text)}</h2>

          <div class="options-list" id="optionsList">
            ${q.choices.map((choiceText, idx) => `
              <button
                type="button"
                class="option-btn ${currentAnswer === idx ? "selected" : ""}"
                data-choice="${idx}"
              >
                <span class="option-letter">${LETTERS[idx]}</span>
                <span>${esc(choiceText)}</span>
              </button>
            `).join("")}
          </div>

          <div class="q-nav-actions">
            <button type="button" class="btn ghost" id="prevBtn" ${state.currentIndex === 0 ? "disabled" : ""}>
              ← 上一題
            </button>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              ${state.currentIndex < total - 1
                ? `<button type="button" class="btn primary" id="nextBtn">下一題 →</button>`
                : `<button type="button" class="btn primary" id="finishBtn">檢查並送出交卷 ✓</button>`
              }
            </div>
          </div>
        </section>

        <aside class="card nav-panel">
          <h3>題號總覽</h3>
          <p class="nav-sub">已作答 <strong>${done}</strong> / ${total} 題（每題 4 分）</p>
          <div class="q-grid">
            ${exam.questions.map((item, idx) => {
              const isCur = idx === state.currentIndex;
              const isAns = state.answers[String(item.display_no)] !== undefined;
              return `
                <button
                  type="button"
                  class="q-dot ${isAns ? "answered" : ""} ${isCur ? "current" : ""}"
                  data-jump="${idx}"
                  title="第 ${item.display_no} 題${isAns ? "（已作答）" : "（未作答）"}"
                >${item.display_no}</button>
              `;
            }).join("")}
          </div>

          <div class="nav-legend">
            <span><i class="legend-dot" style="background:var(--navy)"></i>目前題目</span>
            <span><i class="legend-dot" style="background:#dff8f4;border:1px solid var(--teal)"></i>已作答</span>
            <span><i class="legend-dot" style="background:#f8fafc;border:1px solid var(--line)"></i>未作答</span>
          </div>

          <button type="button" id="sidebarSubmitBtn" class="btn primary full" style="margin-top:16px">
            送出試卷並查看成績
          </button>
          <div class="sync-note" id="syncNote">${esc(state.syncStatus)}</div>
        </aside>
      </main>
    `;

    bindExamEvents();
  }

  function scheduleSaveProgress() {
    state.syncStatus = "正在備份作答進度…";
    const note = document.getElementById("syncNote");
    if (note) note.textContent = state.syncStatus;

    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      if (!state.exam || state.view !== "exam") return;
      try {
        const token = getOrCreateSessionToken(state.exam.student_number);
        const { error } = await client.rpc("save_final_exam_progress", {
          p_attempt_id: state.exam.attempt_id,
          p_session_token: token,
          p_answers: state.answers
        });
        state.syncStatus = error ? "離線暫存中（送出時會一併上傳）" : "已自動備份至雲端";
      } catch {
        state.syncStatus = "離線暫存中（送出時會一併上傳）";
      }
      const el = document.getElementById("syncNote");
      if (el) el.textContent = state.syncStatus;
    }, 350);
  }

  function confirmSubmit() {
    if (!state.exam || state.submitting) return;
    const unanswered = state.exam.questions
      .filter(q => state.answers[String(q.display_no)] === undefined)
      .map(q => q.display_no);

    const warnHtml = unanswered.length
      ? `<div class="alert-banner err" style="margin-top:0;margin-bottom:12px">
           尚有 <strong>${unanswered.length}</strong> 題未作答：第 ${unanswered.join("、")} 題。
         </div>`
      : `<div class="alert-banner info" style="margin-top:0;margin-bottom:12px">
           您已完成全部 ${state.exam.questions.length} 題作答！
         </div>`;

    openModal(
      "確認送出期末考試卷？",
      `
        ${warnHtml}
        <p style="margin:0;color:#475569;font-size:0.94rem">
          按下「確定交卷」後，系統將立即計分、公布成績與錯題明細，並同步傳送至教師後台。交卷後本學號即鎖定，無法修改或重考。
        </p>
      `,
      [
        { label: "返回繼續檢查", variant: "ghost" },
        { label: "確定交卷", variant: unanswered.length ? "danger" : "primary", onClick: () => submitExam("manual") }
      ]
    );
  }

  async function submitExam(reason) {
    if (!state.exam || state.submitting) return;
    state.submitting = true;
    stopTimer();

    const submitBtn = document.getElementById("sidebarSubmitBtn");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = reason === "timeout_auto" ? "時間到，自動交卷計分中…" : "正在計分並上傳成績…";
    }

    try {
      const token = getOrCreateSessionToken(state.exam.student_number);
      const { data, error } = await client.rpc("submit_final_exam", {
        p_attempt_id: state.exam.attempt_id,
        p_session_token: token,
        p_answers: state.answers,
        p_submit_reason: reason
      });
      if (error) throw error;

      state.result = data;
      try {
        sessionStorage.setItem(`econFinalExamResult:${EXAM_CODE}`, JSON.stringify(data));
      } catch {}
      renderResult();
    } catch (err) {
      state.submitting = false;
      openModal(
        "交卷傳送遇到網路問題",
        `<p style="margin:0;color:#991b1b">${esc(friendlyRpcError(err))}</p>
         <p style="margin:8px 0 0;color:#475569">請確認網路連線後點擊「重新送出交卷」，您的作答內容仍保留在本頁。</p>`,
        [{ label: "重新送出交卷", variant: "primary", onClick: () => submitExam(reason) }]
      );
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "重新送出交卷";
      }
    }
  }

  function bindExamEvents() {
    const q = state.exam.questions[state.currentIndex];
    document.querySelectorAll("[data-choice]").forEach(btn => {
      btn.onclick = () => {
        state.answers[String(q.display_no)] = Number(btn.dataset.choice);
        renderExam();
        scheduleSaveProgress();
      };
    });

    document.querySelectorAll("[data-jump]").forEach(btn => {
      btn.onclick = () => {
        state.currentIndex = Number(btn.dataset.jump);
        renderExam();
        window.scrollTo({ top: 0, behavior: "smooth" });
      };
    });

    const prevBtn = document.getElementById("prevBtn");
    if (prevBtn) {
      prevBtn.onclick = () => {
        if (state.currentIndex > 0) {
          state.currentIndex--;
          renderExam();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      };
    }

    const nextBtn = document.getElementById("nextBtn");
    if (nextBtn) {
      nextBtn.onclick = () => {
        if (state.currentIndex < state.exam.questions.length - 1) {
          state.currentIndex++;
          renderExam();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      };
    }

    const finishBtn = document.getElementById("finishBtn");
    if (finishBtn) finishBtn.onclick = confirmSubmit;

    const sidebarSubmitBtn = document.getElementById("sidebarSubmitBtn");
    if (sidebarSubmitBtn) sidebarSubmitBtn.onclick = confirmSubmit;
  }

  // ==================== Result View ====================
  function renderResult() {
    stopTimer();
    state.view = "result";
    const r = state.result;
    const wrongItems = Array.isArray(r.wrong_items) ? r.wrong_items : [];
    const reasonLabel = r.submit_reason === "timeout_auto" ? "時間到自動交卷" : "手動交卷";

    app.innerHTML = `
      <main class="result-shell">
        <section class="result-hero">
          <div>
            <p class="result-kicker">115-1 經濟學期末考・成績公布</p>
            <h1>${esc(r.student_name)} 同學，測驗已完成</h1>
            <div class="result-meta-grid">
              <span class="result-chip">班級：${esc(r.class_name)}</span>
              <span class="result-chip">學號：${esc(r.student_number)}</span>
              <span class="result-chip">姓名：${esc(r.student_name)}</span>
              <span class="result-chip">交卷方式：${esc(reasonLabel)}</span>
            </div>
          </div>
          <div class="score-circle">
            <div class="score-num">${esc(r.score)}</div>
            <small>總分（滿分 100）</small>
          </div>
        </section>

        <section class="result-summary-bar">
          <div class="stat-card">
            <b>${esc(r.score)} 分</b>
            <small>本次成績</small>
          </div>
          <div class="stat-card">
            <b style="color:var(--green)">${esc(r.correct_count)} 題</b>
            <small>答對題數（共 ${esc(r.total_count)} 題）</small>
          </div>
          <div class="stat-card">
            <b style="color:var(--red)">${esc(r.wrong_count)} 題</b>
            <small>答錯／未作答題數</small>
          </div>
          <div class="stat-card">
            <b style="font-size:1rem;line-height:1.4">${esc(formatDateTime(r.submitted_at))}</b>
            <small>交卷完成時間</small>
          </div>
        </section>

        <section class="wrong-section">
          <h2>錯題檢視（共 ${wrongItems.length} 題）</h2>
          ${wrongItems.length === 0
            ? `<div class="card perfect-card">
                 <h3>🎉 恭喜滿分！</h3>
                 <p style="margin:0;color:#166534">25 題選擇題全數答對，沒有任何錯題。</p>
               </div>`
            : wrongItems.map(item => `
                <article class="card wrong-card">
                  <div class="wrong-card-head">
                    <strong>第 ${esc(item.display_no)} 題</strong>
                    <span class="badge neutral">${esc(item.chapter)} ${esc(item.chapter_name)} · ${esc(item.difficulty_label)}</span>
                  </div>
                  <p class="wrong-card-stem">${esc(item.question_text)}</p>
                  <div class="answer-compare">
                    <div class="ans-line yours">
                      <strong>您的作答：</strong>${item.student_choice_letter === "未作答" ? "未作答" : `(${esc(item.student_choice_letter)}) ${esc(item.student_choice_text)}`}
                    </div>
                    <div class="ans-line correct">
                      <strong>正確答案：</strong>(${esc(item.correct_choice_letter)}) ${esc(item.correct_choice_text)}
                    </div>
                  </div>
                </article>
              `).join("")
          }
        </section>

        <div class="alert-banner info" style="margin-top:20px">
          您的班級、學號、姓名、成績與錯題明細已安全傳送至教師後台。本學號已完成測驗並鎖定，請勿重複登入。
        </div>
        <div style="margin-top:16px;text-align:center">
          <button type="button" id="backToEntryBtn" class="btn ghost sm">返回首頁</button>
        </div>
      </main>
    `;
    const backBtn = document.getElementById("backToEntryBtn");
    if (backBtn) {
      backBtn.onclick = () => {
        try { sessionStorage.removeItem(`econFinalExamResult:${EXAM_CODE}`); } catch {}
        state.result = null;
        state.exam = null;
        state.lookupResult = null;
        state.studentId = "";
        renderEntry();
      };
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  window.addEventListener("beforeunload", e => {
    if (state.view === "exam" && !state.submitting) {
      e.preventDefault();
      e.returnValue = "測驗尚在進行中，確定要離開嗎？";
    }
  });

  // If the student just finished and refreshed on the result screen, keep showing their result card
  try {
    const cached = sessionStorage.getItem(`econFinalExamResult:${EXAM_CODE}`);
    if (cached) {
      state.result = JSON.parse(cached);
      renderResult();
      return;
    }
  } catch {}

  renderEntry();
})();
