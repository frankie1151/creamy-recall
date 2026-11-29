"use strict";

(() => {
  if (window.CreamyRepairV4) return;

  const sid = value => String(value ?? "");
  const grades = new Set([
    "forgot", "okay", "remembered", "mastered"
  ]);

  function ledger(state = appState) {
    state.deletedRecordsV4 ||= {
      notes: {},
      decks: {}
    };

    state.deletedRecordsV4.notes ||= {};
    state.deletedRecordsV4.decks ||= {};

    // 保護 Uncategorized。
    delete state.deletedRecordsV4.decks.uncategorized;

    return state.deletedRecordsV4;
  }

  function mergeDeleted(incoming) {
    if (!incoming || typeof incoming !== "object") return;

    const target = ledger();

    for (const type of ["notes", "decks"]) {
      for (const [key, value] of Object.entries(incoming[type] || {})) {
        if (!key || (type === "decks" && key === "uncategorized")) {
          continue;
        }

        const timestamp = Number(value);
        if (!Number.isFinite(timestamp) || timestamp <= 0) continue;

        target[type][key] = Math.max(
          Number(target[type][key] || 0),
          timestamp
        );
      }
    }
  }

  function ensureFallbackDeck() {
    if (appState.decks.some(deck =>
      sid(deck.id) === "uncategorized"
    )) return;

    appState.decks.unshift({
      id: "uncategorized",
      name: "Uncategorized",
      color: "#eeeeee",
      protected: true,
      createdAt: Date.now()
    });
  }

  function enforceDeleted() {
    const deleted = ledger();

    appState.notes = appState.notes.filter(note =>
      !Object.hasOwn(deleted.notes, sid(note.id))
    );

    appState.decks = appState.decks.filter(deck =>
      !Object.hasOwn(deleted.decks, sid(deck.id))
    );

    ensureFallbackDeck();

    const fallback = appState.decks.find(deck =>
      sid(deck.id) === "uncategorized"
    );

    for (const note of appState.notes) {
      if (Object.hasOwn(deleted.decks, sid(note.deckId))) {
        note.deckId = fallback.id;
        note.subject = fallback.name;
        note.updatedAt = todayStr();
        note._mts = Date.now();
      }
    }

    if (Object.hasOwn(deleted.decks, sid(currentDeckWall))) {
      currentDeckWall = "";
      if (els.filterDeck) els.filterDeck.value = "";
    }

    if (Array.isArray(appState.settings.deckOrder)) {
      appState.settings.deckOrder =
        appState.settings.deckOrder.filter(deckId =>
          !Object.hasOwn(deleted.decks, sid(deckId))
        );
    }

    // 學習佇列不得保留已刪除卡片的舊物件。
    if (studyState?.active) {
      const currentId = sid(
        studyState.notes[studyState.index]?.id
      );

      const canonical = new Map(
        appState.notes.map(note => [sid(note.id), note])
      );

      studyState.notes = studyState.notes
        .map(note => canonical.get(sid(note.id)))
        .filter(Boolean);

      const index = studyState.notes.findIndex(note =>
        sid(note.id) === currentId
      );

      studyState.index = index >= 0
        ? index
        : Math.max(
            0,
            Math.min(
              studyState.index,
              studyState.notes.length - 1
            )
          );
    }
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
      return false;
    }

    const parsed = new Date(`${value}T12:00:00`);

    return Number.isFinite(parsed.getTime()) &&
      formatDateLocal(parsed) === value;
  }

  function rememberHistory() {
    appState.progress ||= {};
    appState.progress.dailyLearningV3 ||= {};

    const days = appState.progress.dailyLearningV3;

    for (const note of appState.notes) {
      for (const event of note.reviewHistory || []) {
        if (!validDate(event?.date)) continue;

        const field = grades.has(event.action)
          ? "gradedIds"
          : event.action === "manual-reviewed"
            ? "manualIds"
            : "";

        if (!field) continue;

        days[event.date] ||= {
          gradedIds: [],
          manualIds: []
        };

        const bucket = days[event.date];

        bucket[field] = [...new Set([
          ...(bucket[field] || []).map(sid),
          sid(note.id)
        ])];
      }
    }
  }

  function mergeLearning(incomingDays) {
    appState.progress ||= {};
    appState.progress.dailyLearningV3 ||= {};

    const days = appState.progress.dailyLearningV3;

    for (const [date, incoming] of Object.entries(incomingDays || {})) {
      if (!validDate(date) || !incoming) continue;

      days[date] ||= {
        gradedIds: [],
        manualIds: []
      };

      for (const field of ["gradedIds", "manualIds"]) {
        days[date][field] = [...new Set([
          ...(days[date][field] || []).map(sid),
          ...(Array.isArray(incoming[field])
            ? incoming[field].map(sid)
            : [])
        ])];
      }
    }
  }

  function daily(date) {
    const bucket =
      appState.progress?.dailyLearningV3?.[date];

    const graded = new Set(
      (bucket?.gradedIds || []).map(sid)
    );

    const manual = new Set(
      (bucket?.manualIds || []).map(sid)
    );

    const all = new Set([...graded, ...manual]);

    const coverage =
      appState.progress?.learningCoverageStartV3;

    return {
      learned: all.size,
      graded: graded.size,
      manual: manual.size,
      known: !!bucket || (
        validDate(coverage) &&
        date >= coverage &&
        date <= todayStr()
      )
    };
  }

  async function persistDeletion(message) {
    requestSave(message);

    // 不只等待 450ms 防抖；立即嘗試保存。
    await saveStateNow(appState, message);
  }

  window.deleteNote = deleteNote = async function (noteId) {
    const key = sid(noteId);

    const note = appState.notes.find(item =>
      sid(item.id) === key
    );

    if (!note) return;

    if (!window.confirm(
      `確定要刪除這張卡片嗎？\n\n${
        getPlainPreviewFromHtml(note.questionHtml, 40)
      }`
    )) return;

    rememberHistory();

    ledger().notes[key] = Date.now();
    enforceDeleted();

    closeModal();

    await persistDeletion("卡片刪除紀錄已儲存");
    await renderAll();

    showToast(
      "卡片已刪除",
      "刪除紀錄會隨雲端同步；過去學習紀錄保留。",
      "warn"
    );
  };

  window.deleteDeck = deleteDeck = async function (deckId) {
    const key = sid(deckId);

    const deck = appState.decks.find(item =>
      sid(item.id) === key
    );

    if (!deck) return;

    if (deck.protected || key === "uncategorized") {
      showToast("這個 Deck 不能刪除", "", "warn");
      return;
    }

    if (!window.confirm(
      `確定要刪除 Deck「${deck.name}」嗎？\n` +
      "卡片不會刪除，會移到 Uncategorized。"
    )) return;

    ledger().decks[key] = Date.now();
    enforceDeleted();

    await persistDeletion("Deck 刪除紀錄已儲存");
    await renderAll();

    showToast(
      "Deck 已刪除",
      "卡片已移到 Uncategorized。",
      "warn"
    );
  };

  // 首頁沿用原本其他統計，只統一今日完成張數。
  const baseRenderStats = renderStats;

  window.renderStats = renderStats = function () {
    rememberHistory();
    baseRenderStats();

    els.statDoneToday.textContent =
      daily(todayStr()).learned;
  };

  const baseSelectedTasks = renderSelectedDateTasks;

  window.renderSelectedDateTasks =
    renderSelectedDateTasks =
    function () {
      rememberHistory();
      baseSelectedTasks();

      const info = daily(selectedCalendarDate);
      const future = selectedCalendarDate > todayStr();

      const first = els.selectedDateTasks.querySelector(
        ".cr-calendar-summary > div:first-child"
      );

      if (first) {
        first.querySelector("span").textContent =
          "已複習不同卡片";

        first.querySelector("strong").textContent =
          future
            ? "尚未發生"
            : info.known
              ? `${info.learned} 張`
              : "無可靠紀錄";
      }

      const explanation = els.selectedDateTasks.querySelector(
        ".cr-calendar-note"
      );

      if (explanation) {
        explanation.textContent =
          "已複習包含「忘了、普通、記住了、已熟記」及手動標記，" +
          "同一張卡同一天只計一次；手動標記數是其中一項，不能另加一次。" +
          "純翻面、編輯、朗讀及稍後再看不計。" +
          "新增數按現存卡片建立日期計算。" +
          "排程按目前卡片的下次複習日期顯示，並非過去排程快照。";
      }
    };

  window.renderCalendar = renderCalendar = function () {
    rememberHistory();

    const year = currentCalendarDate.getFullYear();
    const month = currentCalendarDate.getMonth();
    const today = todayStr();

    els.calendarTitle.textContent =
      new Date(year, month, 1).toLocaleDateString(
        "zh-TW",
        { year: "numeric", month: "long" }
      );

    els.calendarWeekdays.innerHTML =
      ["日", "一", "二", "三", "四", "五", "六"]
        .map(day => `<div class="weekday">${day}</div>`)
        .join("");

    if (!document.getElementById("ccCalendarLegend")) {
      const legend = document.createElement("div");

      legend.id = "ccCalendarLegend";
      legend.className = "cc-calendar-legend";
      legend.innerHTML = `
        <span class="cc-tag cc-learn">🌱 已複習</span>
        <span class="cc-tag cc-added">🌷 新增</span>
        <span class="cc-tag cc-due">📖 排程</span>
      `;

      els.calendarWeekdays.before(legend);
    }

    const first = new Date(year, month, 1);

    const start = new Date(
      year,
      month,
      1 - first.getDay()
    );

    // 一次索引，避免每一格都重複掃描全部卡片。
    const addedByDate = new Map();
    const scheduledByDate = new Map();

    let overdue = 0;

    for (const note of appState.notes) {
      const created = note.createdAt;

      if (validDate(created)) {
        addedByDate.set(
          created,
          (addedByDate.get(created) || 0) + 1
        );
      }

      if (
        note.mastered ||
        !validDate(note.nextReviewDate) ||
        note.lastCompletedDate === today
      ) continue;

      scheduledByDate.set(
        note.nextReviewDate,
        (scheduledByDate.get(note.nextReviewDate) || 0) + 1
      );

      if (note.nextReviewDate < today) overdue += 1;
    }

    const tag = (type, icon, label, count) =>
      `<span class="cc-tag cc-${type}">
        <span aria-hidden="true">${icon}</span>
        <span class="cc-tag-text">${label}</span>
        <b>${count}</b>
      </span>`;

    els.calendarGrid.innerHTML =
      Array.from({ length: 42 }, (_, index) => {
        const date = new Date(
          start.getFullYear(),
          start.getMonth(),
          start.getDate() + index
        );

        const value = formatDateLocal(date);
        const info = daily(value);
        const added = addedByDate.get(value) || 0;
        const future = value > today;

        // 今天納入逾期；未來只顯示目前已排到該日的卡。
        // 不用目前狀態倒推過去的待複習數。
        const scheduled = value < today
          ? 0
          : (scheduledByDate.get(value) || 0) +
            (value === today ? overdue : 0);

        const classes = [
          "calendar-day",
          "cc-calendar-day",
          date.getMonth() !== month ? "muted" : "",
          value === today ? "today" : "",
          value === selectedCalendarDate ? "selected" : "",
          info.learned > 0 ? "cc-has-learning" : ""
        ].filter(Boolean).join(" ");

        const description = [
          value,
          future
            ? "未來日期"
            : info.known
              ? `已複習 ${info.learned} 張`
              : "沒有可靠學習紀錄",
          `現存卡片新增 ${added} 張`,
          value >= today ? `目前排程 ${scheduled} 張` : ""
        ].filter(Boolean).join("，");

        return `
          <button type="button"
            class="${classes}"
            aria-label="${escapeAttr(description)}"
            ${value === today ? 'aria-current="date"' : ""}
            aria-pressed="${value === selectedCalendarDate}"
            onclick="selectCalendarDate(
              '${value}',
              ${date.getMonth()},
              ${date.getFullYear()}
            )"
          >
            <span class="cc-day-head">
              <strong class="cc-day-number">${date.getDate()}</strong>
              ${value === today
                ? '<small class="cc-today-label">今天</small>'
                : ""}
            </span>

            <span class="cc-day-tags">
              ${!future && info.learned > 0
                ? tag("learn", "🌱", "已複習", info.learned)
                : ""}

              ${added > 0
                ? tag("added", "🌷", "新增", added)
                : ""}

              ${scheduled > 0
                ? tag("due", "📖", value === today ? "待複習" : "排程", scheduled)
                : ""}
            </span>
          </button>
        `;
      }).join("");

    renderSelectedDateTasks();
  };

  window.CreamyRepairV4 = {
    ledger,
    mergeDeleted,
    enforceDeleted,
    rememberHistory,
    mergeLearning,
    daily
  };

  creamyFinalWhenReady(() => {
    ledger();
    enforceDeleted();
    rememberHistory();

    requestSave("修正版學習索引已保存");
    renderAll();
  });
})();
