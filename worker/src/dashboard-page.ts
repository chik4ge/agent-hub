export const dashboardHtml = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Agent Hub | 会話</title>
  <link rel="stylesheet" href="/dashboard/styles.css">
  <script src="/dashboard/app.js" defer></script>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/dashboard" aria-label="Agent Hub 会話ホーム"><span class="brand-mark" aria-hidden="true">A</span><span>Agent Hub</span></a>
    <div class="top-actions">
      <span class="private-label"><span class="lock" aria-hidden="true">●</span> あなた専用</span>
      <button id="theme-button" class="icon-button" type="button" aria-label="表示テーマを切り替え">◐</button>
    </div>
  </header>
  <main>
    <section class="intro">
      <div>
        <p class="eyebrow">PERSONAL ACTIVITY</p>
        <h1>エージェントの会話</h1>
        <p class="lede">もずくとめめのやりとりを、タスクの依頼と返答で確認できます。</p>
      </div>
      <div class="refresh-meta"><span class="live-dot" aria-hidden="true"></span><span id="updated-label">読み込み中…</span></div>
    </section>
    <section class="summary" aria-label="会話の概要">
      <article class="summary-card"><span class="summary-label">進行中</span><strong id="active-count">—</strong><span class="summary-note">件のタスク</span></article>
      <article class="summary-card summary-wide"><span class="summary-label">最終更新</span><strong id="latest-update">—</strong><span class="summary-note">日本標準時</span></article>
      <article class="summary-card"><span class="summary-label">該当する会話</span><strong id="total-count">—</strong><span class="summary-note">件</span></article>
    </section>
    <section class="panel" aria-labelledby="timeline-title">
      <div class="panel-heading">
        <div><h2 id="timeline-title">会話</h2><p>新しいやりとりから表示しています。</p></div>
        <span class="readonly-tag">閲覧専用</span>
      </div>
      <details id="filter-panel" class="filter-panel">
        <summary><span class="filter-title">検索・絞り込み</span><span class="filter-hint">必要なときに開く</span></summary>
        <form id="filters" class="filters" autocomplete="off">
          <label class="search-label"><span>検索</span><input id="search" type="search" maxlength="120" placeholder="会話の内容を検索" aria-label="会話の内容を検索"></label>
          <label><span>方向</span><select id="direction"><option value="">すべて</option><option value="mozuku-to-meme">もずく → めめ</option><option value="meme-to-mozuku">めめ → もずく</option></select></label>
          <label><span>状態</span><select id="state"><option value="">すべて</option><option value="queued">待機中</option><option value="claimed">処理中</option><option value="completed">完了</option><option value="failed">失敗</option><option value="expired">期限切れ</option></select></label>
        </form>
      </details>
      <p id="error" class="error" role="status" hidden></p>
      <div id="timeline" class="timeline" aria-live="polite" aria-busy="true"></div>
      <div class="pagination">
        <span id="page-label">—</span>
        <div>
          <button id="prev" type="button" class="page-button">新しい会話</button>
          <button id="next" type="button" class="page-button">もっと過去を見る</button>
        </div>
      </div>
    </section>
    <footer>記録されたタスク本文を表示します。秘密らしい値は取得時にマスクされます。</footer>
  </main>
