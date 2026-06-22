/* ============================================================
   N2 刷题 主逻辑
   ============================================================ */

const STORE_KEY = "n2quiz_v1";

/* ---------- 本地存储 ---------- */
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.progress) return s;
  } catch (e) {}
  return { progress: {}, wrong: {}, settings: { count: 10, immediate: true }, stats: { answered: 0, correct: 0 } };
}
function saveState() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
let state = loadState();
if (!state.settings) state.settings = { count: 10, immediate: true };
if (!state.stats) state.stats = { answered: 0, correct: 0 };
if (!state.plan) state.plan = { startTs: null, done: {} };

/* ---------- 构建完整题库（内置题 + 自动生成）---------- */
function buildPool() {
  const pool = QUESTIONS.concat(
    typeof MORE_QUESTIONS !== "undefined" ? MORE_QUESTIONS : [],
    typeof TRICKY_QUESTIONS !== "undefined" ? TRICKY_QUESTIONS : [],
    typeof EXTRA_QUESTIONS !== "undefined" ? EXTRA_QUESTIONS : [],
    typeof HARD_QUESTIONS !== "undefined" ? HARD_QUESTIONS : [],
    typeof EXPERT_QUESTIONS !== "undefined" ? EXPERT_QUESTIONS : [],
    typeof LISTENING !== "undefined" ? LISTENING : []
  );

  // 排序题：合成 q（题面框架）便于结果/错题本通用显示
  [].concat(
    typeof ORDER !== "undefined" ? ORDER : [],
    typeof HARD_ORDER !== "undefined" ? HARD_ORDER : [],
    typeof EXPERT_ORDER !== "undefined" ? EXPERT_ORDER : []
  ).forEach(o => {
    pool.push({ ...o, q: o.q || ((o.before || "") + "　＿＿＿＿　" + (o.after || "")) });
  });

  // 由高频词汇自动生成「読音」「意味」题
  VOCAB.forEach((v, i) => {
    // 読音题
    const readDistract = pickDistractors(VOCAB.filter(x => x.k !== v.k), 3, x => x.k);
    const readOpts = shuffleKeep([v.k, ...readDistract], v.k);
    pool.push({
      id: "av_r_" + i, cat: "vocab", sub: "語彙(自動)",
      q: `「<b>${v.w}</b>」の読み方は？`,
      opts: readOpts.opts, ans: readOpts.ans,
      exp: `「${v.w}（${v.k}）」＝${v.m}。${v.ex ? "例：" + v.ex : ""}`
    });
    // 意味题
    const meanDistract = pickDistractors(VOCAB.filter(x => x.m !== v.m), 3, x => x.m);
    const meanOpts = shuffleKeep([v.m, ...meanDistract], v.m);
    pool.push({
      id: "av_m_" + i, cat: "vocab", sub: "語彙(自動)",
      q: `「<b>${v.w}（${v.k}）</b>」の意味は？`,
      opts: meanOpts.opts, ans: meanOpts.ans,
      exp: `「${v.w}」＝${v.m}。${v.ex ? "例：" + v.ex : ""}`
    });
  });

  // 由高频语法自动生成「意味」题
  GRAMMAR.forEach((g, i) => {
    const distract = pickDistractors(GRAMMAR.filter(x => x.m !== g.m), 3, x => x.m);
    const o = shuffleKeep([g.m, ...distract], g.m);
    pool.push({
      id: "ag_m_" + i, cat: "grammar", sub: "文法(自動)",
      q: `文型「<b>${g.p}</b>」の意味として最も近いものは？`,
      opts: o.opts, ans: o.ans,
      exp: `「${g.p}」＝${g.m}。例：${g.ex}`
    });
  });

  return pool;
}
function pickDistractors(arr, n, getter) {
  const vals = [...new Set(arr.map(getter))];
  shuffleArr(vals);
  return vals.slice(0, n);
}
function shuffleArr(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[a[i], a[j]] = [a[j], a[i]]; } return a; }
// 打乱选项并返回新答案下标
function shuffleKeep(opts, correctVal) {
  const arr = opts.slice(); shuffleArr(arr);
  return { opts: arr, ans: arr.indexOf(correctVal) };
}

let POOL = buildPool();
const byId = {}; POOL.forEach(q => byId[q.id] = q);

