"use strict";

/*
 * Creamy Recall：整合修改 v3
 *
 * 不更改資料庫名稱、不重置資料。
 * 每日隨機進度及每日學習索引存於 appState.progress，
 * 沿用現有 IndexedDB、備份及雲端同步入口。
 */
(() => {
  if (window.__recallUpgradeV3) return;
  window.__recallUpgradeV3 = true;

  const VALID_GRADES = new Set([
    "forgot", "okay", "remembered", "mastered"
  ]);

  const ui = {
    reviewDeck: "",
    recentId: "",
    signatures: new Map(),
    lastDay: "",
    viewerToken: 0,
    randomBusy: false,
    randomNotice: "",
    ready: false
  };

  const id = value => String(value ?? "");
  const byId = value => document.getElementById(value);
  const findNote = noteId =>
    appState?.notes?.find(note => id(note.id) === id(noteId));

  const dueNote = note =>
    !!note &&
    !note.mastered &&
    !!note.nextReviewDate &&
    note.nextReviewDate <= todayStr() &&
    note.lastCompletedDate !== todayStr();

  function validQuestion(note) {
    return !!note && (
      !!stripHtml(note.questionHtml || note.question || "").trim() ||
      /<img\b/i.test(note.questionHtml || "")
    );
  }

  function dateIsValid(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
    const date = new Date(`${value}T12:00:00`);
    return Number.isFinite(date.getTime()) &&
      formatDateLocal(date) === value;
  }

  function progressStore() {
    appState.progress ||= {};
    const progress = appState.progress;

    progress.dailyLearningV3 ||= {};
    progress.randomDaysV3 ||= {};

    /*
     * 此日期之前，沒有紀錄不代表肯定沒有學習。
     * 不利用舊的累計 reviewDates 捏造不同卡片數。
     */
    if (!dateIsValid(progress.learningCoverageStartV3)) {
      progress.learningCoverageStartV3 = todayStr();
    }

    return progress;
  }

  function dailyBucket(date) {
    const progress = progressStore();

    progress.dailyLearningV3[date] ||= {
      gradedIds: [],
      manualIds: []
    };

    const bucket = progress.dailyLearningV3[date];
    bucket.gradedIds ||= [];
    bucket.manualIds ||= [];

    return bucket;
  }

  function rememberDailyEvent(noteId, action, date) {
    if (!dateIsValid(date) || !noteId) return;

    const bucket = dailyBucket(date);
    const key = VALID_GRADES.has(action)
      ? "gradedIds"
      : action === "manual-reviewed"
        ? "manualIds"
        : "";

    if (!key) return;

    bucket[key] = [...new Set([
      ...bucket[key].map(id),
      id(noteId)
    ])];
  }

  function importReliableHistory() {
    progressStore();

    appState.notes.forEach(note => {
      (note.reviewHistory || []).forEach(event => {
        if (
          event &&
          dateIsValid(event.date) &&
          (
            VALID_GRADES.has(event.action) ||
            event.action === "manual-reviewed"
          )
        ) {
          rememberDailyEvent(note.id, event.action, event.date);
        }
      });
    });
  }

  function dailyInfo(date) {
    const progress = progressStore();
    const bucket = progress.dailyLearningV3[date];

    const graded = new Set((bucket?.gradedIds || []).map(id));
    const manual = new Set((bucket?.manualIds || []).map(id));

    const known =
      !!bucket ||
      (
        date >= progress.learningCoverageStartV3 &&
        date <= todayStr()
      );

    return {
      known,
      learned: graded.size,
      manual: manual.size,
      /*
       * 手動標記不冒充評分，但保留原產品的
       * 「有進行學習／連續學習」語義。
       */
      activity: graded.size > 0 || manual.size > 0
    };
  }

  function streakAt(date) {
    const current = dailyInfo(date);

    if (!current.known) return null;
    if (!current.activity) return 0;

    let cursor = date;
    let count = 0;

    /*
     * 遇到不確定的歷史便停止。
     * 回傳下限，而不是捏造完整連續日數。
     */
    while (count < 50000) {
      const info = dailyInfo(cursor);

      if (!info.known) {
        return { count, lowerBound: true };
      }

      if (!info.activity) break;

      count += 1;
      cursor = addDays(cursor, -1);
    }

    return { count, lowerBound: false };
  }

  function streakLabel(date) {
    const result = streakAt(date);

    if (result === null) return "無紀錄";
    if (result === 0) return "0 天";

    return `${result.lowerBound ? "至少 " : ""}${result.count} 天`;
  }

  function breakLabel(date) {
    if (date >= todayStr()) return "不標示中斷";

    const current = dailyInfo(date);
    const previous = dailyInfo(addDays(date, -1));

    if (!current.known) return "無紀錄";
    if (current.activity) return "當日有學習";
    if (previous.activity) return "學習中斷";
    if (!previous.known) return "無紀錄";

    return "沒有連續學習中斷事件";
  }

  /* ---------- 每日隨機狀態 ---------- */

  function randomEntry(date = todayStr()) {
    return progressStore().randomDaysV3[date] || null;
  }

  function reconcileRandom(entry) {
    if (!entry) {
      return {
        validIds: [],
        removedIds: [],
        completed: new Set(),
        pendingIds: [],
        complete: false
      };
    }

    const allIds = [...new Set((entry.cardIds || []).map(id))];
    const existing = new Set(appState.notes.map(note => id(note.id)));

    const validIds = allIds.filter(noteId => existing.has(noteId));
    const removedIds = allIds.filter(noteId => !existing.has(noteId));
    const completed = new Set((entry.completedIds || []).map(id));
    const pendingIds = validIds.filter(noteId => !completed.has(noteId));

    return {
      validIds,
      removedIds,
      completed,
      pendingIds,
      /*
       * 所有題目都被刪除，不能顯示當日完成。
       */
      complete: validIds.length > 0 && pendingIds.length === 0
    };
  }

  function randomStatus(date) {
    const entry = randomEntry(date);
    if (!entry) return date > todayStr() ? "尚未開始" : "無紀錄／未建立題組";

    const state = reconcileRandom(entry);

    if (!state.validIds.length) {
      return "沒有有效題目，不算完成";
    }

    const done = state.validIds.length - state.pendingIds.length;

    return state.complete
      ? `已完成 ${done}／${state.validIds.length} 張`
      : `未完成 ${done}／${state.validIds.length} 張`;
  }

  /* ---------- 共用卡片呈現 ---------- */

  function cardHtml(note) {
    const deck = getDeck(note.deckId);
    const english = isEnglishModeEnabled(note.englishMode);
    const recent = id(note.id) === ui.recentId;

    return `
      <div
        class="wall-card creamy-card ${english ? "english-card-mode" : ""}
          ${recent ? "cr-recent-card" : ""}"
        data-context-note="${escapeAttr(note.id)}"
        data-click-study-note="${escapeAttr(note.id)}"
        title="點擊開卡；右鍵或長按開啟操作選單"
      >
        <div class="wall-card-top">
          <div class="wall-card-tags">
            <span class="mini-dot"
              style="--dot-color:${escapeAttr(deck.color)}"></span>
            <span>${escapeHtml(deck.name)}</span>
          </div>

          <div class="wall-card-actions">
            <button type="button"
              class="star-btn ${note.starred ? "active" : ""}"
              aria-label="標星"
              onclick="
                event.preventDefault();
                event.stopPropagation();
                toggleStar('${escapeAttr(note.id)}');
              "
            >${note.starred ? "★" : "☆"}</button>

            ${english ? `
              <button type="button"
                class="card-speak-english-btn"
                data-note-id="${escapeAttr(note.id)}"
                aria-label="朗讀答案區英文"
                onclick="
                  event.preventDefault();
                  event.stopPropagation();
                  speakEnglishNote(this.dataset.noteId);
                "
              >🔊</button>
            ` : ""}
          </div>
        </div>

        <div class="wall-title ${
          getFitClass(stripHtml(note.questionHtml || ""))
        }">
          ${escapeHtml(
            getPlainPreviewFromHtml(note.questionHtml, 90) ||
            "圖片卡片"
          )}
        </div>

        <div class="wall-bottom-subtle">
          ${escapeHtml(getStudyStateLabel(note))}
        </div>

        ${recent ? '<span class="cr-recent-label">剛修改</span>' : ""}
      </div>
    `;
  }

  function renderSharedWall(container, notes) {
    container.innerHTML = notes.length
      ? notes.map(cardHtml).join("")
      : '<div class="empty-state">目前沒有符合條件的卡片。</div>';
  }

  const filterValues = () => ({
    query: els.searchInput?.value || "",
    deckId: currentDeckWall || els.filterDeck?.value || "",
    importance: els.filterImportance?.value || "",
    difficulty: els.filterDifficulty?.value || "",
    studyState: els.filterStudyState?.value || "",
    starred: els.filterStarred?.value || ""
  });

  window.renderNotes = renderNotes = function () {
    /*
     * populateDeckSelects 會重建選項，必須先保留目前值。
     */
    const deckFilter = currentDeckWall || els.filterDeck?.value || "";

    populateDeckSelects();

    if (els.filterDeck) els.filterDeck.value = deckFilter;
    renderDeckWallHeader();

    const notes = sortRecallCards(
      getFilteredNotes(),
      els.notesSortInput?.value ||
        appState.settings.cardLibrarySort ||
        "updated",
      els.searchInput?.value || ""
    );

    renderSharedWall(els.notesList, notes);
    renderRecentEntry();
  };

  /* ---------- 複習頁：Deck → 共用卡片牆 ---------- */

  window.renderReviewList = renderReviewList = async function () {
    const eligible = appState.notes.filter(dueNote);
    const container = els.reviewList;

    if (!container) return;

    els.reviewToStudyBtn.textContent = ui.reviewDeck
      ? "開始此 Deck 複習"
      : "開始全部待複習";

    if (!ui.reviewDeck) {
      container.className = "subject-grid";

      const decks = getSubjectDeckOrderFinal()
        .map(deck => ({
          deck,
          count: eligible.filter(note => note.deckId === deck.id).length
        }))
        .filter(item => item.count > 0);

      container.innerHTML = decks.length
        ? decks.map(({ deck, count }) => `
          <button type="button"
            class="subject-deck"
            style="--deck-color:${escapeAttr(deck.color)}"
            data-cr-review-deck="${escapeAttr(deck.id)}"
          >
            <span class="deck-name">${escapeHtml(deck.name)}</span>
            <strong class="cr-review-count">${count}</strong>
            <span>張待複習</span>
          </button>
        `).join("")
        : '<div class="empty-state">今天沒有待複習內容。</div>';

      return;
    }

    container.className = "cr-review-deck-content";
    container.innerHTML = `
      <div class="cr-section-toolbar">
        <button type="button" class="ghost-btn"
          data-cr-action="review-back">← 返回 Deck 列表</button>
        <strong>${escapeHtml(getDeckName(ui.reviewDeck))}</strong>
      </div>
      <div class="notes-wall" id="crReviewWall"></div>
    `;

    const notes = sortRecallCards(
      eligible.filter(note => note.deckId === ui.reviewDeck),
      "due-first",
      ""
    );

    renderSharedWall(byId("crReviewWall"), notes);
    renderRecentEntry();
  };

  function startReviewDeck(deckId = "") {
    const notes = appState.notes.filter(note =>
      dueNote(note) &&
      (!deckId || note.deckId === deckId) &&
      validQuestion(note)
    );

    const queue = sortRecallCards(notes, "due-first", "");

    enterStudyModeWithQueueFinal(
      queue,
      0,
      "review-due",
      deckId ? `${getDeckName(deckId)}：待複習` : "全部待複習",
      {
        order: "due-first",
        viewMode: getQuickStudyPrefsFinal().viewMode,
        filter: "all",
        includeDone: "no"
      }
    );
  }

  const baseDirectStudy = openCardDirectStudyFinal;

  window.openCardDirectStudyFinal =
    openCardDirectStudyFinal =
    function (noteId) {
      if (currentView !== "review" || !ui.reviewDeck) {
        return baseDirectStudy(noteId);
      }

      const notes = sortRecallCards(
        appState.notes.filter(note =>
          dueNote(note) &&
          note.deckId === ui.reviewDeck &&
          validQuestion(note)
        ),
        "due-first",
        ""
      );

      const index = notes.findIndex(note => id(note.id) === id(noteId));
      if (index === -1) {
        return showReadonlyCard(noteId);
      }

      enterStudyModeWithQueueFinal(
        notes,
        index,
        "review-due",
        `${getDeckName(ui.reviewDeck)}：待複習`,
        {
          order: "due-first",
          viewMode: getQuickStudyPrefsFinal().viewMode,
          filter: "all",
          includeDone: "no"
        }
      );
    };

  /* ---------- 跨 Deck：獨立查看，不接管本輪 ---------- */

  function ensureViewer() {
    let modal = byId("crReadonlyViewer");

    if (!modal) {
      modal = document.createElement("div");
      modal.id = "crReadonlyViewer";
      modal.className = "modal hidden";
      modal.innerHTML = `
        <section class="modal-card cr-readonly-card">
          <div class="modal-head">
            <h3>查看卡片</h3>
            <button type="button" class="icon-btn"
              data-cr-action="viewer-close"
              aria-label="關閉查看">✕</button>
          </div>
          <div id="crViewerBody"></div>
        </section>
      `;
      document.body.appendChild(modal);
    }

    return modal;
  }

  async function showReadonlyCard(noteId, message = "") {
    const note = findNote(noteId);

    if (!note) {
      showToast("這張卡已不存在", "", "warn");
      return;
    }

    if (studyInlineEditing) {
      showToast("請先儲存或取消編輯", "", "warn");
      return;
    }

    const modal = ensureViewer();
    const body = byId("crViewerBody");
    const token = ++ui.viewerToken;

    body.innerHTML = `
      <p class="soft-text">${escapeHtml(getDeckName(note.deckId))}</p>
      <p class="cr-info-message">
        ${escapeHtml(
          message ||
          "獨立查看：不加入本輪、不更改順序，也不提交複習評分。"
        )}
      </p>

      <h4>問題</h4>
      <div class="rich-content cr-viewer-content">
        ${sanitizeRichHtml(note.questionHtml || "")}
      </div>

      <details class="cr-viewer-answer">
        <summary>顯示答案</summary>
        <div class="rich-content cr-viewer-content">
          ${sanitizeRichHtml(note.answerHtml || "")}
        </div>
      </details>

      ${note.notes ? `
        <h4>補充筆記</h4>
        <p>${escapeHtml(note.notes)}</p>
      ` : ""}

      <div class="cr-section-toolbar">
        <button type="button" class="primary-btn"
          data-cr-action="viewer-close">
          ${studyState.active ? "返回本輪" : "關閉查看"}
        </button>
      </div>
    `;

    modal.classList.remove("hidden");
    modal.querySelector(".modal-card").scrollTop = 0;

    await hydrateRichContentImages(body);

    if (token !== ui.viewerToken) return;
  }

  const basePreviewJump = jumpStudyPreviewByNoteFinal;

  window.jumpStudyPreviewByNoteFinal =
    jumpStudyPreviewByNoteFinal =
    function (noteId) {
      const inQueue = studyState.notes.some(note => id(note.id) === id(noteId));

      if (inQueue) return basePreviewJump(noteId);

      return showReadonlyCard(noteId);
    };

  window.renderStudyPreviewResults =
    renderStudyPreviewResults =
    function () {
      if (!studyState.active) return;

      const current = getCurrentStudyNote();
      const pinned = byId("studyPreviewCurrent");
      const list = byId("studyPreviewList");

      if (!current || !pinned || !list) return;

      pinned.innerHTML = buildStudyPreviewCard(current, true);

      const query = creamyFinalPreviewState.query.trim();
      const searching = query.length > 0;

      const source = searching
        ? appState.notes
        : studyState.notes;

      const canonical = new Map(
        appState.notes.map(note => [id(note.id), note])
      );

      const seen = new Set();

      const candidates = source
        .map(note => canonical.get(id(note.id)))
        .filter(note => {
          if (!note || id(note.id) === id(current.id)) return false;
          if (seen.has(id(note.id))) return false;

          seen.add(id(note.id));
          return true;
        });

      const filtered = getFilteredNotes({
        query,
        deckId: "",
        importance: creamyFinalPreviewState.importance,
        difficulty: creamyFinalPreviewState.difficulty,
        studyState: creamyFinalPreviewState.studyState,
        starred: creamyFinalPreviewState.starred
      }, candidates);

      const notes = sortRecallCards(
        filtered,
        creamyFinalPreviewState.sort,
        query
      );

      list.innerHTML = notes.length
        ? notes.map(note => {
          const inQueue = studyState.notes.some(
            item => id(item.id) === id(note.id)
          );

          const html = buildStudyPreviewCard(note);

          return inQueue
            ? html
            : html.replace(
                'class="study-preview-card ',
                'class="study-preview-card from-all-decks '
              ).replace(
                'title="切換到這張卡片"',
                'title="獨立查看；不加入本輪"'
              );
        }).join("")
        : `
          <div class="study-preview-empty">
            ${searching
              ? "所有 Deck 中沒有符合條件的其他卡片。"
              : "本輪沒有其他符合條件的卡片。"}
          </div>
        `;

      const heading = list.previousElementSibling;
      if (heading) {
        heading.textContent = searching
          ? "所有 Deck 搜尋結果"
          : "本輪其他卡片";
      }

      const count = byId("studyPreviewResultCount");
      if (count) {
        count.textContent =
          `${searching ? "跨 Deck · " : ""}${notes.length} 張結果`;
      }
    };

  /* ---------- 最近操作 ---------- */

  function noteSignature(note) {
    /*
     * 不把翻面、同步時間戳視作使用者操作。
     */
    return JSON.stringify([
      note.deckId,
      note.starred,
      note.englishMode,
      note.importance,
      note.difficulty,
      note.reviewStage,
      note.nextReviewDate,
      note.lastCompletedDate,
      note.lastReviewResult,
      note.questionHtml,
      note.answerHtml,
      note.notes
    ]);
  }

  function refreshSignatures() {
    ui.signatures = new Map(
      appState.notes.map(note => [
        id(note.id),
        noteSignature(note)
      ])
    );
  }

  function detectRecentOperation() {
    const changed = appState.notes.filter(note =>
      ui.signatures.has(id(note.id)) &&
      ui.signatures.get(id(note.id)) !== noteSignature(note)
    );

    if (
      !studyState.active &&
      ["notes", "review"].includes(currentView) &&
      changed.length === 1
    ) {
      ui.recentId = id(changed[0].id);
    }

    refreshSignatures();
  }

  function renderRecentEntry() {
    const bar = byId("crRecentEntry");
    if (!bar) return;

    const note = findNote(ui.recentId);
    const show = !!note && ["notes", "review"].includes(currentView);

    bar.classList.toggle("hidden", !show);
    if (!show) return;

    const visible = currentView === "notes"
      ? getFilteredNotes().some(item => id(item.id) === ui.recentId)
      : (
          !!ui.reviewDeck &&
          note.deckId === ui.reviewDeck &&
          dueNote(note)
        );

    bar.innerHTML = `
      <span>
        最近操作：
        ${escapeHtml(getPlainPreviewFromHtml(note.questionHtml, 34) || "圖片卡片")}
        ${visible ? "" : " · 不符合目前篩選／不在目前列表"}
      </span>

      <button type="button" class="mini-btn"
        data-cr-action="recent-open">
        尋回卡片
      </button>

      <button type="button" class="icon-btn"
        data-cr-action="recent-close"
        aria-label="關閉最近操作提示">✕</button>
    `;
  }

  const baseRequestSave = requestSave;

  window.requestSave = requestSave = function (...args) {
    if (ui.ready && appState) {
      importReliableHistory();
      detectRecentOperation();
      renderRecentEntry();
    }

    return baseRequestSave.apply(this, args);
  };

  /* ---------- 日曆 ---------- */

  window.renderCalendar = renderCalendar = function () {
    importReliableHistory();

    const year = currentCalendarDate.getFullYear();
    const month = currentCalendarDate.getMonth();

    els.calendarTitle.textContent =
      new Date(year, month, 1).toLocaleDateString("zh-TW", {
        year: "numeric",
        month: "long"
      });

    els.calendarWeekdays.innerHTML =
      ["日", "一", "二", "三", "四", "五", "六"]
        .map(day => `<div class="weekday">${day}</div>`).join("");

    const first = new Date(year, month, 1);
    const start = new Date(year, month, 1 - first.getDay());

    els.calendarGrid.innerHTML = Array.from({ length: 42 }, (_, index) => {
      const date = new Date(
        start.getFullYear(),
        start.getMonth(),
        start.getDate() + index
      );

      const dateString = formatDateLocal(date);
      const info = dailyInfo(dateString);

      const added = appState.notes.filter(
        note => note.createdAt === dateString
      ).length;

      const future = dateString > todayStr();

      return `
        <button type="button"
          class="calendar-day cr-calendar-day
            ${date.getMonth() !== month ? "muted" : ""}
            ${dateString === todayStr() ? "today" : ""}
            ${dateString === selectedCalendarDate ? "selected" : ""}"
          onclick="selectCalendarDate(
            '${dateString}', ${date.getMonth()}, ${date.getFullYear()}
          )"
          aria-label="${escapeAttr(
            `${dateString}，已學習 ${
              future ? "尚未發生" : info.known ? info.learned + " 張" : "無紀錄"
            }，現存卡片新增 ${added} 張`
          )}"
        >
          <strong class="cr-day-number">${date.getDate()}</strong>

          <span class="cr-day-desktop">
            ${future ? "尚未發生" :
              info.known ? `已學習 ${info.learned} 張` : "學習：無紀錄"}
          </span>

          <span class="cr-day-desktop">新增 ${added} 張</span>

          <span class="cr-day-mobile">
            ${future ? "—" : info.known ? `學 ${info.learned}` : "無紀錄"}
          </span>
        </button>
      `;
    }).join("");

    renderSelectedDateTasks();
  };

  window.renderSelectedDateTasks =
    renderSelectedDateTasks =
    function () {
      const date = selectedCalendarDate;
      const info = dailyInfo(date);
      const future = date > todayStr();
      const added = appState.notes.filter(note => note.createdAt === date).length;

      els.selectedDateLabel.textContent = formatDisplayDate(date);
      els.selectedDateTasks.innerHTML = `
        <div class="cr-calendar-summary">
          <div>
            <span>已學習不同卡片</span>
            <strong>${future ? "尚未發生" : info.known ? `${info.learned} 張` : "無紀錄"}</strong>
          </div>
          <div>
            <span>新增卡片</span>
            <strong>${added} 張</strong>
          </div>
          <div>
            <span>截至當日連續學習</span>
            <strong>${future ? "尚未發生" : streakLabel(date)}</strong>
          </div>
          <div>
            <span>中斷狀態</span>
            <strong>${escapeHtml(breakLabel(date))}</strong>
          </div>
          <div>
            <span>當日隨機複習</span>
            <strong>${escapeHtml(randomStatus(date))}</strong>
          </div>
          <div>
            <span>手動標記已複習</span>
            <strong>${future ? "尚未發生" : info.known ? `${info.manual} 張` : "無紀錄"}</strong>
          </div>
        </div>

        <p class="soft-text cr-calendar-note">
          已學習只計有效評分，同一卡同日不重複計算。
          手動標記另列，不偽造評分；連續學習保留手動標記的既有語義。
          新增數按現存卡片建立日期計算，不代表已刪除卡片的完整歷史。
          舊日期沒有可靠紀錄時顯示「無紀錄」；
          連續日數遇到未知歷史時只顯示可確認的下限。
        </p>
      `;
    };

  /* ---------- 建立獨立隨機頁 ---------- */

  function installPage() {
    const main = document.querySelector(".main-panel");
    const nav = document.querySelector(".nav");

    if (!byId("randomView")) {
      const page = document.createElement("section");
      page.id = "randomView";
      page.className = "view";

      page.innerHTML = `
        <section class="creamy-card section-card">
          <div class="section-title-row">
            <div>
              <h3>是日隨機複習時間</h3>
              <p class="soft-text">
                每天一份題組，退出或重新整理後繼續原有進度。
              </p>
            </div>
          </div>
          <div id="crRandomContent"></div>
        </section>
      `;

      main.appendChild(page);

      const button = document.createElement("button");
      button.type = "button";
      button.className = "nav-btn";
      button.dataset.view = "random";
      button.textContent = "是日隨機複習";
      nav.appendChild(button);
    }

    if (!byId("crRandomHomeEntry")) {
      const section = document.createElement("section");
      section.id = "crRandomHomeEntry";
      section.className = "creamy-card section-card";
      section.innerHTML = `
        <div class="cr-section-toolbar">
          <div>
            <h3>✨ 是日隨機複習時間</h3>
            <p class="soft-text" id="crRandomHomeStatus"></p>
          </div>
          <button type="button" class="primary-btn"
            data-cr-action="random-page">抽卡／繼續</button>
        </div>
      `;
      byId("homeView").appendChild(section);
    }

    if (!byId("crRecentEntry")) {
      const bar = document.createElement("div");
      bar.id = "crRecentEntry";
      bar.className = "cr-recent-entry hidden";

      byId("notesView").before(bar);
    }
  }

  /*
   * 本檔在 DOMContentLoaded 前載入。
   * 原 collectEls 及 bindEvents 會收集到新增導覽按鈕。
   */
  installPage();

  const baseSwitchView = switchView;

  window.switchView = switchView = function (view) {
    byId("randomView")?.classList.remove("active");

    if (view !== "random") {
      const result = baseSwitchView(view);
      renderRecentEntry();
      return result;
    }

    /*
     * 先利用原切頁函式隱藏其他頁。
     * 不把未知名稱傳入原 titles 映射。
     */
    baseSwitchView("review");
    currentView = "random";

    els.reviewView.classList.remove("active");
    byId("randomView").classList.add("active");

    els.navBtns.forEach(button => {
      button.classList.toggle("active", button.dataset.view === "random");
    });

    els.pageTitle.textContent = "是日隨機複習時間";
    els.pageSubtitle.textContent = "每天一小份，慢慢記得更牢。";

    renderRandomPage();
    renderRecentEntry();

    /*
     * 沿用手機版頂欄同步流程。
     */
    if (ui.ready) renderAll();
  };

  function getRandomConfig() {
    const saved = appState.settings.randomPracticeV3 || {};

    return {
      count: Math.max(1, Math.min(100, Number(saved.count) || 10)),
      deckIds: Array.isArray(saved.deckIds) ? saved.deckIds.map(id) : [],
      sources: Array.isArray(saved.sources)
        ? saved.sources
        : ["due", "hard", "many-forgot"]
    };
  }

  function readRandomConfig() {
    return {
      count: Math.max(
        1,
        Math.min(100, Number(byId("crRandomCount")?.value) || 10)
      ),
      deckIds: Array.from(
        document.querySelectorAll("[data-cr-random-deck]:checked")
      ).map(input => input.value),
      sources: Array.from(
        document.querySelectorAll("[data-cr-random-source]:checked")
      ).map(input => input.value)
    };
  }

  function candidateNotes(config) {
    return appState.notes.filter(note => {
      if (!validQuestion(note)) return false;

      if (
        config.deckIds.length &&
        !config.deckIds.includes(id(note.deckId))
      ) {
        return false;
      }

      const matches = {
        /*
         * 與卡片庫「未複習」篩選相同。
         * 不另外把新卡或其他狀態偷偷混入。
         */
        due: getStudyState(note) === "due",
        hard: note.difficulty === "hard",
        "many-forgot": getLibraryForgotCount(note) >= 3
      };

      return config.sources.some(source => matches[source] === true);
    });
  }

  function renderRandomPage() {
    if (!appState) return;

    const content = byId("crRandomContent");
    if (!content) return;

    const entry = randomEntry();

    if (!entry) {
      const config = getRandomConfig();

      content.innerHTML = `
        <div class="cr-random-form">
          <label class="field">
            <span>每天目標張數（1–100）</span>
            <input id="crRandomCount" type="number"
              min="1" max="100" value="${config.count}">
          </label>

          <fieldset>
            <legend>Deck 範圍：不勾選代表全部</legend>
            <div class="cr-check-grid">
              ${getSubjectDeckOrderFinal().map(deck => `
                <label class="cr-check">
                  <input type="checkbox"
                    data-cr-random-deck
                    value="${escapeAttr(deck.id)}"
                    ${config.deckIds.includes(id(deck.id)) ? "checked" : ""}>
                  <span>${escapeHtml(deck.name)}</span>
                </label>
              `).join("")}
            </div>
          </fieldset>

          <fieldset>
            <legend>候選來源：任一條件符合便加入，卡片不重複</legend>
            <div class="cr-check-grid">
              ${[
                ["due", "未複習（同卡片庫）"],
                ["hard", "高難度"],
                ["many-forgot", "錯題多：累積忘了至少 3 次"]
              ].map(([value, label]) => `
                <label class="cr-check">
                  <input type="checkbox"
                    data-cr-random-source
                    value="${value}"
                    ${config.sources.includes(value) ? "checked" : ""}>
                  <span>${label}</span>
                </label>
              `).join("")}
            </div>
          </fieldset>

          <p class="cr-info-message">
            第一次開始後才固定今日題組。
            今天退出、返回或重新整理，不會重新抽題。
          </p>

          ${ui.randomNotice ? `
            <p role="status">${escapeHtml(ui.randomNotice)}</p>
          ` : ""}

          <button type="button" class="primary-btn"
            data-cr-action="random-start"
            ${ui.randomBusy ? "disabled" : ""}>
            ${ui.randomBusy ? "正在保存題組…" : "✨ 抽取今日卡片"}
          </button>
        </div>
      `;
    } else {
      const state = reconcileRandom(entry);
      const done = state.validIds.length - state.pendingIds.length;

      content.innerHTML = `
        <div class="cr-random-result ${
          state.complete ? "cr-random-complete" : ""
        }">
          <div class="cr-random-emoji">${state.complete ? "🌟" : "🃏"}</div>
          <h3>${state.complete ? "今日題組完成！" : "今日題組已固定"}</h3>
          <p class="cr-random-progress">
            ${done}／${state.validIds.length} 張有效題目
          </p>
          <p class="soft-text">
            原目標 ${Number(entry.targetCount) || 0} 張；
            實際抽取 ${(entry.cardIds || []).length} 張。
          </p>

          ${(entry.cardIds || []).length < Number(entry.targetCount) ? `
            <p>候選不足，已使用實際可用數量，沒有重複補題。</p>
          ` : ""}

          ${state.removedIds.length ? `
            <p class="cr-info-message">
              ${state.removedIds.length} 張題目已被刪除，已明確排除，
              不補抽其他卡片。
            </p>
          ` : ""}

          ${!state.validIds.length ? `
            <div class="empty-state">
              本題組已沒有有效卡片，不標示當日完成。
            </div>
          ` : ""}

          ${state.pendingIds.length ? `
            <button type="button" class="primary-btn"
              data-cr-action="random-resume">繼續今日題組</button>
          ` : ""}
        </div>
      `;
    }

    const home = byId("crRandomHomeStatus");
    if (home) home.textContent = randomStatus(todayStr());
  }

  async function startRandom() {
    if (ui.randomBusy) return;

    if (randomEntry()) {
      resumeRandom();
      return;
    }

    const config = readRandomConfig();

    if (!config.sources.length) {
      showToast("請至少選一個候選來源", "", "warn");
      return;
    }

    const map = new Map(
      candidateNotes(config).map(note => [id(note.id), note])
    );

    const candidates = [...map.values()];

    if (!candidates.length) {
      ui.randomNotice = "沒有符合條件的候選卡片；未建立題組，也不算完成。";
      renderRandomPage();
      return;
    }

    const date = todayStr();
    const selected = shuffleArray(candidates).slice(0, config.count);

    const entry = {
      date,
      targetCount: config.count,
      cardIds: selected.map(note => id(note.id)),
      completedIds: [],
      config,
      createdAt: Date.now()
    };

    ui.randomBusy = true;

    progressStore().randomDaysV3[date] = entry;
    appState.settings.randomPracticeV3 = config;

    renderRandomPage();

    try {
      /*
       * 原 saveStateNow 會吞掉 IndexedDB 錯誤，
       * 所以先直接等待同一資料庫寫入，成功才進入學習。
       */
      if (!stateDb) throw new Error("資料庫未就緒");

      await kvSet(stateDb, STATE_STORE, STATE_KEY, appState);

      requestSave("今日隨機題組已保存");

      if (date !== todayStr()) {
        showToast("日期已更新", "原題組已保留，請開始新一天的題組。", "info");
        renderRandomPage();
        return;
      }

      if (selected.length < config.count) {
        showToast(
          "候選卡片不足",
          `目標 ${config.count} 張，實際抽取 ${selected.length} 張。`,
          "info"
        );
      }

      resumeRandom();
    } catch (error) {
      console.error("[隨機題組保存失敗]", error);

      delete progressStore().randomDaysV3[date];

      ui.randomNotice = "題組保存失敗，沒有開始。請先確認瀏覽器儲存空間。";
      showToast("未能保存題組", "沒有進入學習，請重試。", "error");
    } finally {
      ui.randomBusy = false;
      renderRandomPage();
    }
  }

  function resumeRandom() {
    const entry = randomEntry();
    if (!entry) return;

    const state = reconcileRandom(entry);

    if (!state.pendingIds.length) {
      renderRandomPage();
      return;
    }

    const queue = state.pendingIds
      .map(findNote)
      .filter(Boolean);

    enterStudyModeWithQueueFinal(
      queue,
      0,
      "daily-random-v3",
      `是日隨機複習 · ${entry.date}`,
      {
        order: "fixed",
        viewMode: "flip",
        filter: "all",
        includeDone: "yes"
      }
    );

    studyState.randomDateV3 = entry.date;
  }

  /* ---------- 正常評分後才記錄完成 ---------- */

  const baseApplyResult = applyReviewResultToNote;

  window.applyReviewResultToNote =
    applyReviewResultToNote =
    function (note, action, options = {}) {
      const oldCount = Number(note?.reviewCount || 0);
      const result = baseApplyResult(note, action, options);

      const successfulGrade =
        !!note &&
        VALID_GRADES.has(action) &&
        Number(note.reviewCount || 0) > oldCount;

      if (!successfulGrade) return result;

      rememberDailyEvent(note.id, action, todayStr());

      if (
        studyState.active &&
        studyState.sourceType === "daily-random-v3" &&
        studyState.randomDateV3 === todayStr()
      ) {
        const entry = randomEntry(studyState.randomDateV3);

        if (entry?.cardIds?.map(id).includes(id(note.id))) {
          entry.completedIds = [...new Set([
            ...(entry.completedIds || []).map(id),
            id(note.id)
          ])];

          entry.updatedAt = Date.now();
        }
      }

      return result;
    };

  const baseStudyAction = applyStudyAction;

  window.applyStudyAction = applyStudyAction = function (action) {
    if (
      studyState.active &&
      studyState.sourceType === "daily-random-v3"
    ) {
      if (studyState.randomDateV3 !== todayStr()) {
        closeStudyMode();
        switchView("random");
        showToast(
          "已進入新一天",
          "昨日題組及進度已保留；請建立今天的獨立題組。",
          "info"
        );
        return;
      }

      /*
       * 題目可能在另一個操作中被刪除。
       * 不把佇列留下的舊物件當作仍然有效的卡片。
       */
      const current = getCurrentStudyNote();

      if (current && !findNote(current.id)) {
        studyState.notes = studyState.notes.filter(
          note => id(note.id) !== id(current.id)
        );

        studyState.index = Math.min(
          studyState.index,
          Math.max(0, studyState.notes.length - 1)
        );

        showToast("題目已被刪除", "已排除，不補抽其他卡片。", "info");

        if (studyState.notes.length) renderStudyMode();
        else renderStudyComplete();

        return;
      }
    }

    return baseStudyAction(action);
  };

  const baseRenderStudy = renderStudyMode;

  window.renderStudyMode = renderStudyMode = async function (...args) {
    const random =
      studyState.active &&
      studyState.sourceType === "daily-random-v3";

    document.body.classList.toggle("cr-random-session", random);

    if (random) studyState.preferences.viewMode = "flip";

    return baseRenderStudy.apply(this, args);
  };

  const baseComplete = renderStudyComplete;

  window.renderStudyComplete = renderStudyComplete = function () {
    baseComplete();

    /*
     * 本輪結束時清走舊側欄，不留下最後一張預覽。
     */
    renderStudyPreviewRailFinal();

    if (studyState.sourceType !== "daily-random-v3") return;

    const entry = randomEntry(studyState.randomDateV3);
    const state = reconcileRandom(entry);
    const done = state.validIds.length - state.pendingIds.length;

    els.studyCompleteState.querySelector("h3").textContent =
      state.complete
        ? "🌟 今日隨機題組完成"
        : "本輪已結束，今日題組尚未完成";

    els.studyCompleteState.querySelector(".soft-text").textContent =
      `${done}／${state.validIds.length} 張有效題目完成` +
      (state.removedIds.length
        ? `；${state.removedIds.length} 張已刪除，沒有補抽。`
        : "。");

    els.studyCompleteState.classList.toggle(
      "cr-random-complete",
      state.complete
    );

    renderRandomPage();
    renderCalendar();
  };

  const baseCloseStudy = closeStudyMode;

  window.closeStudyMode = closeStudyMode = function (...args) {
    document.body.classList.remove("cr-random-session");
    return baseCloseStudy.apply(this, args);
  };

  /* ---------- 事件 ---------- */

  document.addEventListener("click", event => {
    /*
     * 在原本 reviewToStudyBtn listener 執行前接管。
     */
    if (event.target.closest("#reviewToStudyBtn")) {
      event.preventDefault();
      event.stopImmediatePropagation();

      startReviewDeck(ui.reviewDeck);
      return;
    }

    const deck = event.target.closest("[data-cr-review-deck]");
    if (deck) {
      ui.reviewDeck = deck.dataset.crReviewDeck;
      renderReviewList();
      return;
    }

    const button = event.target.closest("[data-cr-action]");
    if (!button) return;

    event.preventDefault();
    event.stopPropagation();

    switch (button.dataset.crAction) {
      case "viewer-close":
        ui.viewerToken += 1;
        byId("crReadonlyViewer")?.classList.add("hidden");
        break;

      case "review-back":
        ui.reviewDeck = "";
        renderReviewList();
        break;

      case "random-page":
        switchView("random");
        break;

      case "random-start":
        startRandom();
        break;

      case "random-resume":
        resumeRandom();
        break;

      case "recent-open": {
        const note = findNote(ui.recentId);
        if (!note) return;

        const card = Array.from(
          document.querySelectorAll("[data-context-note]")
        ).find(element =>
          id(element.dataset.contextNote) === ui.recentId &&
          element.getClientRects().length > 0
        );

        if (card) {
          card.scrollIntoView({ block: "center", behavior: "auto" });
        } else {
          showReadonlyCard(
            note.id,
            "最近操作的卡片不符合目前篩選／不在目前列表。篩選保持不變。"
          );
        }
        break;
      }

      case "recent-close":
        ui.recentId = "";
        renderNotes();
        renderReviewList();
        renderRecentEntry();
        break;
    }
  }, true);

  document.addEventListener("change", event => {
    if (
      !event.target.matches(
        "#crRandomCount, [data-cr-random-deck], [data-cr-random-source]"
      ) ||
      randomEntry()
    ) {
      return;
    }

    appState.settings.randomPracticeV3 = readRandomConfig();
    requestSave("隨機複習設定已保存");
  });

  document.addEventListener("keydown", event => {
    const viewer = byId("crReadonlyViewer");

    if (
      event.key === "Escape" &&
      viewer &&
      !viewer.classList.contains("hidden")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();

      viewer.classList.add("hidden");
      ui.viewerToken += 1;
    }
  }, true);

  /* ---------- 日期更新、渲染及初始化 ---------- */

  const baseRenderAll = renderAll;

  window.renderAll = renderAll = async function (...args) {
    const result = await baseRenderAll.apply(this, args);

    if (!appState) return result;

    renderRecentEntry();

    /*
     * 未開始時正在輸入設定，不應每次 renderAll 都重建表單，
     * 避免打斷輸入。當日題組已建立則可以刷新進度。
     */
    if (
      currentView === "random" &&
      (
        randomEntry() ||
        !byId("crRandomContent")?.children.length
      )
    ) {
      renderRandomPage();
    }

    const homeStatus = byId("crRandomHomeStatus");
    if (homeStatus) homeStatus.textContent = randomStatus(todayStr());

    refreshSignatures();
    return result;
  };

  function checkDateChange() {
    if (!ui.ready || !appState) return;

    const date = todayStr();
    if (date === ui.lastDay) return;

    ui.lastDay = date;
    ui.randomNotice = "";

    if (
      studyState.active &&
      studyState.sourceType === "daily-random-v3" &&
      studyState.randomDateV3 !== date
    ) {
      closeStudyMode();
      switchView("random");

      showToast(
        "日期已更新",
        "昨日隨機題組已保留，今天使用獨立題組。",
        "info"
      );
    }

    importReliableHistory();
    renderRandomPage();
    renderAll();
  }

  creamyFinalWhenReady(() => {
    importReliableHistory();
    refreshSignatures();

    ui.ready = true;
    ui.lastDay = todayStr();

    /*
     * 保存可靠歷史索引及開始追蹤日期。
     */
    requestSave("每日學習索引已更新");

    renderAll();
    renderRandomPage();

    setInterval(checkDateChange, 15000);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkDateChange();
    });

    window.addEventListener("focus", checkDateChange);
  });
})();
