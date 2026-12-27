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
    <a class="brand" href="/dashboard" aria-label="Agent Hub 会話ホーム"><span class="brand-mark">A</span><span>Agent Hub</span></a>
    <div class="top-actions"><span class="private-label"><span class="lock" aria-hidden="true">●</span> あなた専用</span><button id="theme-button" class="icon-button" type="button" aria-label="表示テーマを切り替え">◐</button></div>
  </header>
  <main>
    <section class="intro"><div><p class="eyebrow">PERSONAL ACTIVITY</p><h1>エージェントの会話</h1><p class="lede">もずくとめめのタスクと返答を、時系列で確認できます。</p></div><div class="refresh-meta"><span class="live-dot"></span><span id="updated-label">読み込み中…</span></div></section>
    <section class="summary" aria-label="会話の概要">
      <article class="summary-card"><span class="summary-label">進行中</span><strong id="active-count">—</strong><span class="summary-note">件のタスク</span></article>
      <article class="summary-card summary-wide"><span class="summary-label">最終更新</span><strong id="latest-update">—</strong><span class="summary-note">JST</span></article>
      <article class="summary-card"><span class="summary-label">表示中</span><strong id="total-count">—</strong><span class="summary-note">件</span></article>
    </section>
    <section class="panel">
      <div class="filter-heading"><div><h2>会話タイムライン</h2><p>入力と返答をタスク単位で表示します。</p></div><span class="readonly-tag">閲覧専用</span></div>
      <form id="filters" class="filters" autocomplete="off">
        <label class="search-label"><span>検索</span><input id="search" type="search" maxlength="120" placeholder="会話の内容を検索" aria-label="会話の内容を検索"></label>
        <label><span>方向</span><select id="direction"><option value="">すべて</option><option value="mozuku-to-meme">もずく → めめ</option><option value="meme-to-mozuku">めめ → もずく</option></select></label>
        <label><span>状態</span><select id="state"><option value="">すべて</option><option value="queued">待機中</option><option value="claimed">処理中</option><option value="completed">完了</option><option value="failed">失敗</option><option value="expired">期限切れ</option></select></label>
      </form>
      <p id="error" class="error" role="status" hidden></p>
      <div id="timeline" class="timeline" aria-live="polite"></div>
      <div class="pagination"><span id="page-label">—</span><div><button id="prev" type="button" class="page-button">前へ</button><button id="next" type="button" class="page-button">次へ</button></div></div>
    </section>
    <footer>内容はAgent Hubのタスク記録から取得しています。文字列中の秘密らしい値は表示時に一部マスクされます。</footer>
  </main>