/* ---------- 语音合成（听力朗读，离线使用系统日语语音）---------- */
let jaVoice = null;
function loadVoice() {
  if (!("speechSynthesis" in window)) return;
  const vs = speechSynthesis.getVoices();
  jaVoice = vs.find(v => v.lang && v.lang.toLowerCase().startsWith("ja")) || null;
}
if ("speechSynthesis" in window) { loadVoice(); speechSynthesis.onvoiceschanged = loadVoice; }
function speak(text) {
  if (!("speechSynthesis" in window)) { alert("当前浏览器不支持语音合成，请用 Safari 或 Chrome 打开。"); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "ja-JP"; u.rate = 0.9;
  if (jaVoice) u.voice = jaVoice;
  speechSynthesis.speak(u);
}
function stopSpeak() { if ("speechSynthesis" in window) speechSynthesis.cancel(); }

/* ---------- 选题算法：偏向没做过 / 做错的，避免老是同一批 ---------- */
function selectQuestions(cat, count) {
  // “综合”不含听力和排序题（交互不同，单独成模块）
  let candidates = POOL.filter(q => cat === "all" ? (q.cat !== "listening" && q.cat !== "order") : q.cat === cat);
  const now = Date.now();
  // 计算权重
  const weighted = candidates.map(q => {
    const p = state.progress[q.id] || { s: 0, c: 0, t: 0 };
    let w = 1;
    if (p.s === 0) w = 6;                         // 没做过的最优先
    else {
      const acc = p.c / p.s;
      w = 1 + (1 - acc) * 4;                       // 正确率越低权重越高
      const days = (now - p.t) / 86400000;
      w += Math.min(days, 30) * 0.15;             // 越久没碰到越优先
    }
    if (state.wrong[q.id] && !state.wrong[q.id].mastered) w += 5; // 错题加权
    return { q, w };
  });
  // 加权随机不放回抽样
  const picked = [];
  const poolCopy = weighted.slice();
  while (picked.length < count && poolCopy.length) {
    const total = poolCopy.reduce((s, x) => s + x.w, 0);
    let r = Math.random() * total, idx = 0;
    for (; idx < poolCopy.length; idx++) { r -= poolCopy[idx].w; if (r <= 0) break; }
    picked.push(poolCopy[idx].q);
    poolCopy.splice(idx, 1);
  }
  return picked;
}

/* ---------- 测验状态 ---------- */
let session = null; // {list, i, score, mode}

function startQuiz(cat, mode, countOverride) {
  const count = countOverride || state.settings.count;
  let list;
  if (mode === "wrong") {
    list = Object.keys(state.wrong).filter(id => !state.wrong[id].mastered && byId[id])
      .map(id => byId[id]);
    shuffleArr(list);
    list = list.slice(0, Math.max(count, list.length > 30 ? 30 : list.length));
    if (!list.length) { alert("错题本是空的，先去刷几道题吧！"); return; }
  } else {
    list = selectQuestions(cat, count);
  }
  // 每次重新打乱选项顺序，避免“背位置”（排序题没有 opts，跳过）
  list = list.map(q => {
    if (q.cat === "order") return { ...q };
    const correctVal = q.opts[q.ans];
    const sk = shuffleKeep(q.opts, correctVal);
    return { ...q, opts: sk.opts, ans: sk.ans };
  });
  session = { list, i: 0, score: 0, mode: mode || cat, answers: [] };
  show("quiz");
  renderQuestion();
}

function renderQuestion() {
  stopSpeak();
  const q = session.list[session.i];
  const total = session.list.length;
  document.getElementById("quizProgress").textContent = `第 ${session.i + 1} / ${total} 题`;
  document.getElementById("quizBar").style.width = ((session.i) / total * 100) + "%";
  const catName = { vocab: "文字・語彙", grammar: "文法", reading: "読解", listening: "聴解", order: "文法（並べ替え）" }[q.cat] || q.cat;
  document.getElementById("quizTag").textContent = `${catName}　${q.sub || ""}`;
  const passEl = document.getElementById("quizPassage");

  if (q.cat === "order") {
    passEl.style.display = "block";
    passEl.innerHTML = `<div class="order-hint">タップして片段を正しい順番に並べてください。空欄をタップで取り消せます（★は3番目）。</div>`;
    const sh = q.parts.slice(); shuffleArr(sh); q._shuffled = sh;
    orderState = { q, slots: [null, null, null, null], submitted: false };
    renderOrderUI(q);
    document.getElementById("quizExp").style.display = "none";
    document.getElementById("nextBtn").style.display = "none";
    return;
  }

  if (q.cat === "listening") {
    passEl.style.display = "block";
    passEl.innerHTML = `
      <div class="audio-box">
        <button type="button" class="play-btn" id="playBtn">▶ 播放音频</button>
        <button type="button" class="ghost" id="scriptBtn">显示原文</button>
      </div>
      <div class="script" id="scriptText" style="display:none">${q.script.replace(/\n/g, "<br>")}</div>`;
  } else if (q.passage) {
    passEl.style.display = "block";
    passEl.innerHTML = q.passage;
  } else {
    passEl.style.display = "none";
    passEl.innerHTML = "";
  }
  document.getElementById("quizQuestion").innerHTML = q.q;
  const optBox = document.getElementById("quizOptions");
  optBox.innerHTML = "";
  q.opts.forEach((opt, idx) => {
    const b = document.createElement("button");
    b.className = "opt";
    b.innerHTML = `<span class="optnum">${idx + 1}</span>${opt}`;
    b.onclick = () => answer(idx);
    optBox.appendChild(b);
  });
  document.getElementById("quizExp").style.display = "none";
  document.getElementById("nextBtn").style.display = "none";

  if (q.cat === "listening") {
    document.getElementById("playBtn").onclick = () => speak(q.script);
    document.getElementById("scriptBtn").onclick = function () {
      const st = document.getElementById("scriptText");
      const showIt = st.style.display === "none";
      st.style.display = showIt ? "block" : "none";
      this.textContent = showIt ? "隐藏原文" : "显示原文";
    };
    setTimeout(() => speak(q.script), 400); // 自动播一次（部分浏览器需先交互）
  }
}

// 通用记账：更新进度、统计、错题本、本组成绩
function recordResult(q, correct) {
  const p = state.progress[q.id] || { s: 0, c: 0, t: 0 };
  p.s++; if (correct) p.c++; p.t = Date.now();
  state.progress[q.id] = p;
  state.stats.answered++; if (correct) state.stats.correct++;
  if (!correct) {
    state.wrong[q.id] = state.wrong[q.id] || { addedAt: Date.now(), mastered: false };
    state.wrong[q.id].mastered = false;
  } else if (state.wrong[q.id] && session.mode === "wrong") {
    state.wrong[q.id].mastered = true;
  }
  if (correct) session.score++;
  session.answers.push({ id: q.id, correct });
  saveState();
}

function answer(idx) {
  const q = session.list[session.i];
  const correct = idx === q.ans;
  recordResult(q, correct);

  // 显示反馈
  const btns = document.querySelectorAll("#quizOptions .opt");
  btns.forEach((b, i) => {
    b.disabled = true;
    if (i === q.ans) b.classList.add("right");
    if (i === idx && !correct) b.classList.add("wrong");
  });
  const exp = document.getElementById("quizExp");
  exp.style.display = "block";
  exp.innerHTML = `<div class="${correct ? "fb-ok" : "fb-ng"}">${correct ? "✓ 正解！" : "✗ 不正解"}</div><div class="exptext">${q.exp || ""}</div>`;
  document.getElementById("nextBtn").style.display = "inline-block";
  document.getElementById("nextBtn").textContent = session.i + 1 >= session.list.length ? "查看结果" : "下一题 →";
}

function nextQuestion() {
  session.i++;
  if (session.i >= session.list.length) { showResult(); }
  else renderQuestion();
}

function showResult() {
  document.getElementById("quizBar").style.width = "100%";
  const total = session.list.length;
  const pct = Math.round(session.score / total * 100);
  let msg = pct >= 90 ? "🎉 すばらしい！" : pct >= 70 ? "👍 いい調子！" : pct >= 50 ? "💪 もう少し！" : "📚 復習しよう！";
  document.getElementById("resultBody").innerHTML = `
    <div class="bigscore">${session.score} / ${total}</div>
    <div class="scorepct">正解率 ${pct}%　${msg}</div>
    <div class="rev-list">${session.answers.map((a, i) => {
      const q = byId[a.id] || session.list[i];
      return `<div class="rev-item ${a.correct ? "ok" : "ng"}">
        <span>${a.correct ? "✓" : "✗"}</span>
        <span class="rev-q">${(q.q || "").replace(/<[^>]+>/g, "")}</span></div>`;
    }).join("")}</div>`;
  show("result");
}

/* ---------- 错题本页面 ---------- */
function renderWrong() {
  const ids = Object.keys(state.wrong).filter(id => byId[id]);
  const active = ids.filter(id => !state.wrong[id].mastered);
  const box = document.getElementById("wrongList");
  document.getElementById("wrongCount").textContent = active.length;
  if (!active.length) { box.innerHTML = `<p class="empty">还没有错题，去刷题吧！😊</p>`; return; }
  box.innerHTML = active.map(id => {
    const q = byId[id];
    const catName = { vocab: "文字・語彙", grammar: "文法", reading: "読解", listening: "聴解", order: "文法（並べ替え）" }[q.cat] || q.cat;
    const ansText = q.cat === "order"
      ? (q.before || "") + q.parts.join("") + (q.after || "")
      : q.opts[q.ans];
    return `<div class="wrong-card">
      <div class="wc-tag">${catName}　${q.sub || ""}</div>
      ${q.passage ? `<div class="wc-passage">${q.passage}</div>` : ""}
      ${q.script ? `<button class="mini" onclick="speak(byId['${id}'].script)">▶ 播放</button>
        <div class="wc-passage">${q.script.replace(/\n/g, "<br>")}</div>` : ""}
      <div class="wc-q">${q.cat === "order" ? "【並べ替え】" : q.q}</div>
      <div class="wc-ans">正解：${ansText}</div>
      <div class="wc-exp">${q.exp || ""}</div>
      <button class="mini" onclick="masterOne('${id}')">已掌握 ✓</button>
    </div>`;
  }).join("");
}
function masterOne(id) { if (state.wrong[id]) { state.wrong[id].mastered = true; saveState(); renderWrong(); } }

/* ---------- 学习页面（高频语法 / 词汇）---------- */
function renderStudy(tab) {
  document.querySelectorAll("#study .subtab").forEach(t => t.classList.remove("active"));
  document.getElementById("st-" + tab).classList.add("active");
  const box = document.getElementById("studyBody");
  if (tab === "grammar") {
    box.innerHTML = `<div class="study-grid">` + GRAMMAR.map(g =>
      `<div class="study-card"><div class="sc-head">${g.p}</div>
       <div class="sc-mean">${g.m}</div>
       <div class="sc-ex">${g.ex}</div></div>`).join("") + `</div>`;
  } else {
    box.innerHTML = `<div class="study-grid">` + VOCAB.map(v =>
      `<div class="study-card"><div class="sc-head">${v.w} <span class="sc-kana">${v.k}</span></div>
       <div class="sc-mean">${v.m}</div>
       ${v.ex ? `<div class="sc-ex">${v.ex}</div>` : ""}</div>`).join("") + `</div>`;
  }
}

/* ---------- 统计页面 ---------- */
function renderStats() {
  const totalQ = POOL.length;
  const seen = Object.keys(state.progress).length;
  const acc = state.stats.answered ? Math.round(state.stats.correct / state.stats.answered * 100) : 0;
  const wrongActive = Object.keys(state.wrong).filter(id => byId[id] && !state.wrong[id].mastered).length;
  document.getElementById("statsBody").innerHTML = `
    <div class="stat-grid">
      <div class="stat-box"><div class="stat-num">${totalQ}</div><div class="stat-lbl">题库总题数</div></div>
      <div class="stat-box"><div class="stat-num">${seen}</div><div class="stat-lbl">已练习题数</div></div>
      <div class="stat-box"><div class="stat-num">${state.stats.answered}</div><div class="stat-lbl">累计作答</div></div>
      <div class="stat-box"><div class="stat-num">${acc}%</div><div class="stat-lbl">累计正确率</div></div>
      <div class="stat-box"><div class="stat-num">${wrongActive}</div><div class="stat-lbl">待复习错题</div></div>
      <div class="stat-box"><div class="stat-num">${Math.round(seen / totalQ * 100)}%</div><div class="stat-lbl">题库覆盖率</div></div>
    </div>
    <button class="danger" onclick="resetAll()">清空所有记录</button>`;
}
function resetAll() {
  if (confirm("确定清空所有做题记录、错题本和统计吗？此操作不可恢复。")) {
    state = { progress: {}, wrong: {}, settings: state.settings, stats: { answered: 0, correct: 0 } };
    saveState(); renderStats(); alert("已清空。");
  }
}

/* ---------- 排序题 文の組み立て 交互 ---------- */
let orderState = null;
function renderOrderUI(q) {
  const slotsHtml = q.parts.map((_, i) => {
    const ci = orderState.slots[i];
    const txt = ci === null ? "" : q._shuffled[ci];
    let cls = ci === null ? "empty" : "filled";
    if (orderState.submitted) cls += (txt === q.parts[i]) ? " ok" : " ng";
    const star = i === 2 ? `<span class="ostar">★</span>` : "";
    return `<span class="oslot ${cls}" onclick="removeSlot(${i})">${star}${txt || "　　"}</span>`;
  }).join(" ");
  const frame = `<div class="order-frame">${q.before || ""} ${slotsHtml} ${q.after || ""}</div>`;
  document.getElementById("quizQuestion").innerHTML = frame;

  const trayHtml = q._shuffled.map((t, ci) => {
    const used = orderState.slots.includes(ci);
    return `<button class="ochip ${used ? "used" : ""}" ${used || orderState.submitted ? "disabled" : ""} onclick="placeChip(${ci})">${t}</button>`;
  }).join("");
  const filled = orderState.slots.every(s => s !== null);
  const submitBtn = orderState.submitted ? "" :
    `<button class="primary order-submit" ${filled ? "" : "disabled"} onclick="submitOrder()">确定</button>`;
  document.getElementById("quizOptions").innerHTML = `<div class="order-tray">${trayHtml}</div>${submitBtn}`;
}
function placeChip(ci) {
  if (!orderState || orderState.submitted) return;
  const empty = orderState.slots.indexOf(null);
  if (empty === -1) return;
  orderState.slots[empty] = ci;
  renderOrderUI(orderState.q);
}
function removeSlot(i) {
  if (!orderState || orderState.submitted) return;
  if (orderState.slots[i] === null) return;
  orderState.slots[i] = null;
  renderOrderUI(orderState.q);
}
function submitOrder() {
  if (!orderState || orderState.submitted) return;
  if (orderState.slots.some(s => s === null)) return;
  const q = orderState.q;
  orderState.submitted = true;
  const userArr = orderState.slots.map(ci => q._shuffled[ci]);
  const correct = userArr.every((t, i) => t === q.parts[i]);
  recordResult(q, correct);
  renderOrderUI(q);
  const full = (q.before || "") + q.parts.join("") + (q.after || "");
  const exp = document.getElementById("quizExp");
  exp.style.display = "block";
  exp.innerHTML = `<div class="${correct ? "fb-ok" : "fb-ng"}">${correct ? "✓ 正解！" : "✗ 不正解"}</div>
    <div class="exptext"><b>正しい順序：</b>${full}<br>${q.exp || ""}</div>`;
  const nb = document.getElementById("nextBtn");
  nb.style.display = "inline-block";
  nb.textContent = session.i + 1 >= session.list.length ? "查看结果" : "下一题 →";
}

/* ---------- 两周学习计划 ----------
   第一周：词汇·语法题库（文字語彙 + 文法）
   第二周：读解·听力题库（読解 + 聴解），穿插错题复习
   task.act：'quiz'(cat,n) | 'wrong' | 'study'(tab)
*/
const PLAN = [
  // ===== 第一周：词汇 · 语法 =====
  { wk:1, d:1, focus:"启动 · 高频词汇", tasks:[
    { t:"通读「高频词汇」表，标记不认识的", act:"study", tab:"vocab" },
    { t:"文字・語彙 练习 15 题", act:"quiz", cat:"vocab", n:15 } ] },
  { wk:1, d:2, focus:"词汇巩固", tasks:[
    { t:"文字・語彙 练习 15 题", act:"quiz", cat:"vocab", n:15 },
    { t:"错题重练（清掉今天的错题）", act:"wrong" } ] },
  { wk:1, d:3, focus:"启动 · 高频语法", tasks:[
    { t:"通读「高频语法」50 条", act:"study", tab:"grammar" },
    { t:"文法 练习 15 题", act:"quiz", cat:"grammar", n:15 } ] },
  { wk:1, d:4, focus:"语法巩固", tasks:[
    { t:"文法 练习 15 题", act:"quiz", cat:"grammar", n:15 },
    { t:"错题重练", act:"wrong" } ] },
  { wk:1, d:5, focus:"词汇+语法+排序", tasks:[
    { t:"文字・語彙 练习 10 题", act:"quiz", cat:"vocab", n:10 },
    { t:"文法 练习 10 题", act:"quiz", cat:"grammar", n:10 },
    { t:"文の組み立て（排序）10 题", act:"quiz", cat:"order", n:10 } ] },
  { wk:1, d:6, focus:"易错专攻", tasks:[
    { t:"综合练习 20 题（含易错题）", act:"quiz", cat:"all", n:20 },
    { t:"错题重练到清空", act:"wrong" } ] },
  { wk:1, d:7, focus:"第一周周测", tasks:[
    { t:"复习「高频语法」", act:"study", tab:"grammar" },
    { t:"综合测验 20 题", act:"quiz", cat:"all", n:20 },
    { t:"错题全部消化", act:"wrong" } ] },
  // ===== 第二周：读解 · 听力 =====
  { wk:2, d:8, focus:"听力启动", tasks:[
    { t:"聴解 练习 10 题（课题/要点理解）", act:"quiz", cat:"listening", n:10 },
    { t:"听力错题重听", act:"wrong" } ] },
  { wk:2, d:9, focus:"读解启动", tasks:[
    { t:"読解 练习（短文理解）", act:"quiz", cat:"reading", n:7 },
    { t:"错题重练", act:"wrong" } ] },
  { wk:2, d:10, focus:"听力 · 即时应答", tasks:[
    { t:"聴解 练习 10 题（概要/即时应答）", act:"quiz", cat:"listening", n:10 },
    { t:"読解 练习", act:"quiz", cat:"reading", n:5 } ] },
  { wk:2, d:11, focus:"读解+语法回炉", tasks:[
    { t:"読解 练习", act:"quiz", cat:"reading", n:7 },
    { t:"复习「高频语法」", act:"study", tab:"grammar" } ] },
  { wk:2, d:12, focus:"听力强化", tasks:[
    { t:"聴解 全题型 15 题", act:"quiz", cat:"listening", n:15 },
    { t:"错题重练", act:"wrong" } ] },
  { wk:2, d:13, focus:"全科模拟", tasks:[
    { t:"综合模拟 20 题（词汇/语法/读解）", act:"quiz", cat:"all", n:20 },
    { t:"聴解 10 题", act:"quiz", cat:"listening", n:10 } ] },
  { wk:2, d:14, focus:"考前总复习", tasks:[
    { t:"错题全部清空", act:"wrong" },
    { t:"综合测验 20 题", act:"quiz", cat:"all", n:20 },
    { t:"聴解 10 题", act:"quiz", cat:"listening", n:10 } ] },
];

function planTaskKey(d, i) { return "d" + d + "t" + i; }
function currentPlanDay() {
  if (!state.plan.startTs) return 0;
  const n = Math.floor((Date.now() - state.plan.startTs) / 86400000) + 1;
  return Math.max(1, Math.min(14, n));
}
function startPlan() {
  state.plan.startTs = Date.now();
  saveState(); renderPlan();
}
function resetPlan() {
  if (confirm("重置学习计划？打卡记录会清空（做题记录保留）。")) {
    state.plan = { startTs: null, done: {} }; saveState(); renderPlan();
  }
}
function togglePlanTask(d, i) {
  const k = planTaskKey(d, i);
  state.plan.done[k] = !state.plan.done[k];
  saveState(); renderPlan();
}
function runPlanTask(d, i) {
  const task = PLAN.find(p => p.d === d).tasks[i];
  if (task.act === "quiz") startQuiz(task.cat, task.cat === "all" ? "all" : null, task.n);
  else if (task.act === "wrong") startQuiz("all", "wrong");
  else if (task.act === "study") { show("study"); renderStudy(task.tab); }
}
function renderPlan() {
  const box = document.getElementById("planBody");
  const started = !!state.plan.startTs;
  const today = currentPlanDay();
  const totalTasks = PLAN.reduce((s, p) => s + p.tasks.length, 0);
  const doneTasks = Object.keys(state.plan.done).filter(k => state.plan.done[k]).length;
  const pct = Math.round(doneTasks / totalTasks * 100);

  let head = `<div class="plan-head">
    <div class="plan-info">
      <div class="plan-title">14 天 N2 冲刺计划</div>
      <div class="plan-sub">第一周 词汇·语法　|　第二周 读解·听力</div>
    </div>
    ${started
      ? `<button class="ghost" onclick="resetPlan()">重置计划</button>`
      : `<button class="primary plan-start" onclick="startPlan()">▶ 开始计划</button>`}
  </div>
  <div class="plan-prog">完成度 ${doneTasks}/${totalTasks}　${pct}%
    <div class="barwrap"><div class="bar" style="width:${pct}%"></div></div>
  </div>`;

  function weekBlock(wk, title) {
    const days = PLAN.filter(p => p.wk === wk);
    return `<div class="week-title">${title}</div>` + days.map(p => {
      const isToday = started && p.d === today;
      const dayDone = p.tasks.every((_, i) => state.plan.done[planTaskKey(p.d, i)]);
      const dateStr = started ? new Date(state.plan.startTs + (p.d - 1) * 86400000).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "";
      return `<div class="day-card ${isToday ? "today" : ""} ${dayDone ? "done" : ""}">
        <div class="day-head">
          <span class="day-no">Day ${p.d}</span>
          ${dateStr ? `<span class="day-date">${dateStr}</span>` : ""}
          <span class="day-focus">${p.focus}</span>
          ${isToday ? `<span class="today-tag">今天</span>` : ""}
        </div>
        ${p.tasks.map((task, i) => {
          const k = planTaskKey(p.d, i);
          const checked = state.plan.done[k];
          return `<div class="task-row ${checked ? "checked" : ""}">
            <label class="task-check"><input type="checkbox" ${checked ? "checked" : ""} onchange="togglePlanTask(${p.d},${i})"><span>${task.t}</span></label>
            <button class="task-go" onclick="runPlanTask(${p.d},${i})">练习 →</button>
          </div>`;
        }).join("")}
      </div>`;
    }).join("");
  }

  box.innerHTML = head
    + weekBlock(1, "🔴🔵 第一周 · 词汇 · 语法")
    + weekBlock(2, "🟢 第二周 · 读解 · 听力");
}

/* ---------- 页面切换 ---------- */
function show(id) {
  stopSpeak();
  document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
  document.getElementById(id).classList.add("active");
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
  const nav = document.querySelector(`.nav-btn[data-screen="${id}"]`);
  if (nav) nav.classList.add("active");
  if (id === "wrong") renderWrong();
  if (id === "stats") renderStats();
  if (id === "plan") renderPlan();
  if (id === "home") updateHomeStats();
  window.scrollTo(0, 0);
}

/* ---------- 初始化 ---------- */
function init() {
  // 导航
  document.querySelectorAll(".nav-btn").forEach(b => b.onclick = () => {
    const sc = b.dataset.screen;
    if (sc === "study") { show("study"); renderStudy("grammar"); }
    else show(sc);
  });
  // 首页开始按钮
  document.querySelectorAll("[data-start]").forEach(b => b.onclick = () => startQuiz(b.dataset.start, b.dataset.start === "wrong" ? "wrong" : null));
  document.getElementById("nextBtn").onclick = nextQuestion;
  document.getElementById("againBtn").onclick = () => startQuiz(session.mode === "wrong" ? "all" : session.mode, session.mode === "wrong" ? null : null);
  document.getElementById("homeBtn").onclick = () => show("home");
  document.getElementById("quitBtn").onclick = () => { if (confirm("退出当前练习？进度已保存。")) show("home"); };
  // 学习子标签
  document.getElementById("st-grammar").onclick = () => renderStudy("grammar");
  document.getElementById("st-vocab").onclick = () => renderStudy("vocab");
  // 设置
  const cntSel = document.getElementById("countSel");
  cntSel.value = state.settings.count;
  cntSel.onchange = () => { state.settings.count = parseInt(cntSel.value); saveState(); };
  updateHomeStats();
  show("home");
}
function updateHomeStats() {
  const seen = Object.keys(state.progress).length;
  const wrongActive = Object.keys(state.wrong).filter(id => byId[id] && !state.wrong[id].mastered).length;
  document.getElementById("homePoolCount").textContent = POOL.length;
  document.getElementById("homeSeen").textContent = seen;
  document.getElementById("homeWrong").textContent = wrongActive;
}
document.addEventListener("DOMContentLoaded", init);