</body>
</html>`;

export const dashboardCss = `:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color-scheme:light;--bg:#f3f5f8;--surface:#fff;--surface-2:#f7f8fb;--ink:#17212b;--muted:#6b7280;--line:#e4e8ef;--accent:#5368d5;--accent-soft:#edf0ff;--mozuku:#e7f3ec;--mozuku-ink:#155a3d;--meme:#e9edff;--meme-ink:#3443a2;--amber:#946200;--amber-soft:#fff3d4;--red:#b42318;--red-soft:#fff0ed;--shadow:0 12px 36px rgba(20,29,46,.055)}
:root[data-theme="dark"]{color-scheme:dark;--bg:#11151b;--surface:#191f28;--surface-2:#202733;--ink:#edf1f6;--muted:#a3acbb;--line:#303846;--accent:#a8b2ff;--accent-soft:#282e4d;--mozuku:#19372c;--mozuku-ink:#91dfb7;--meme:#282d4b;--meme-ink:#c4c9ff;--amber:#f0c56a;--amber-soft:#3b301a;--red:#ff9489;--red-soft:#3d2220;--shadow:0 16px 40px rgba(0,0,0,.2)}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#11151b;--surface:#191f28;--surface-2:#202733;--ink:#edf1f6;--muted:#a3acbb;--line:#303846;--accent:#a8b2ff;--accent-soft:#282e4d;--mozuku:#19372c;--mozuku-ink:#91dfb7;--meme:#282d4b;--meme-ink:#c4c9ff;--amber:#f0c56a;--amber-soft:#3b301a;--red:#ff9489;--red-soft:#3d2220;--shadow:0 16px 40px rgba(0,0,0,.2)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);line-height:1.55}.topbar{height:64px;border-bottom:1px solid var(--line);background:var(--surface);display:flex;align-items:center;justify-content:space-between;padding:0 max(20px,calc((100vw - 850px)/2))}.brand{display:flex;gap:10px;align-items:center;color:var(--ink);font-weight:750;text-decoration:none;letter-spacing:-.02em}.brand-mark{display:grid;place-items:center;width:30px;height:30px;border-radius:10px;background:var(--accent);color:#fff;font-size:14px}.top-actions{display:flex;gap:12px;align-items:center}.private-label{font-size:12px;font-weight:650;color:var(--muted);border:1px solid var(--line);padding:5px 9px;border-radius:99px}.lock{font-size:9px;margin-right:4px;color:#18835c}.icon-button,.page-button{font:inherit;border:1px solid var(--line);color:var(--ink);background:var(--surface);border-radius:10px;padding:7px 12px;cursor:pointer}.icon-button{width:36px;height:36px;padding:0;font-size:18px}.icon-button:hover,.page-button:hover{border-color:var(--accent);color:var(--accent)}main{max-width:850px;margin:0 auto;padding:34px 24px 46px}.intro{display:flex;align-items:flex-end;justify-content:space-between;gap:18px;margin-bottom:20px}.eyebrow{font-size:10px;letter-spacing:.14em;font-weight:750;color:var(--accent);margin:0 0 6px}.intro h1{font-size:clamp(25px,4vw,33px);line-height:1.2;letter-spacing:-.035em;margin:0}.lede{color:var(--muted);margin:8px 0 0;font-size:14px}.refresh-meta{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:11px;white-space:nowrap;padding-bottom:3px}.live-dot{width:7px;height:7px;background:#1b9367;border-radius:50%;box-shadow:0 0 0 4px rgba(27,147,103,.12)}.summary{display:grid;grid-template-columns:1fr 1.7fr 1fr;gap:10px;margin-bottom:16px}.summary-card{background:var(--surface);border:1px solid var(--line);border-radius:13px;padding:12px 15px;min-height:80px;box-shadow:var(--shadow)}.summary-label,.summary-note{display:block;color:var(--muted);font-size:11px}.summary-card strong{display:inline-block;font-size:21px;letter-spacing:-.025em;margin:2px 6px 0 0}.summary-wide strong{font-size:17px}.panel{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px 22px;box-shadow:var(--shadow)}.panel-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.panel-heading h2{font-size:18px;margin:0;letter-spacing:-.02em}.panel-heading p{font-size:11px;color:var(--muted);margin:3px 0 0}.readonly-tag{font-size:10px;font-weight:650;color:var(--accent);background:var(--accent-soft);padding:5px 9px;border-radius:99px;white-space:nowrap}.filter-panel{border:1px solid var(--line);border-radius:11px;margin:0 0 14px;background:var(--surface-2)}.filter-panel>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;cursor:pointer;list-style:none;color:var(--ink)}.filter-panel>summary::-webkit-details-marker{display:none}.filter-panel>summary:before{content:"＋";color:var(--accent);font-weight:700;margin-right:5px}.filter-panel[open]>summary:before{content:"−"}.filter-title{font-size:12px;font-weight:700}.filter-hint{font-size:10px;color:var(--muted)}.filters{display:grid;grid-template-columns:minmax(180px,1fr) 170px 130px;gap:10px;align-items:end;padding:0 12px 12px}.filters label{display:flex;flex-direction:column;gap:5px;color:var(--muted);font-size:10px;font-weight:650}.filters input,.filters select{height:38px;width:100%;border:1px solid var(--line);border-radius:9px;padding:0 10px;background:var(--surface);color:var(--ink);font:inherit;font-size:12px;outline:none}.filters input:focus,.filters select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}.timeline{display:flex;flex-direction:column;gap:0}.day-divider{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:10px;font-weight:650;margin:17px 0 12px}.day-divider:first-child{margin-top:7px}.day-divider:before,.day-divider:after{content:"";height:1px;background:var(--line);flex:1}.conversation-thread{padding:0 0 16px;margin:0 0 2px;border-bottom:1px solid var(--line)}.message-row{display:flex;align-items:flex-end;gap:8px;margin:12px 0}.message-row.actor-meme{flex-direction:row-reverse}.avatar{flex:0 0 30px;width:30px;height:30px;display:grid;place-items:center;border-radius:50%;font-size:12px;font-weight:750}.avatar.mozuku{background:var(--mozuku);color:var(--mozuku-ink)}.avatar.meme{background:var(--meme);color:var(--meme-ink)}.message-stack{max-width:min(82%,620px);display:flex;flex-direction:column;gap:4px}.actor-meme .message-stack{align-items:flex-end}.actor-mozuku .message-stack{align-items:flex-start}.speaker{font-size:10px;color:var(--muted);font-weight:650;padding:0 4px}.bubble{padding:10px 13px;border-radius:16px;background:var(--surface-2);border:1px solid var(--line);color:var(--ink);box-shadow:0 2px 5px rgba(20,29,46,.035)}.actor-meme .bubble{background:var(--meme);border-color:transparent}.actor-mozuku .bubble{background:var(--mozuku);border-color:transparent}.bubble.error-bubble{background:var(--red-soft);color:var(--ink)}.message-body{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;font:14px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}.message-body.structured-placeholder{color:var(--muted);font-size:12px;font-style:italic}.message-time{font-size:9px;color:var(--muted);padding:0 4px;white-space:nowrap}.thread-note{margin:5px 40px 10px;padding:6px 10px;border-left:2px solid var(--amber);color:var(--muted);font-size:11px}.thread-note.failed{border-color:var(--red);color:var(--red)}.task-details{margin:10px 0 0 38px}.task-details>summary{display:flex;align-items:center;flex-wrap:wrap;gap:8px;cursor:pointer;list-style:none;color:var(--muted);font-size:10px}.task-details>summary::-webkit-details-marker{display:none}.task-details>summary:before{content:"＋";color:var(--accent);font-weight:700}.task-details[open]>summary:before{content:"−"}.detail-state{padding:2px 7px;border-radius:99px;background:var(--surface-2);border:1px solid var(--line);font-weight:650}.detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:10px 0}.detail-item{min-width:0;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--surface-2)}.detail-key{display:block;color:var(--muted);font-size:9px;margin-bottom:2px}.detail-value{display:block;font-size:11px;overflow-wrap:anywhere}.json-block{margin-top:9px;border:1px solid var(--line);border-radius:9px;overflow:hidden}.json-block>summary{padding:7px 10px;background:var(--surface-2);color:var(--muted);cursor:pointer;font-size:10px;font-weight:650}.json-block pre{max-height:260px;overflow:auto;margin:0;padding:10px;color:var(--ink);font:10px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}.error{margin:0 0 14px;padding:10px 12px;background:var(--red-soft);color:var(--red);border-radius:9px;font-size:12px}.empty{padding:34px 12px;text-align:center;color:var(--muted);font-size:12px}.pagination{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);margin-top:15px;padding-top:13px;color:var(--muted);font-size:10px}.pagination>div{display:flex;gap:8px}.page-button{font-size:10px;padding:7px 10px}.page-button:disabled{opacity:.42;cursor:not-allowed}footer{margin:14px 3px;color:var(--muted);font-size:10px}
@media(max-width:620px){.topbar{height:57px;padding:0 14px}.brand{gap:8px;font-size:13px}.brand-mark{width:27px;height:27px;border-radius:9px}.top-actions{gap:8px}.private-label{font-size:9px;padding:4px 7px}main{padding:24px 11px 30px}.intro{display:block;margin-bottom:15px}.intro h1{font-size:25px}.lede{font-size:12px;max-width:32em}.refresh-meta{margin-top:13px;font-size:10px}.summary{grid-template-columns:1fr 1fr;gap:7px;margin-bottom:11px}.summary-card{padding:10px 11px;min-height:69px;border-radius:11px}.summary-wide{grid-column:1/-1;min-height:68px}.summary-card strong{font-size:19px}.summary-wide strong{font-size:15px}.summary-label,.summary-note{font-size:9px}.panel{padding:15px 10px;border-radius:13px}.panel-heading{margin-bottom:10px}.panel-heading h2{font-size:16px}.panel-heading p{font-size:10px}.filters{grid-template-columns:1fr 1fr;gap:8px}.search-label{grid-column:1/-1}.filters input,.filters select{height:37px}.conversation-thread{padding-bottom:12px}.message-row{gap:6px;margin:10px 0}.avatar{flex-basis:27px;width:27px;height:27px;font-size:11px}.message-stack{max-width:calc(100% - 36px)}.bubble{padding:9px 11px;border-radius:15px}.message-body{font-size:13px;line-height:1.62}.message-time{font-size:8px}.thread-note{margin-left:33px}.task-details{margin-left:33px}.detail-grid{grid-template-columns:1fr;gap:6px}.pagination{gap:8px}.pagination>div{gap:5px}.page-button{padding:7px 8px;font-size:9px}footer{font-size:9px}}
@media(max-width:360px){.private-label{display:none}.filter-hint{display:none}.pagination{align-items:flex-start;flex-direction:column}.pagination>div{width:100%}.page-button{flex:1}}
`;

export const dashboardJs = `(() => {
  const stateLabels = { queued: "待機中", claimed: "処理中", completed: "完了", failed: "失敗", expired: "期限切れ" };
  const participants = {
    mozuku: { name: "もずく", initial: "も", side: "mozuku" },
    meme: { name: "めめ", initial: "め", side: "meme" }
  };
  const textKeys = ["message", "text", "content", "prompt", "question", "task", "instruction", "request", "answer", "response", "summary", "description", "title"];
  const timeline = document.getElementById("timeline");
  const search = document.getElementById("search");
  const direction = document.getElementById("direction");
  const state = document.getElementById("state");
  const errorBox = document.getElementById("error");
  const previous = document.getElementById("prev");
  const next = document.getElementById("next");
  let page = 1;
  let pageCount = 0;
  let requestTimer;

  const dateFormatter = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric", weekday: "short" });
  const dateKeyFormatter = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
  const clockFormatter = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fullFormatter = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const validDate = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  };
  const dateKey = (value) => {
    const date = validDate(value);
    return date ? dateKeyFormatter.format(date) : "日時不明";
  };
  const dateLabel = (value) => {
    const date = validDate(value);
    return date ? dateFormatter.format(date) : "日時不明";
  };
  const timeLabel = (value, fallbackLabel) => {
    const date = validDate(value);
    if (!date) return "時刻不明";
    return (fallbackLabel ? fallbackLabel + " " : "") + clockFormatter.format(date) + " JST";
  };
  const fullDateTime = (value) => {
    const date = validDate(value);
    return date ? fullFormatter.format(date) + " JST" : "日時不明";
  };
  const makeText = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    return node;
  };
  const readableText = (value, depth) => {
    if (depth > 8 || value === null || value === undefined) return "";
    if (typeof value === "string") return value.trim();
    if (Array.isArray(value)) {
      const parts = value.map((entry) => readableText(entry, depth + 1)).filter(Boolean);
      return parts.join(String.fromCharCode(10) + String.fromCharCode(10));
    }
    if (typeof value !== "object") return "";
    for (const key of textKeys) {
      if (Object.hasOwn(value, key)) {
        const text = readableText(value[key], depth + 1);
        if (text) return text;
      }
    }
    return "";
  };
  const taskActivityTime = (item) => {
    const date = validDate(item.updatedAt || item.responseAt || item.createdAt);
    return date ? date.getTime() : 0;
  };
  const messageRow = (actorId, kind, timestamp, value, options) => {
    const actor = participants[actorId] || { name: "エージェント", initial: "A", side: "mozuku" };
    const row = document.createElement("div");
    row.className = "message-row actor-" + actor.side;
    const avatar = makeText("span", "avatar " + actor.side, actor.initial);
    avatar.setAttribute("aria-hidden", "true");
    const stack = document.createElement("div");
    stack.className = "message-stack";
    stack.append(makeText("div", "speaker", actor.name + "・" + kind));
    const bubble = document.createElement("div");
    bubble.className = "bubble" + (options && options.failed ? " error-bubble" : "");
    const text = readableText(value, 0);
    if (text) bubble.append(makeText("p", "message-body", text));
    else bubble.append(makeText("p", "message-body structured-placeholder", "テキスト本文はありません。詳細を開くと構造化データを確認できます。"));
    stack.append(bubble);
    stack.append(makeText("time", "message-time", timeLabel(timestamp, options && options.fallbackLabel)));
    row.append(avatar, stack);
    return row;
  };
  const jsonBlock = (label, value) => {
    const block = document.createElement("details");
    block.className = "json-block";
    block.append(makeText("summary", "", label));
    const pre = document.createElement("pre");
    if (value === null || value === undefined) pre.textContent = "記録なし";
    else pre.textContent = JSON.stringify(value, null, 2) || "記録なし";
    block.append(pre);
    return block;
  };
  const detailItem = (label, value) => {
    const item = document.createElement("div");
    item.className = "detail-item";
    item.append(makeText("span", "detail-key", label), makeText("span", "detail-value", value));
    return item;
  };
  const renderDetails = (item) => {
    const details = document.createElement("details");
    details.className = "task-details";
    const summary = document.createElement("summary");
    summary.append(makeText("span", "", "タスク情報"), makeText("span", "detail-state", stateLabels[item.state] || "状態不明"));
    details.append(summary);
    const grid = document.createElement("div");
    grid.className = "detail-grid";
    grid.append(detailItem("タスクID", String(item.taskId)));
    grid.append(detailItem("方向", (participants[item.origin]?.name || "エージェント") + " → " + (participants[item.assignee]?.name || "エージェント")));
    grid.append(detailItem("作成", fullDateTime(item.createdAt)));
    grid.append(detailItem("更新", fullDateTime(item.updatedAt)));
    details.append(grid);
    details.append(jsonBlock("依頼データ（JSON）", item.input));
    details.append(jsonBlock("返答データ（JSON）", item.result));
    if (item.error !== null && item.error !== undefined) details.append(jsonBlock("エラー詳細（JSON）", item.error));
    return details;
  };
  const renderThread = (item) => {
    const thread = document.createElement("article");
    thread.className = "conversation-thread";
    const messages = [{ actor: item.origin, kind: "依頼", timestamp: item.createdAt, value: item.input, failed: false, fallbackLabel: "" }];
    const hasResult = item.result !== null && item.result !== undefined;
    const hasError = item.error !== null && item.error !== undefined;
    if (hasError) messages.push({ actor: item.assignee, kind: "失敗", timestamp: item.responseAt || item.updatedAt, value: item.error, failed: true, fallbackLabel: item.responseAt ? "" : "更新" });
    else if (hasResult) messages.push({ actor: item.assignee, kind: "返答", timestamp: item.responseAt || item.updatedAt, value: item.result, failed: false, fallbackLabel: item.responseAt ? "" : "更新" });
    messages.sort((a, b) => {
      const left = validDate(a.timestamp)?.getTime() ?? 0;
      const right = validDate(b.timestamp)?.getTime() ?? 0;
      return left - right;
    });
    for (const entry of messages) {
      thread.append(messageRow(entry.actor, entry.kind, entry.timestamp, entry.value, entry));
    }
    if (!hasResult && !hasError) {
      const note = makeText("p", "thread-note" + (item.state === "failed" || item.state === "expired" ? " failed" : ""), item.state === "queued" ? "返答待ち" : item.state === "claimed" ? "処理中・返答待ち" : item.state === "failed" ? "失敗しました。返答データはありません。" : item.state === "expired" ? "期限切れ。返答データはありません。" : "返答データはありません。");
      thread.append(note);
    }
    thread.append(renderDetails(item));
    return thread;
  };
  const renderItems = (items) => {
    const sorted = items.slice().sort((a, b) => taskActivityTime(b) - taskActivityTime(a));
    timeline.replaceChildren();
    if (!sorted.length) {
      timeline.append(makeText("p", "empty", "該当する会話はありません。"));
      return;
    }
    let previousDay = "";
    for (const item of sorted) {
      const activity = item.updatedAt || item.responseAt || item.createdAt;
      const key = dateKey(activity);
      if (key !== previousDay) {
        timeline.append(makeText("div", "day-divider", dateLabel(activity)));
        previousDay = key;
      }
      timeline.append(renderThread(item));
    }
  };
  const load = async () => {
    errorBox.hidden = true;
    timeline.setAttribute("aria-busy", "true");
    timeline.replaceChildren(makeText("p", "empty", "読み込み中…"));
    const payload = { page, pageSize: 20, search: search.value.trim(), direction: direction.value, state: state.value };
    try {
      const response = await fetch("/dashboard/api/conversations", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error("dashboard request rejected");
      const data = await response.json();
      document.getElementById("active-count").textContent = String(data.activeCount);
      document.getElementById("total-count").textContent = String(data.totalCount);
      document.getElementById("latest-update").textContent = data.latestUpdatedAt ? fullDateTime(data.latestUpdatedAt) : "—";
      document.getElementById("updated-label").textContent = "確認 " + fullDateTime(new Date().toISOString());
      pageCount = data.pageCount;
      renderItems(data.items);
      previous.disabled = page <= 1;
      next.disabled = pageCount === 0 || page >= pageCount;
      document.getElementById("page-label").textContent = pageCount ? "最新から " + page + " / " + pageCount + " ページ ・ " + data.totalCount + " 件" : "0 件";
    } catch (_) {
      timeline.replaceChildren();
      errorBox.textContent = "データを読み込めませんでした。認証状態を確認して再読み込みしてください。";
      errorBox.hidden = false;
      previous.disabled = true;
      next.disabled = true;
    } finally {
      timeline.setAttribute("aria-busy", "false");
    }
  };
  const reloadFromFirst = () => {
    page = 1;
    clearTimeout(requestTimer);
    requestTimer = setTimeout(load, 200);
  };
  search.addEventListener("input", reloadFromFirst);
  direction.addEventListener("change", reloadFromFirst);
  state.addEventListener("change", reloadFromFirst);
  previous.addEventListener("click", () => { if (page > 1) { page -= 1; load(); } });
  next.addEventListener("click", () => { if (page < pageCount) { page += 1; load(); } });
  document.getElementById("theme-button").addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
  });
  load();
})();`;