</body>
</html>`;

export const dashboardCss = `:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color-scheme:light;--bg:#f5f6f8;--surface:#fff;--surface-2:#f7f8fa;--ink:#17212b;--muted:#667085;--line:#e5e8ed;--accent:#5b69d8;--accent-soft:#eef0ff;--green:#16845b;--green-soft:#e8f7f0;--amber:#956300;--amber-soft:#fff4d9;--red:#b42318;--red-soft:#fff0ed;--shadow:0 12px 36px rgba(20,29,46,.06)}
:root[data-theme="dark"]{color-scheme:dark;--bg:#101318;--surface:#191e26;--surface-2:#202631;--ink:#edf1f6;--muted:#a0aaba;--line:#303846;--accent:#a8b0ff;--accent-soft:#292e4d;--green:#65d2a4;--green-soft:#1b362c;--amber:#f0c56a;--amber-soft:#3b301a;--red:#ff9489;--red-soft:#3d2220;--shadow:0 16px 40px rgba(0,0,0,.22)}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#101318;--surface:#191e26;--surface-2:#202631;--ink:#edf1f6;--muted:#a0aaba;--line:#303846;--accent:#a8b0ff;--accent-soft:#292e4d;--green:#65d2a4;--green-soft:#1b362c;--amber:#f0c56a;--amber-soft:#3b301a;--red:#ff9489;--red-soft:#3d2220;--shadow:0 16px 40px rgba(0,0,0,.22)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);line-height:1.55}.topbar{height:68px;border-bottom:1px solid var(--line);background:var(--surface);display:flex;align-items:center;justify-content:space-between;padding:0 max(24px,calc((100vw - 1100px)/2))}.brand{display:flex;gap:11px;align-items:center;color:var(--ink);font-weight:750;text-decoration:none;letter-spacing:-.02em}.brand-mark{display:grid;place-items:center;width:30px;height:30px;border-radius:10px;background:var(--accent);color:#fff;font-size:15px}.top-actions{display:flex;gap:16px;align-items:center}.private-label{font-size:12px;font-weight:650;color:var(--muted);border:1px solid var(--line);padding:5px 9px;border-radius:99px}.lock{display:inline-block;font-size:9px;margin-right:4px;color:var(--green)}.icon-button,.page-button{font:inherit;border:1px solid var(--line);color:var(--ink);background:var(--surface);border-radius:9px;padding:7px 12px;cursor:pointer}.icon-button{width:36px;height:36px;padding:0;font-size:18px}.icon-button:hover,.page-button:hover{border-color:var(--accent);color:var(--accent)}main{max-width:1100px;margin:0 auto;padding:44px 24px 54px}.intro{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:27px}.eyebrow{font-size:10px;letter-spacing:.14em;font-weight:750;color:var(--accent);margin:0 0 7px}.intro h1{font-size:clamp(27px,4vw,36px);line-height:1.2;letter-spacing:-.035em;margin:0}.lede{color:var(--muted);margin:10px 0 0;font-size:14px}.refresh-meta{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:12px;white-space:nowrap;padding-bottom:4px}.live-dot{width:7px;height:7px;background:var(--green);border-radius:50%;box-shadow:0 0 0 4px var(--green-soft)}.summary{display:grid;grid-template-columns:1fr 2fr 1fr;gap:13px;margin-bottom:23px}.summary-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px;min-height:110px;box-shadow:var(--shadow)}.summary-label,.summary-note{display:block;color:var(--muted);font-size:12px}.summary-card strong{display:inline-block;font-size:25px;letter-spacing:-.025em;margin:4px 7px 0 0}.summary-wide strong{font-size:20px}.panel{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:24px;box-shadow:var(--shadow)}.filter-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.filter-heading h2{font-size:19px;margin:0;letter-spacing:-.02em}.filter-heading p{font-size:12px;color:var(--muted);margin:4px 0 0}.readonly-tag{font-size:11px;font-weight:650;color:var(--accent);background:var(--accent-soft);padding:5px 9px;border-radius:99px;white-space:nowrap}.filters{display:grid;grid-template-columns:minmax(180px,1fr) 190px 150px;gap:12px;align-items:end;padding:19px 0 20px}.filters label{display:flex;flex-direction:column;gap:6px;color:var(--muted);font-size:11px;font-weight:650}.filters input,.filters select{height:40px;width:100%;border:1px solid var(--line);border-radius:9px;padding:0 11px;background:var(--surface);color:var(--ink);font:inherit;font-size:13px;outline:none}.filters input:focus,.filters select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}.timeline{display:flex;flex-direction:column;gap:13px}.conversation{border:1px solid var(--line);border-radius:13px;overflow:hidden;background:var(--surface)}.conversation-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 15px;background:var(--surface-2);border-bottom:1px solid var(--line)}.conversation-route{font-weight:700;font-size:13px}.conversation-meta{font-size:11px;color:var(--muted);margin-top:2px}.task-ref{font:11px ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--muted);margin-left:8px}.state{display:inline-flex;align-items:center;border-radius:99px;padding:3px 9px;font-size:11px;font-weight:700;white-space:nowrap}.state-queued{background:var(--amber-soft);color:var(--amber)}.state-claimed{background:var(--accent-soft);color:var(--accent)}.state-completed{background:var(--green-soft);color:var(--green)}.state-failed,.state-expired{background:var(--red-soft);color:var(--red)}.message{padding:14px 16px 16px}.message+.message{border-top:1px solid var(--line)}.message-title{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px;font-size:12px;font-weight:700}.message-time{font-size:11px;font-weight:450;color:var(--muted)}.message pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto;color:var(--ink);font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace}.message-empty{font-size:12px;color:var(--muted);font-style:italic}.error{margin:0 0 16px;padding:11px 13px;background:var(--red-soft);color:var(--red);border-radius:9px;font-size:13px}.empty{padding:38px 12px;text-align:center;color:var(--muted);font-size:13px}.pagination{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);margin-top:18px;padding-top:15px;color:var(--muted);font-size:12px}.pagination>div{display:flex;gap:8px}.page-button{font-size:12px;padding:7px 12px}.page-button:disabled{opacity:.42;cursor:not-allowed}footer{margin:16px 5px;color:var(--muted);font-size:11px}
@media(max-width:700px){.topbar{height:60px;padding:0 17px}main{padding:29px 14px 35px}.intro{display:block;margin-bottom:21px}.refresh-meta{margin-top:17px}.summary{grid-template-columns:1fr 1fr;gap:9px}.summary-card{padding:13px;min-height:97px}.summary-wide{grid-column:1/-1;min-height:87px}.summary-card strong{font-size:22px}.summary-wide strong{font-size:18px}.panel{padding:17px 13px;border-radius:13px}.filters{grid-template-columns:1fr 1fr;gap:10px}.search-label{grid-column:1/-1}.conversation-head{padding:11px 12px}.message{padding:12px}.conversation-route{font-size:12px}.task-ref{display:block;margin:2px 0 0}.message-time{font-size:10px}.private-label{font-size:10px}.top-actions{gap:10px}}`;

export const dashboardJs = `(() => {
  const stateLabels = { queued: "待機中", claimed: "処理中", completed: "完了", failed: "失敗", expired: "期限切れ" };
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
  const dateText = (value) => value ? new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";
  const makeText = (tag, className, value) => { const node = document.createElement(tag); if (className) node.className = className; node.textContent = value; return node; };
  const message = (label, timestamp, value) => {
    const block = document.createElement("section"); block.className = "message";
    const title = document.createElement("div"); title.className = "message-title";
    title.append(makeText("span", "", label), makeText("time", "message-time", dateText(timestamp) + " JST"));
    block.append(title);
    if (value === null || value === undefined) block.append(makeText("p", "message-empty", "返答はまだありません"));
    else block.append(makeText("pre", "", JSON.stringify(value, null, 2)));
    return block;
  };
  const renderItem = (item) => {
    const card = document.createElement("article"); card.className = "conversation";
    const header = document.createElement("div"); header.className = "conversation-head";
    const left = document.createElement("div");
    const from = item.origin === "mozuku" ? "もずく" : "めめ";
    const to = item.assignee === "meme" ? "めめ" : "もずく";
    left.append(makeText("div", "conversation-route", from + " → " + to));
    left.append(makeText("div", "conversation-meta", dateText(item.createdAt) + " JST"));
    left.append(makeText("span", "task-ref", "task " + String(item.taskId).slice(0, 8)));
    const badge = makeText("span", "state state-" + item.state, stateLabels[item.state] || item.state);
    header.append(left, badge); card.append(header);
    card.append(message("依頼", item.createdAt, item.input));
    const response = item.result !== null ? item.result : item.error;
    card.append(message(item.error !== null ? "エラー" : "返答", item.responseAt || item.updatedAt, response));
    return card;
  };
  const load = async () => {
    errorBox.hidden = true; timeline.replaceChildren(makeText("p", "empty", "読み込み中…"));
    const payload = { page, pageSize: 20, search: search.value.trim(), direction: direction.value, state: state.value };
    try {
      const response = await fetch("/dashboard/api/conversations", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error("dashboard request rejected");
      const data = await response.json();
      document.getElementById("active-count").textContent = String(data.activeCount);
      document.getElementById("total-count").textContent = String(data.totalCount);
      document.getElementById("latest-update").textContent = dateText(data.latestUpdatedAt);
      document.getElementById("updated-label").textContent = "更新 " + dateText(new Date().toISOString()) + " JST";
      pageCount = data.pageCount;
      timeline.replaceChildren();
      if (!data.items.length) timeline.append(makeText("p", "empty", "該当する会話はありません。"));
      else for (const item of data.items) timeline.append(renderItem(item));
      previous.disabled = page <= 1;
      next.disabled = pageCount === 0 || page >= pageCount;
      document.getElementById("page-label").textContent = pageCount ? "" + page + " / " + pageCount + " ページ" : "0 件";
    } catch (_) {
      timeline.replaceChildren(); errorBox.textContent = "データを読み込めませんでした。認証状態を確認して再読み込みしてください。"; errorBox.hidden = false;
    }
  };
  const reloadFromFirst = () => { page = 1; clearTimeout(requestTimer); requestTimer = setTimeout(load, 200); };
  search.addEventListener("input", reloadFromFirst);
  direction.addEventListener("change", reloadFromFirst);
  state.addEventListener("change", reloadFromFirst);
  previous.addEventListener("click", () => { if (page > 1) { page -= 1; load(); } });
  next.addEventListener("click", () => { if (page < pageCount) { page += 1; load(); } });
  const savedTheme = localStorage.getItem("agent-hub-theme");
  if (savedTheme === "dark" || savedTheme === "light") document.documentElement.dataset.theme = savedTheme;
  document.getElementById("theme-button").addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme; localStorage.setItem("agent-hub-theme", nextTheme);
  });
  load();
})();`;
