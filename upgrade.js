"use strict";

/*
 * Creamy Recall：學習清單、日曆、Deck 複習及每日隨機複習。
 * 必須放在原 script.js 後載入。
 * 不更換 IndexedDB 名稱，不刪除卡片或附件。
 */
(() => {
  if (window.__creamyUpgrade1) return;
  window.__creamyUpgrade1 = true;

  const RATINGS = new Set([
    "forgot", "okay", "remembered", "mastered"
  ]);
  const LEARNING_ACTIONS = new Set([
    ...RATINGS, "manual-reviewed"
  ]);

  const ui = {
    query: "",
    importance: "",
    difficulty: "",
    state: "",
    starred: "",
    dueOnly: false,
    sort: "updated",
    reviewDeck: "",
    recentId: "",
    snapshot: new Map(),
    randomCount: 10,
    randomDeck: "",
    randomDue: true,
    randomHard: true,
    randomWrong: true
  };

  const $ = id => document.getElementById(id);
  const idOf = note => String(note?.id || "");
  const findNote = id =>
    appState.notes.find(note => idOf(note) === String(id));
  const esc = value => escapeHtml(String(value ?? ""));
  const attr = value => escapeAttr(String(value ?? ""));

  function text(value) {
    return String(value || "")
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function parts(note) {
    return [
      stripHtml(note.questionHtml || note.question || ""),
      stripHtml(note.answerHtml || note.answer || ""),
      note.notes || "",
      getDeckName(note.deckId)
    ].map(text);
  }

  function matchesQuery(note, query) {
    const tokens = text(query).split(" ").filter(Boolean);
    const haystack = parts(note).join(" ");
    return tokens.every(token => haystack.includes(token));
  }

  function wrong(note) {
    return typeof window.isWrongCardV2 === "function"
      ? window.isWrongCardV2(note)
      : note.lastReviewResult === "forgot";
  }

  function frequent(note) {
    return typeof window.isFrequentWrongCardV2 === "function"
      ? window.isFrequentWrongCardV2(note)
      : isLibraryFrequentWrong(note);
  }

  function due(note) {
    return !!note.nextReviewDate &&
      note.nextReviewDate <= todayStr() &&
      note.lastCompletedDate !== todayStr() &&
      !note.mastered;
  }

  function usable(note) {
    const html = note.questionHtml || "";
    return !!stripHtml(html || note.question || "").trim() ||
      /<img\b/i.test(html);
  }

  function matchesState(note, state) {
    if (!state) return true;
    if (state === "wrong") return wrong(note);
    if (state === "frequent") return frequent(note);
    return getStudyState(note) === state;
  }

  function matchesFilters(note) {
    return matchesQuery(note, ui.query) &&
      (!ui.importance || note.importance === ui.importance) &&
      (!ui.difficulty || note.difficulty === ui.difficulty) &&
      matchesState(note, ui.state) &&
      (!ui.dueOnly || due(note)) &&
      (!ui.starred ||
        (ui.starred === "starred" ? note.starred : !note.starred));
  }

  const SORT_OPTIONS = [
    ["updated", "最近修改"],
    ["relevance", "搜尋相關度"],
    ["stage-asc", "階段：新卡至高階"],
    ["stage-desc", "階段：高階至新卡"],
    ["newest", "最新加入"],
    ["oldest", "最早加入"],
    ["forgot-desc", "忘了次數最多"],
    ["frequent-first", "常錯優先"],
    ["due-first", "複習日期最早"]
  ];

  function dateTime(value) {
    const result = Date.parse(
      String(value || "").length === 10
        ? `${value}T12:00:00`
        : value || ""
    );
    return Number.isFinite(result) ? result : 0;
  }

  function sortNotes(notes, mode, query = "") {
    const list = [...notes];
    const stable = (a, b) =>
      dateTime(b.updatedAt) - dateTime(a.updatedAt) ||
      dateTime(b.createdAt) - dateTime(a.createdAt) ||
      idOf(a).localeCompare(idOf(b));

    const forgot = note => getLibraryForgotCount(note);

    list.sort((a, b) => {
      let difference = 0;

      switch (mode) {
        case "stage-asc":
          difference = Number(a.reviewStage || 0) -
            Number(b.reviewStage || 0);
          break;
        case "stage-desc":
          difference = Number(b.reviewStage || 0) -
            Number(a.reviewStage || 0);
          break;
        case "newest":
          difference = dateTime(b.createdAt) - dateTime(a.createdAt);
          break;
        case "oldest":
          difference = dateTime(a.createdAt) - dateTime(b.createdAt);
          break;
        case "forgot-desc":
          difference = forgot(b) - forgot(a);
          break;
        case "frequent-first":
          difference = Number(frequent(b)) - Number(frequent(a)) ||
            forgot(b) - forgot(a);
          break;
        case "due-first":
          difference = String(a.nextReviewDate || "9999-12-31")
            .localeCompare(String(b.nextReviewDate || "9999-12-31"));
          break;
        case "relevance":
          if (text(query)) {
            difference = getLibrarySearchScore(b, query) -
              getLibrarySearchScore(a, query);
          }
          break;
      }

      return difference || stable(a, b);
    });

    return list;
  }

  function options(values, selected) {
    return values.map(([value, label]) =>
      `<option value="${attr(value)}"${
        String(selected) === String(value) ? " selected" : ""
      }>${esc(label)}</option>`
    ).join("");
  }

  function field(label, name, values, selected) {
    return `
      <label class="cu-field">
        <span>${esc(label)}</span>
        <select data-cu-filter="${attr(name)}">
          ${options(values, selected)}
        </select>
      </label>
    `;
  }

  function previewCard(note, active = false) {
    const deck = getDeck(note.deckId);
    const question = getPlainPreviewFromHtml(note.questionHtml, 160);
    const fit = getStudyPreviewFitClassFinal(question);

    return `
      <button type="button"
        class="study-preview-card ${fit} ${active ? "active cu-current" : ""}"
        data-study-preview-note="${attr(note.id)}">
        <div class="study-preview-top">
          <span class="study-preview-dot"
            style="--dot-color:${attr(deck.color)}"></span>
          <span>${esc(deck.name)}</span>
        </div>
        <div class="study-preview-q">
          ${esc(question || "圖片卡片")}
        </div>
        <div class="study-preview-meta">
          ${active ? '<span class="study-preview-pill">正在學習</span>' : ""}
          <span class="study-preview-pill">
            ${esc(getStudyStateLabel(note))}
          </span>
          <span class="study-preview-pill">
            ${esc(getCurveStageLabel(note.reviewStage))}
          </span>
        </div>
      </button>
    `;
  }

  function activeNote() {
    const queued = studyState.notes?.[studyState.index];
    return findNote(queued?.id) || queued || null;
  }

  /*
   * 普通學習：搜尋全部卡片。
   * 隨機複習：僅搜尋當日固定題組內尚未完成的卡片。
   */
  function previewBase() {
    if (studyState.sourceType === "daily-random") {
      return studyState.notes || [];
    }
    return appState.notes;
  }

  function drawPreviewResults() {
    const current = activeNote();
    const pinned = $("cuPinned");
    const list = $("studyPreviewList");

    if (!pinned || !list) return;

    pinned.innerHTML = current
      ? `<div class="cu-caption">正在學習</div>${previewCard(current, true)}`
      : "";

    const candidates = sortNotes(
      previewBase().filter(note =>
        usable(note) &&
        idOf(note) !== idOf(current) &&
        matchesFilters(note)
      ),
      ui.sort,
      ui.query
    );

    list.innerHTML = candidates.length
      ? candidates.map(note => previewCard(note)).join("")
      : '<div class="study-preview-empty">沒有其他符合條件的卡片。</div>';

    const count = $("cuPreviewCount");
    if (count) count.textContent = `結果 ${candidates.length} 張`;
  }

  window.renderStudyPreviewRailFinal =
    renderStudyPreviewRailFinal = function () {
      const shell = document.querySelector(".study-shell");
      if (!shell) return;

      const rail = ensureStudyPreviewRailFinal();

      if (!studyState.active || !activeNote()) {
        rail.classList.add("hidden");
        shell.classList.remove("study-with-rail");
        rail.innerHTML = "";
        return;
      }

      shell.classList.add("study-with-rail");
      rail.classList.remove("hidden");

      const expanded = rail.querySelector("details")?.open || false;

      rail.innerHTML = `
        <div class="study-preview-head">
          <h4>卡片搜尋</h4>
          <span id="cuPreviewCount"></span>
        </div>

        <input id="cuStudySearch"
          class="study-preview-search"
          type="search"
          placeholder="搜尋問題、答案、筆記…"
          autocomplete="off"
          value="${attr(ui.query)}">

        <details class="cu-filter-panel" ${expanded ? "open" : ""}>
          <summary>篩選與排序</summary>
          <div class="cu-filter-grid">
            ${field("重要性", "importance", [
              ["", "全部"], ["high", "高"],
              ["medium", "中"], ["low", "低"]
            ], ui.importance)}
            ${field("難度", "difficulty", [
              ["", "全部"], ["hard", "困難"],
              ["medium", "中等"], ["easy", "容易"]
            ], ui.difficulty)}
            ${field("學習狀態", "state", [
              ["", "全部"], ["new", "新卡"],
              ["due", "未複習"], ["normal", "學習中"],
              ["mastered", "已熟記"], ["wrong", "錯題"],
              ["frequent", "常錯"]
            ], ui.state)}
            ${field("星號", "starred", [
              ["", "全部"], ["starred", "只看標星"],
              ["unstarred", "只看未標星"]
            ], ui.starred)}
            ${field("排序", "sort", SORT_OPTIONS, ui.sort)}
            <label class="cu-check">
              <input type="checkbox" data-cu-filter="dueOnly"
                ${ui.dueOnly ? "checked" : ""}>
              今日待複習（含新卡／錯題）
            </label>
          </div>
          <button type="button" class="ghost-btn" data-cu-reset>
            重設篩選
          </button>
        </details>

        <div id="cuPinned"></div>
        <div class="cu-caption">其他卡片</div>
        <div id="studyPreviewList" class="study-preview-list"></div>
      `;

      drawPreviewResults();
    };

  /*
   * 沿用最終穩定切卡函式；不移動原複習佇列。
   * 只有切換成功，才清空搜尋。
   */
  const baseJump = jumpStudyPreviewByNoteFinal;

  window.jumpStudyPreviewByNoteFinal =
    jumpStudyPreviewByNoteFinal = function (noteId) {
      if (studyInlineEditing) {
        showToast("請先儲存或取消編輯", "", "warn");
        return;
      }

      if (
        studyState.sourceType === "daily-random" &&
        !studyState.notes.some(note => idOf(note) === String(noteId))
      ) {
        showToast("這張卡不在今日題組內", "", "warn");
        return;
      }

      baseJump(noteId);

      if (idOf(activeNote()) === String(noteId)) {
        ui.query = "";
        creamyFinalPreviewState.query = "";

        const input = $("cuStudySearch");
        if (input) input.value = "";

        renderStudyPreviewRailFinal();
        $("studyPreviewRail")?.scrollTo({ top: 0 });
      }
    };

  /*
   * 新搜尋使用不同 ID，避免原本多層搜尋事件同時重畫。
   */
  window.addEventListener("input", event => {
    if (event.target.id !== "cuStudySearch") return;
    ui.query = event.target.value || "";
    if (!event.isComposing) drawPreviewResults();
  }, true);

  window.addEventListener("compositionend", event => {
    if (event.target.id !== "cuStudySearch") return;
    ui.query = event.target.value || "";
    drawPreviewResults();
  }, true);

  window.addEventListener("change", event => {
    const control = event.target.closest("[data-cu-filter]");
    if (!control) return;

    const name = control.dataset.cuFilter;
    ui[name] = control.type === "checkbox"
      ? control.checked : control.value;

    drawPreviewResults();
  }, true);

  /* ---------- 最近修改卡片 ---------- */

  function fingerprint(note) {
    const copy = { ...note };
    delete copy._mts;
    delete copy._flipped;
    return JSON.stringify(copy);
  }

  function resetSnapshot() {
    ui.snapshot = new Map(
      appState.notes.map(note => [idOf(note), fingerprint(note)])
    );
  }

  function detectChanges() {
    const changed = [];

    appState.notes.forEach(note => {
      const id = idOf(note);
      const value = fingerprint(note);

      if (ui.snapshot.has(id) && ui.snapshot.get(id) !== value) {
        changed.push(id);
      }

      ui.snapshot.set(id, value);
    });

    const known = new Set(appState.notes.map(idOf));
    for (const id of ui.snapshot.keys()) {
      if (!known.has(id)) ui.snapshot.delete(id);
    }

    if (changed.length) ui.recentId = changed[changed.length - 1];
  }

  function decorateRecent() {
    const list = els.notesList;
    if (!list) return;

    list.querySelectorAll("[data-context-note]").forEach(card => {
      const recent = card.dataset.contextNote === ui.recentId;
      card.classList.toggle("cu-recent-card", recent);

      card.querySelector(".cu-recent-label")?.remove();

      if (recent) {
        const label = document.createElement("span");
        label.className = "cu-recent-label";
        label.textContent = "剛修改";
        card.appendChild(label);
      }
    });

    let bar = $("cuRecentBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "cuRecentBar";
      bar.className = "cu-recent-bar";
      list.before(bar);
    }

    const note = findNote(ui.recentId);
    if (!note) {
      bar.hidden = true;
      return;
    }

    const visible = Array.from(
      list.querySelectorAll("[data-context-note]")
    ).some(card => card.dataset.contextNote === ui.recentId);

    bar.hidden = false;
    bar.innerHTML = `
      <span>最近修改：
        ${esc(getPlainPreviewFromHtml(note.questionHtml, 32))}
        ${visible ? "" : "（不符合目前篩選）"}
      </span>
      <button class="ghost-btn" type="button" data-cu-recent="open">
        繼續修改
      </button>
      <button class="ghost-btn" type="button" data-cu-recent="locate">
        定位
      </button>
      <button class="icon-btn" type="button"
        data-cu-recent="close" aria-label="關閉提示">✕</button>
    `;
  }

  const baseRequestSave = requestSave;
  requestSave = function (...args) {
    if (appState) detectChanges();
    return baseRequestSave.apply(this, args);
  };

  const baseRenderNotes = renderNotes;
  window.renderNotes = renderNotes = function (...args) {
    /*
     * 原 populateDeckSelects 會重建 Deck 選單；
     * 保留原選擇，避免重畫後無故返回全部 Deck。
     */
    const selectedDeck = els.filterDeck?.value || "";
    const result = baseRenderNotes.apply(this, args);

    if (els.filterDeck && !currentDeckWall) {
      els.filterDeck.value = selectedDeck;
    }

    decorateRecent();
    return result;
  };

  /* ---------- 每日紀錄與日曆 ---------- */

  function ensureProgress() {
    appState.progress ||= {};
    appState.progress.reviewDates ||= {};
    appState.progress.cuLearning ||= {};
    appState.progress.cuRandom ||= {};

    /*
     * 只有安裝升級後，才知道「沒有紀錄」代表未學習。
     * 更早的缺漏歷史不冒充已驗證的 0。
     */
    appState.progress.cuTrackingSince ||= todayStr();
  }

  function dateKey(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) {
      return value;
    }

    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime())
      ? formatDateLocal(parsed) : "";
  }

  function learningIds(day) {
    const ids = new Set(
      appState.progress.cuLearning?.[day] || []
    );

    appState.notes.forEach(note => {
      if ((note.reviewHistory || []).some(entry =>
        dateKey(entry.date) === day &&
        LEARNING_ACTIONS.has(entry.action)
      )) {
        ids.add(idOf(note));
      }
    });

    return ids;
  }

  function dayKnown(day) {
    return day >= appState.progress.cuTrackingSince;
  }

  function learned(day) {
    return learningIds(day).size;
  }

  function streakAt(day) {
    let count = 0;
    let cursor = day;

    while (learned(cursor) > 0 && count < 20000) {
      count += 1;
      cursor = addDays(cursor, -1);
    }

    return count;
  }

  function interrupted(day) {
    return day < todayStr() &&
      dayKnown(day) &&
      learned(day) === 0 &&
      learned(addDays(day, -1)) > 0;
  }

  function randomLabel(day) {
    const record = appState.progress.cuRandom?.[day];
    if (!record) return "未開始";
    if (!record.ids?.length) return "沒有可用題目";

    const completed = new Set(record.done || []);
    const count = record.ids.filter(id => completed.has(id)).length;

    return count === record.ids.length
      ? `已完成 ${count}/${record.ids.length}`
      : `進行中 ${count}/${record.ids.length}`;
  }

  function summary(day) {
    const amount = learned(day);
    const legacyCount = Number(
      appState.progress.reviewDates?.[day] || 0
    );

    const learnedLabel = day > todayStr()
      ? "尚未到日"
      : amount > 0
        ? `${amount} 張`
        : dayKnown(day)
          ? "0 張"
          : legacyCount > 0
            ? `舊紀錄 ${legacyCount} 次`
            : "無紀錄";

    const added = appState.notes.filter(
      note => dateKey(note.createdAt) === day
    ).length;

    return `
      <div class="cu-summary-grid">
        <div><span>已學習</span><strong>${esc(learnedLabel)}</strong></div>
        <div><span>新增卡片</span><strong>${added} 張</strong></div>
        <div><span>連續學習</span><strong>${
          day > todayStr() ? "—" : `${streakAt(day)} 天`
        }</strong></div>
        <div><span>是日隨機複習</span><strong>${esc(randomLabel(day))}</strong></div>
      </div>
      ${interrupted(day)
        ? '<p class="cu-break">⚠️ 該日中斷了學習</p>'
        : ""}
      ${!dayKnown(day)
        ? '<p class="soft-text">舊紀錄可能不完整；張數由仍保留的卡片歷史重建。新增數不包含已刪除卡片。</p>'
        : ""}
    `;
  }

  buildCalendarCell = function (date, muted) {
    const day = formatDateLocal(date);
    const amount = learned(day);
    const added = appState.notes.filter(
      note => dateKey(note.createdAt) === day
    ).length;

    const label = day > todayStr()
      ? "—"
      : amount > 0 || dayKnown(day) ? String(amount) : "無紀錄";

    return `
      <button type="button"
        class="calendar-day ${muted ? "muted" : ""}
          ${day === todayStr() ? "today" : ""}
          ${day === selectedCalendarDate ? "selected" : ""}"
        onclick="selectCalendarDate('${day}', ${date.getMonth()}, ${date.getFullYear()})">
        <div class="day-top"><strong>${date.getDate()}</strong></div>
        <div class="cu-day-main">
          <span>學習</span><strong>${esc(label)}</strong>
        </div>
        <div class="cu-day-added">新增 ${added}</div>
        ${interrupted(day) ? '<span class="cu-day-break">中斷</span>' : ""}
        ${appState.progress.cuRandom?.[day]
          ? `<span class="cu-day-random">${esc(randomLabel(day))}</span>`
          : ""}
      </button>
    `;
  };

  renderSelectedDateTasks = function () {
    els.selectedDateLabel.textContent =
      formatDisplayDate(selectedCalendarDate);
    els.selectedDateTasks.innerHTML = summary(selectedCalendarDate);
  };

  const baseStats = renderStats;
  renderStats = function () {
    baseStats();
    const today = todayStr();

    els.statDoneToday.textContent = learned(today);
    els.statStreak.textContent = learned(today)
      ? streakAt(today) : streakAt(addDays(today, -1));
  };

  /*
   * 保留原學習進度與評分規則；
   * 額外保存每日去重 ID，日後刪卡也不減去已記錄張數。
   */
  const baseReviewResult = applyReviewResultToNote;
  window.applyReviewResultToNote =
    applyReviewResultToNote = function (note, action, ...args) {
      const result = baseReviewResult.call(this, note, action, ...args);

      if (note && RATINGS.has(action)) {
        ensureProgress();
        const day = todayStr();
        const ids = new Set(appState.progress.cuLearning[day] || []);
        ids.add(idOf(note));
        appState.progress.cuLearning[day] = [...ids];
      }

      return result;
    };

  const baseManualReviewed = window.markNoteReviewedToday;
  if (typeof baseManualReviewed === "function") {
    window.markNoteReviewedToday = function (noteId) {
      const note = findNote(noteId);
      const wasDone = note?.lastCompletedDate === todayStr();
      const result = baseManualReviewed(noteId);

      if (note && !wasDone && note.lastCompletedDate === todayStr()) {
        const day = todayStr();
        const ids = new Set(appState.progress.cuLearning[day] || []);
        ids.add(String(noteId));
        appState.progress.cuLearning[day] = [...ids];
        requestSave("每日學習紀錄已更新");
        renderCalendar();
        renderStats();
      }

      return result;
    };
  }

  /* ---------- Deck 式今日複習 ---------- */

  function wallCard(note) {
    const deck = getDeck(note.deckId);
    const english = isEnglishModeEnabled(note.englishMode);

    return `
      <div class="wall-card creamy-card ${english ? "english-card-mode" : ""}"
        data-context-note="${attr(note.id)}"
        data-click-study-note="${attr(note.id)}">
        <div class="wall-card-top">
          <div class="wall-card-tags">
            <span class="mini-dot"
              style="--dot-color:${attr(deck.color)}"></span>
            <span>${esc(deck.name)}</span>
          </div>
          <div class="wall-card-actions">
            <button type="button"
              class="star-btn ${note.starred ? "active" : ""}"
              onclick="event.stopPropagation();toggleStar('${attr(note.id)}')"
              aria-label="標星">${note.starred ? "★" : "☆"}</button>
            ${english ? `
              <button type="button" class="card-speak-english-btn"
                data-note-id="${attr(note.id)}"
                onclick="event.stopPropagation();speakEnglishNote(this.dataset.noteId)"
                aria-label="朗讀英文">🔊</button>
            ` : ""}
          </div>
        </div>
        <div class="wall-title ${getFitClass(stripHtml(note.questionHtml))}">
          ${esc(getPlainPreviewFromHtml(note.questionHtml, 90) || "圖片卡片")}
        </div>
        <div class="wall-bottom-subtle">
          ${esc(getStudyStateLabel(note))}
        </div>
      </div>
    `;
  }

  renderReviewList = async function () {
    const list = appState.notes.filter(due);

    if (ui.reviewDeck && !getSubjectDeckOrderFinal()
      .some(deck => deck.id === ui.reviewDeck)) {
      ui.reviewDeck = "";
    }

    if (!ui.reviewDeck) {
      els.reviewList.className = "subject-grid";

      const decks = getSubjectDeckOrderFinal().filter(deck =>
        list.some(note => note.deckId === deck.id)
      );

      els.reviewList.innerHTML = decks.length
        ? decks.map(deck => {
          const count = list.filter(note => note.deckId === deck.id).length;
          return `
            <button type="button" class="subject-deck"
              style="--deck-color:${attr(deck.color)}"
              data-cu-review-deck="${attr(deck.id)}">
              <div class="subject-deck-top">
                <span class="deck-name">${esc(deck.name)}</span>
                <strong>${count}</strong>
              </div>
              <p>張待複習 · 點擊查看卡片</p>
            </button>
          `;
        }).join("")
        : '<div class="empty-state">今天沒有待複習內容。</div>';

      return;
    }

    const notes = sortNotes(
      list.filter(note => note.deckId === ui.reviewDeck),
      "due-first"
    );

    els.reviewList.className = "cu-review-container";
    els.reviewList.innerHTML = `
      <div class="cu-review-toolbar">
        <button type="button" class="ghost-btn" data-cu-review-back>
          ← 返回 Deck
        </button>
        <strong>${esc(getDeckName(ui.reviewDeck))} · ${notes.length} 張</strong>
        <button type="button" class="primary-btn" data-cu-review-start>
          開始這個 Deck 複習
        </button>
      </div>
      <div class="notes-wall">
        ${notes.length
          ? notes.map(wallCard).join("")
          : '<div class="empty-state">這個 Deck 今日已沒有待複習卡片。</div>'}
      </div>
    `;
  };

  function startReviewDeck(noteId = "") {
    const notes = appState.notes.filter(note =>
      due(note) &&
      (!ui.reviewDeck || note.deckId === ui.reviewDeck) &&
      usable(note)
    );

    const queue = sortNotes(notes, "due-first");
    const index = Math.max(0,
      queue.findIndex(note => idOf(note) === String(noteId))
    );

    enterStudyModeWithQueueFinal(
      queue, index, "today",
      ui.reviewDeck
        ? `${getDeckName(ui.reviewDeck)} · 今日複習`
        : "今日複習",
      { order: "due-first", viewMode: "flip", filter: "all", includeDone: "no" }
    );
  }

  /*
   * 比原 document capture 卡片點擊更早處理：
   * 從複習頁開卡，只進入到期卡佇列，而非整個 Deck。
   */
  window.addEventListener("click", event => {
    const card = event.target.closest("#reviewList [data-click-study-note]");
    if (!card || event.target.closest("button, select, a, img")) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    startReviewDeck(card.dataset.clickStudyNote);
  }, true);

  /* ---------- 每日隨機複習 ---------- */

  function dailyRecord() {
    ensureProgress();
    return appState.progress.cuRandom[todayStr()] || null;
  }

  function randomCandidates() {
    return appState.notes.filter(note =>
      usable(note) &&
      !note.mastered &&
      (!ui.randomDeck || note.deckId === ui.randomDeck) &&
      (
        (ui.randomDue && due(note)) ||
        (ui.randomHard && note.difficulty === "hard") ||
        (ui.randomWrong && (wrong(note) || frequent(note)))
      )
    );
  }

  function randomView() {
    const view = $("cuRandomView");
    if (!view) return;

    const record = dailyRecord();
    const finished = record &&
      record.ids.length > 0 &&
      record.ids.every(id => (record.done || []).includes(id));

    const deckOptions = [
      ["", "全部 Deck"],
      ...getSubjectDeckOrderFinal().map(deck => [deck.id, deck.name])
    ];

    view.innerHTML = `
      <section class="section-card creamy-card cu-random-card">
        <div class="cu-random-art" aria-hidden="true">🧈 🃏 ✨</div>
        <h2>是日隨機複習時間</h2>
        <p class="soft-text">巴士上、等人時，用幾分鐘溫習。</p>

        <div class="cu-random-controls">
          <label class="cu-field">
            <span>每日張數</span>
            <input id="cuRandomCount" type="number"
              min="1" max="200" step="1"
              value="${record ? record.requested : ui.randomCount}"
              ${record ? "disabled" : ""}>
          </label>

          <label class="cu-field">
            <span>Deck</span>
            <select id="cuRandomDeck" ${record ? "disabled" : ""}>
              ${options(deckOptions, record?.deckId ?? ui.randomDeck)}
            </select>
          </label>
        </div>

        <div class="cu-random-sources">
          ${[
            ["Due", "randomDue", "今日待複習"],
            ["Hard", "randomHard", "高難度"],
            ["Wrong", "randomWrong", "錯題／常錯"]
          ].map(([suffix, key, label]) => `
            <label class="cu-check">
              <input id="cuRandom${suffix}" type="checkbox"
                ${(record ? record.sources[key] : ui[key]) ? "checked" : ""}
                ${record ? "disabled" : ""}>
              ${label}
            </label>
          `).join("")}
        </div>

        <p class="cu-random-status">
          ${esc(randomLabel(todayStr()))}
        </p>

        ${record && record.ids.length < record.requested
          ? `<p class="soft-text">當日抽取時可用題目不足，實際抽取 ${record.ids.length} 張。</p>`
          : ""}

        <button type="button" class="primary-btn cu-random-start"
          data-cu-random-start ${finished ? "disabled" : ""}>
          ${finished ? "🎉 今日已完成" : record ? "繼續今日題組" : "✨ 抽取今日題組"}
        </button>

        <p class="soft-text">
          多個來源採「符合任何一項」。每天只抽一次；
          稍後再看、翻面及跳題不算完成。
        </p>
      </section>
    `;
  }

  async function startRandom() {
    let record = dailyRecord();

    if (!record) {
      const requested = Number($("cuRandomCount")?.value);

      if (!Number.isInteger(requested) || requested < 1 || requested > 200) {
        showToast("張數不正確", "請輸入 1 至 200 的整數。", "warn");
        return;
      }

      ui.randomCount = requested;
      ui.randomDeck = $("cuRandomDeck").value;
      ui.randomDue = $("cuRandomDue").checked;
      ui.randomHard = $("cuRandomHard").checked;
      ui.randomWrong = $("cuRandomWrong").checked;

      if (!ui.randomDue && !ui.randomHard && !ui.randomWrong) {
        showToast("請至少選擇一種來源", "", "warn");
        return;
      }

      const candidates = shuffleArray(randomCandidates());

      if (!candidates.length) {
        showToast("沒有符合條件的卡片", "可改選 Deck 或題目來源。", "warn");
        return;
      }

      record = {
        date: todayStr(),
        requested,
        deckId: ui.randomDeck,
        sources: {
          randomDue: ui.randomDue,
          randomHard: ui.randomHard,
          randomWrong: ui.randomWrong
        },
        ids: candidates.slice(0, requested).map(idOf),
        done: [],
        remaining: [],
        currentId: "",
        createdAt: Date.now()
      };

      record.remaining = [...record.ids];
      appState.progress.cuRandom[record.date] = record;

      requestSave("今日隨機題組已建立");
      await saveStateNow(appState);
    }

    const removed = record.ids.filter(id => !findNote(id));

    if (removed.length) {
      /*
       * 不補抽其他題；刪除卡片從本日有效題組移除。
       * 明確通知，而非偷偷當作答完。
       */
      record.ids = record.ids.filter(id => findNote(id));
      record.remaining = (record.remaining || []).filter(id => findNote(id));
      record.done = (record.done || []).filter(id => findNote(id));

      requestSave("已移除題組內刪除的卡片");
      showToast("題組已調整",
        `${removed.length} 張卡片已被刪除，沒有補抽其他卡片。`, "warn");
    }

    if (!record.ids.length) {
      randomView();
      showToast("今日題組已沒有有效卡片", "", "warn");
      return;
    }

    const done = new Set(record.done || []);
    const remaining = [
      ...(record.remaining || []),
      ...record.ids
    ].filter((id, index, all) =>
      record.ids.includes(id) &&
      !done.has(id) &&
      all.indexOf(id) === index
    );

    const queue = remaining.map(findNote).filter(Boolean);

    if (!queue.length) {
      randomView();
      showToast("今日隨機複習已完成", "", "success");
      return;
    }

    const index = Math.max(0,
      queue.findIndex(note => idOf(note) === record.currentId)
    );

    enterStudyModeWithQueueFinal(
      queue, index, "daily-random", "是日隨機複習時間",
      { order: "random", viewMode: "flip", filter: "all", includeDone: "yes" }
    );

    studyState.cuRandomDate = record.date;
    renderStudyMode();
    randomView();
    renderCalendar();
  }

  function saveRandomPosition() {
    if (studyState.sourceType !== "daily-random") return;

    const record = appState.progress.cuRandom?.[studyState.cuRandomDate];
    if (!record) return;

    const remaining = studyState.notes.map(idOf);
    const current = idOf(activeNote());

    if (
      JSON.stringify(record.remaining) === JSON.stringify(remaining) &&
      record.currentId === current
    ) return;

    record.remaining = remaining;
    record.currentId = current;
    requestSave("隨機複習位置已儲存");
  }

  const baseStudyRender = renderStudyMode;
  window.renderStudyMode = renderStudyMode = async function (...args) {
    const random = studyState.active &&
      studyState.sourceType === "daily-random";

    document.body.classList.toggle("cu-random-study", random);

    if (random) studyState.preferences.viewMode = "flip";

    const result = await baseStudyRender.apply(this, args);
    saveRandomPosition();
    return result;
  };

  const baseStudyAction = applyStudyAction;
  window.applyStudyAction = applyStudyAction = function (action) {
    const random = studyState.sourceType === "daily-random";
    const note = activeNote();

    if (random && studyState.cuRandomDate !== todayStr()) {
      showToast("已經跨日", "請離開，重新開始今日題組。", "warn");
      return;
    }

    if (studyInlineEditing) {
      return baseStudyAction(action);
    }

    const beforeCount = note?.reviewHistory?.length || 0;
    const result = baseStudyAction(action);

    if (!random || !note) return result;

    const record = appState.progress.cuRandom?.[studyState.cuRandomDate];
    if (!record) return result;

    if (
      RATINGS.has(action) &&
      (note.reviewHistory?.length || 0) > beforeCount
    ) {
      record.done = [...new Set([...(record.done || []), idOf(note)])];

      if (record.ids.every(id => record.done.includes(id))) {
        record.completedAt = Date.now();
      }
    }

    record.remaining = studyState.notes.map(idOf);
    record.currentId = idOf(activeNote());

    requestSave("今日隨機複習進度已儲存");

    /*
     * 額外立即提交本機儲存，減少手機切到背景前丟失最後一題。
     */
    void saveStateNow(appState);
    randomView();
    renderCalendar();
    renderStats();

    return result;
  };

  const baseCloseStudy = closeStudyMode;
  window.closeStudyMode = closeStudyMode = function (...args) {
    saveRandomPosition();
    document.body.classList.remove("cu-random-study");
    return baseCloseStudy.apply(this, args);
  };

  /* ---------- 頁面與手機入口 ---------- */

  const baseSwitch = switchView;
  window.switchView = switchView = function (view, ...args) {
    if (view !== "random") {
      $("cuRandomView")?.classList.remove("active");
      const result = baseSwitch.call(this, view, ...args);

      if (view === "review") renderReviewList();
      return result;
    }

    /*
     * 原 switchView 不認識 random；
     * 先透過既有 home 路徑同步手機工具列，再切新頁。
     */
    baseSwitch.call(this, "home");
    currentView = "random";

    [
      els.homeView, els.notesView, els.calendarView,
      els.reviewView, els.settingsView
    ].forEach(element => element.classList.remove("active"));

    $("cuRandomView").classList.add("active");
    els.pageTitle.textContent = "是日隨機複習時間";
    els.pageSubtitle.textContent = "每天一小輪，零碎時間也能溫習。";

    document.querySelectorAll(".nav-btn").forEach(button => {
      button.classList.toggle("active", button.dataset.view === "random");
    });

    randomView();
  };

  function installViews() {
    const nav = document.querySelector("nav.nav");
    const button = document.createElement("button");

    button.className = "nav-btn";
    button.dataset.view = "random";
    button.textContent = "是日隨機複習";
    button.addEventListener("click", () => switchView("random"));

    nav.insertBefore(button, nav.querySelector('[data-view="settings"]'));

    const view = document.createElement("section");
    view.id = "cuRandomView";
    view.className = "view";
    document.querySelector(".main-panel").appendChild(view);

    /*
     * 原 iPhone UI 隱藏側欄，且沒有日曆／複習入口。
     * 增加手機專用入口，不依賴被隱藏的側欄。
     */
    const mobile = document.createElement("nav");
    mobile.id = "cuMobileNav";
    mobile.setAttribute("aria-label", "手機頁面切換");
    mobile.innerHTML = `
      <button type="button" data-cu-view="home">首頁</button>
      <button type="button" data-cu-view="calendar">日曆</button>
      <button type="button" data-cu-view="review">複習</button>
      <button type="button" data-cu-view="random">🎲 隨機</button>
      <button type="button" data-cu-view="settings">設定</button>
    `;
    document.body.appendChild(mobile);

    els.todayTasksList?.closest(".section-card")?.remove();

    /*
     * 原 renderAll 仍會呼叫 renderTodayTasks：
     * 模組刪除後此函式必須停用，避免操作已移除的元素。
     */
    renderTodayTasks = function () {};
  }

  /* ---------- 新模組事件 ---------- */

  window.addEventListener("click", event => {
    const target = event.target;

    const mobile = target.closest("[data-cu-view]");
    if (mobile) {
      event.preventDefault();
      switchView(mobile.dataset.cuView);
      return;
    }

    if (target.closest("[data-cu-reset]")) {
      ui.importance = "";
      ui.difficulty = "";
      ui.state = "";
      ui.starred = "";
      ui.dueOnly = false;
      ui.sort = "updated";
      renderStudyPreviewRailFinal();
      return;
    }

    const recent = target.closest("[data-cu-recent]");
    if (recent) {
      const action = recent.dataset.cuRecent;

      if (action === "close") {
        ui.recentId = "";
        decorateRecent();
      } else if (action === "open") {
        openEditModal(ui.recentId);
      } else {
        const card = Array.from(
          els.notesList.querySelectorAll("[data-context-note]")
        ).find(element => element.dataset.contextNote === ui.recentId);

        if (card) {
          card.scrollIntoView({
            block: "center",
            behavior: document.body.classList.contains("reduce-motion")
              ? "auto" : "smooth"
          });
        } else {
          openEditModal(ui.recentId);
        }
      }
      return;
    }

    const deck = target.closest("[data-cu-review-deck]");
    if (deck) {
      ui.reviewDeck = deck.dataset.cuReviewDeck;
      renderReviewList();
      return;
    }

    if (target.closest("[data-cu-review-back]")) {
      ui.reviewDeck = "";
      renderReviewList();
      return;
    }

    if (target.closest("[data-cu-review-start]")) {
      startReviewDeck();
      return;
    }

    if (target.closest("[data-cu-random-start]")) {
      void startRandom();
    }
  }, true);

  /*
   * 初始化已保存的每日 ID，保留可恢復的歷史。
   */
  function seedHistory() {
    appState.notes.forEach(note => {
      (note.reviewHistory || []).forEach(entry => {
        const day = dateKey(entry.date);
        if (!day || !LEARNING_ACTIONS.has(entry.action)) return;

        const ids = new Set(appState.progress.cuLearning[day] || []);
        ids.add(idOf(note));
        appState.progress.cuLearning[day] = [...ids];
      });
    });
  }

  /*
   * 原 renderAll 及雲端拉取完成後，同步新頁面。
   * 拉取屬資料重建，不將所有雲端卡誤標為剛修改。
   */
  const baseRenderAll = renderAll;
  window.renderAll = renderAll = async function (...args) {
    ensureProgress();
    const result = await baseRenderAll.apply(this, args);
    randomView();
    return result;
  };

  let lastDay = "";

  function refreshDay() {
    const now = todayStr();
    if (now === lastDay) return;
    lastDay = now;

    ensureProgress();
    renderStats();
    renderCalendar();
    renderReviewList();
    randomView();
    updateTodayDateText();
  }

  creamyFinalWhenReady(() => {
    ensureProgress();
    seedHistory();
    resetSnapshot();
    installViews();

    lastDay = todayStr();
    requestSave("介面升級設定已儲存");
    void renderAll();

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        saveRandomPosition();

        if (dirty) {
          void saveStateNow(appState);
        }
      } else {
        refreshDay();
      }
    });

    setInterval(refreshDay, 30000);
  });
})();
