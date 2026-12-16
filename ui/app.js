'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const paths = {
 search:'M21 21l-5-5M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15',
 sun:'M12 3v1m0 16v1M3 12h1m16 0h1M5.6 5.6l.7.7m11.4 11.4.7.7M5.6 18.4l.7-.7M17.7 6.3l.7-.7M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 moon:'M20 14a8 8 0 0 1-10-10 8.5 8.5 0 1 0 10 10',
 board:'M3 4h7v16H3zM14 4h7v10h-7z', list:'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1',
 refresh:'M20 8a8 8 0 1 0 0 8M20 3v5h-5', arrow:'M6 18L18 6M6 6h12v12',
 settings:'M9 4l1-2h4l1 2 3 2 2 1v4l-2 1-2 3-1 2h-4l-1-2-3-2-2-1V8l2-1zM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 box:'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10',
 gimbal:'M5 19h14M8 19v-4h8v4M12 15V9M4 5h13v6H4zM17 7h5',
 fold:'M3 20h6L18 4h4M9 20v3M18 4V1',
 power:'M13 2L4 14h7l-1 8 10-13h-7z',
 shoot:'M3 8h12v8H3zM15 10h7v4h-7M7 16v5h5v-5',
 eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 check:'M5 12l4 4L19 6', clock:'M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
 spark:'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
 code:'M8 7l-5 5 5 5M16 7l5 5-5 5M14 3l-4 18'
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.box}"/></svg>`;
const states = ['待做','进行中','待验收','已完成','已取消'];
const stateClass = status => ({'待做':'todo','进行中':'doing','待验收':'review','已完成':'done','已取消':'cancelled'}[status] || 'todo');
let state = null, page = 'overview', moduleFilter = '', statusFilter = '', priorityFilter = '', query = '', layout = 'board';
let activityDays = 7, p0OpenOnly = false;
let selectedId = null, drawerTab = 'detail', dirtyNote = false, noteTimer, external = null;
let projectMode = 'createProject', switchingProject = false;
let mutationCount = 0, mutationTail = Promise.resolve(), requestNumber = 0, toastTimer;
const replies = new Map(), childDrafts = new Map();
const introMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let introTimer, introMinimumPassed = false, introEnding = false;
const introState = {startedAt:performance.now(),endedAt:null,reason:null};

// 开场只在创建窗口时自动播放；动画时间不代表文件读取进度。
function finishIntro(reason, immediate = false) {
 if(introEnding) return;
 introEnding = true; introState.reason = reason;
 clearTimeout(introTimer);
 $('#app').inert = false;
 const splash = $('#startup-splash');
 const complete = () => {splash.hidden = true;introState.endedAt = performance.now();};
 if(immediate || introMotion.matches) complete();
 else {splash.classList.add('is-leaving');setTimeout(complete,320);}
}
function startIntro() {
 $('#app').inert = true;
 introMotion.addEventListener('change',event => {if(event.matches) finishIntro('reduced-motion',true);});
 if(introMotion.matches) {finishIntro('reduced-motion',true);return;}
 introTimer = setTimeout(() => {introMinimumPassed=true;if(state)finishIntro('ready');},2200);
}

function request(op, data = {}) {
 return new Promise((resolve, reject) => {
  const id = String(++requestNumber);
  replies.set(id, {resolve, reject});
  window.chrome.webview.postMessage({op, request:id, ...data});
 });
}
function receive(message) {
 if(message.type === 'reply') {
  const callback = replies.get(message.request); if(!callback) return;
  replies.delete(message.request);
  message.error ? callback.reject(new Error(message.error)) : callback.resolve(message.state);
 } else if(message.type === 'state') applyState(message.state);
 else if(message.type === 'external') {
  if(switchingProject || (state && message.state.project_id !== state.project_id)) return;
  if(dirtyNote || mutationCount) {showExternal(message.state);}
  else applyState(message.state);
 } else if(message.type === 'error') {finishIntro('error',true);if(!state){$('#heading-copy').textContent=message.error;$('#overview-page').innerHTML=`<div class="analytics-error"><h2>任务文件暂时无法读取</h2><p>${escapeHtml(message.error)}</p><button class="primary" data-retry-load>重新读取任务</button></div>`;$('#app').setAttribute('aria-busy','false');}toast(message.error,true);}
 else if(message.type === 'close-request') flush().then(() => window.chrome.webview.postMessage({op:'closeReady'})).catch(error => toast('当前输入未保存：'+error.message,true));
}
function applyState(next) {
 const initial = !state;
 state = next; layout = state.settings.layout || 'board';
 document.documentElement.dataset.theme = state.settings.light ? 'light' : 'dark';
 $('#app').setAttribute('aria-busy','false');
 $('#theme-toggle').innerHTML = icon(state.settings.light ? 'moon' : 'sun');
 $('#theme-toggle').setAttribute('aria-label', state.settings.light ? '切换暗色主题' : '切换亮色主题');
 renderProjectSelect(); render(); refreshDrawer();
 if(initial) {
  $('#search').value = '';
  $('#startup-status').textContent = '项目清单已就绪';
  if(introMinimumPassed) finishIntro('ready');
 }
}
function renderProjectSelect() {
 const select = $('#project-select');
 select.replaceChildren(...state.projects.map(project => new Option(project.name,project.id)));
 select.value = state.project_id;
 select.title = state.doc.project_name;
}
function openProjectDialog(rename) {
 projectMode = rename ? 'renameProject' : 'createProject';
 const title = rename ? '重命名项目' : '新建项目';
 $('#project-dialog-title').textContent = title;
 $('#project-form button[type=submit]').textContent = title;
 $('#project-name').value = rename ? state.doc.project_name : '';
 $('#project-error').textContent = '';
 if($('#settings-dialog').open) $('#settings-dialog').close();
 $('#project-dialog').showModal();
 $('#project-name').focus();
 if(rename) $('#project-name').select();
}
async function changeProject(op,fields) {
 if(switchingProject) return;
 switchingProject = true;
 const controls = $$('#project-select,#new-project,#new-task,#settings-button');
 controls.forEach(control => control.disabled = true);
 try {
  await flush();
  const next = await request(op,fields);
  if(next.project_id !== state.project_id) {
   selectedId = null;
   if($('#task-drawer').open) $('#task-drawer').close();
   moduleFilter = statusFilter = priorityFilter = query = '';
   p0OpenOnly = false;
   childDrafts.clear();
   external = null;
   $('#search').value = '';
   $('#external-banner').hidden = true;
  }
  applyState(next);
  setSaving('自动记录已就绪');
 } finally {
  switchingProject = false;
  controls.forEach(control => control.disabled = false);
 }
}
function showExternal(next) {
 external=next;$('#external-banner').hidden=false;
 const inline=$('#detail-external');if(inline)inline.hidden=false;
}
function toast(text, error = false) {
 clearTimeout(toastTimer); const element = $('#toast'); element.textContent = text; element.hidden = false;
 if(error) setSaving(text, true);
 toastTimer = setTimeout(() => element.hidden = true, error ? 6500 : 3000);
}
function setSaving(text, error = false) {
 const indicator = $('#save-indicator'); indicator.innerHTML = `<i></i>${escapeHtml(text)}`; indicator.classList.toggle('error',error);
 const detail = $('#detail-save-label'); if(detail) detail.textContent = text;
}
function task(id = selectedId) { return state?.doc.tasks.find(item => item.id === id); }
function activeTasks() { return state.doc.tasks.filter(item => item.status !== '已取消'); }
function stats() {
 const active = activeTasks(), done = active.filter(item => item.status === '已完成').length;
 return {active:active.length,done,percent:active.length ? done/active.length*100 : 0};
}
function allModules() {
 return [...new Set(activeTasks().flatMap(item => [item.module,...item.subtasks.map(child => child.module)]))].sort((a,b) => a.localeCompare(b,'zh'));
}
function filteredTasks() {
 const needle = query.toLocaleLowerCase();
 return state.doc.tasks.filter(item =>
  (!moduleFilter || item.module === moduleFilter || item.subtasks.some(child => child.module === moduleFilter)) &&
  (!p0OpenOnly || (item.priority === 'P0' && item.status !== '已完成' && item.status !== '已取消')) &&
  (!priorityFilter || item.priority === priorityFilter) && (statusFilter ? item.status === statusFilter : item.status !== '已取消') &&
  (!needle || [item.id,item.title,item.description,item.notes,item.module,...item.subtasks.flatMap(child => [child.title,child.module,child.description])].join(' ').toLocaleLowerCase().includes(needle)))
 .sort((a,b) => a.priority.localeCompare(b.priority) || a.id.localeCompare(b.id));
}
function render() {
 const metrics = projectMetrics(), summary = metrics.summary, counts = Object.fromEntries(states.map(status => [status,state.doc.tasks.filter(item => item.status === status).length]));
 $('#heading-copy').innerHTML = `<span>${summary.active} 项有效任务</span><span>· ${summary.done} 项已验收</span><span>· ${counts['待验收']} 项等待确认</span>`;
 $('#main-percent').textContent = `${Number(summary.percent.toFixed(1))}%`;
 $('#wheel-value').style.strokeDashoffset = 175.93*(1-summary.percent/100);
 $('#progress-wheel').setAttribute('aria-label',`完成度 ${Number(summary.percent.toFixed(1))}%`);
 $('#module-filter').innerHTML = '<option value="">全部模块</option>'+allModules().map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
 $('#module-filter').value = moduleFilter;
 $('#priority-filter').value = priorityFilter;
 $('#module-options').innerHTML = allModules().map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
 $('#state-tabs').innerHTML = ['',...states].map(status => `<button data-status="${status}" class="${status === statusFilter ? 'active' : ''}">${status || '有效任务'}<b>${status ? counts[status] : summary.active}</b></button>`).join('');
 $$('[data-view]').forEach(button => button.classList.toggle('active',button.dataset.view === layout));
 $('#board-insights').innerHTML = `<button data-focus="p0">${icon('spark')}<span>P0 未完成 <b>${metrics.p0Open}</b></span></button><button ${metrics.checklistTask ? `data-task="${escapeHtml(metrics.checklistTask)}"` : 'disabled'}>${icon('check')}<span>检查项完成 <b>${metrics.checkedSubtasks} / ${metrics.subtaskCount}</b></span></button><button data-page="overview">${icon('clock')}<span>近 ${activityDays} 天 <b>${metrics.changes}</b> 条变更</span>${icon('arrow')}</button>`;
 renderBoard(); renderOverview(metrics);
 $('#footer-info').textContent = `修订 ${state.doc.revision}  /  ${formatTime(state.doc.updated_at)}  /  仅本地保存`;
}
function card(item, index) {
 const parameter = item.subtasks.length > 0, done = item.subtasks.filter(child => child.status === '已完成').length;
 return `<button class="task-card ${parameter ? 'parameter' : ''}" data-task="${escapeHtml(item.id)}" style="animation-delay:${Math.min(index*20,100)}ms" aria-label="打开任务：${escapeHtml(item.title)}">
 <div class="card-eyebrow"><span class="card-module">${icon('box')}${escapeHtml(item.module)}</span><span class="priority ${item.priority.toLowerCase()}">${escapeHtml(item.priority)}</span></div>
 <h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.description)}</p>
 ${parameter ? `<div class="card-progress"><div class="progress-label"><span>检查项</span><span>${done} / ${item.subtasks.length}</span></div><div class="progress-track"><i style="width:${done/item.subtasks.length*100}%"></i></div></div>` : ''}
 <div class="card-foot"><span class="card-id">${escapeHtml(item.id)}</span><span class="card-open">${icon('arrow')}</span></div></button>`;
}
function renderBoard() {
 const positions = Object.fromEntries($$('.column-body').map(column => [column.dataset.column,column.scrollTop]));
 const rows = filteredTasks(), shownStates = statusFilter ? [statusFilter] : states.slice(0,4);
 $('#clear-focus').hidden = !p0OpenOnly;
 const board = $('#task-board'); board.classList.toggle('single-state',!!statusFilter);
 board.hidden = layout !== 'board'; $('#task-list').hidden = layout !== 'list';
 board.innerHTML = shownStates.map(status => {
  const items = rows.filter(item => item.status === status);
  return `<section class="board-column"><div class="column-head"><i class="status-dot ${stateClass(status)}"></i><h2>${status}</h2><span class="column-count">${items.length}</span></div><div class="column-body" data-column="${status}">${items.length ? items.map(card).join('') : `<div class="empty-column"><div class="empty-orbit">${icon(status === '已完成' ? 'check' : 'spark')}</div><strong>${status === '进行中' ? '为下一次推进，留个位置。' : '这里还没有任务'}</strong><p>${status === '进行中' ? '打开一项任务，更新状态后，它就会出现在这里。' : '可调整筛选条件，或继续推进其他任务。'}</p></div>`}</div></section>`;
 }).join('');
 $$('.column-body').forEach(column => column.scrollTop = positions[column.dataset.column] || 0);
 $('#task-list').innerHTML = rows.length ? rows.map(item => `<button class="list-row" data-task="${escapeHtml(item.id)}"><span class="card-id">${escapeHtml(item.id)}</span><span class="list-title">${escapeHtml(item.title)}</span><span class="list-module">${escapeHtml(item.module)}</span><span class="status-chip ${stateClass(item.status)}">${item.status}</span><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span></button>`).join('') : '<div class="zero-result">没有匹配的任务，试试调整筛选条件。</div>';
}
// 数据总览与看板共用统计口径；检查项不进入主任务分母。
function projectMetrics(now = new Date()) {
 const active = activeTasks(), summary = stats();
 const subtasks = active.flatMap(item => item.subtasks).filter(item => item.status !== '已取消');
 const completedChecks = subtasks.filter(item => item.status === '已完成').length;
 const counts = states.slice(0,4).map(status => active.filter(item => item.status === status).length);
 const modules = allModules().map(name => {
  const main = active.filter(item => item.module === name);
  const children = subtasks.filter(item => item.module === name);
  return {name,total:main.length,done:main.filter(item => item.status === '已完成').length,
   counts:states.slice(0,4).map(status => main.filter(item => item.status === status).length),
   subtaskCount:children.length,checkedSubtasks:children.filter(item => item.status === '已完成').length};
 });
 const events = [];
 for(const parent of active) {
  for(const item of [parent,...parent.subtasks.filter(child => child.status !== '已取消')]) {
   item.history.forEach((change,index) => {
    const at = Date.parse(change.at);
    if(change.action === '创建' || String(change.actor).includes('初始化') || !Number.isFinite(at) || at > now.getTime()) return;
    events.push({...change,time:at,key:parent.id+':'+item.id+':'+index,taskId:parent.id,itemId:item.id,title:item.title,module:item.module});
   });
  }
 }
 events.sort((a,b) => b.time-a.time || a.key.localeCompare(b.key));
 const today = new Date(now.getFullYear(),now.getMonth(),now.getDate());
 const days = Array.from({length:activityDays},(_,index) => {
  const key = dateKey(new Date(today.getFullYear(),today.getMonth(),today.getDate()-(activityDays-1-index)));
  return {key,label:key.slice(5).replace('-','/'),count:0};
 });
 const buckets = new Map(days.map(day => [day.key,day]));
 for(const event of events) {const day=buckets.get(dateKey(new Date(event.time)));if(day)day.count++;}
 const queue = active.filter(item => item.status === '待做' || item.status === '进行中')
  .sort((a,b) => a.priority.localeCompare(b.priority) || Number(b.status === '进行中')-Number(a.status === '进行中') || a.id.localeCompare(b.id)).slice(0,3);
 return {summary,counts,modules,events,days,queue,subtaskCount:subtasks.length,checkedSubtasks:completedChecks,
  p0Open:active.filter(item => item.priority === 'P0' && item.status !== '已完成').length,
  changes:days.reduce((sum,day) => sum+day.count,0),checklistTask:active.find(item => item.subtasks.length)?.id};
}
function dateKey(date) {
 return new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
function stateSegments(counts,total) {
 return counts.map((count,index) => count ? `<i class="chart-${stateClass(states[index])}" style="width:${count/total*100}%" title="${states[index]} ${count}项"></i>` : '').join('');
}
function statusDonut(metrics) {
 const circumference = 2*Math.PI*52;
 let used = 0;
 const arcs = metrics.counts.map((count,index) => {
  if(!count) return '';
  const length = count/metrics.summary.active*circumference;
  const segment = `<circle class="donut-segment chart-stroke-${stateClass(states[index])}" cx="72" cy="72" r="52" stroke-dasharray="${Math.max(0,length-3)} ${circumference}" stroke-dashoffset="${-used}"><title>${states[index]}：${count}项</title></circle>`;
  used+=length;return segment;
 }).join('');
 return `<svg class="status-donut" viewBox="0 0 144 144" role="img" aria-label="${metrics.counts.map((count,index)=>states[index]+count+'项').join('，')}"><circle class="hud-ticks" cx="72" cy="72" r="65" aria-hidden="true"/><path class="hud-cross" d="M72 2v5M72 137v5M2 72h5M137 72h5" aria-hidden="true"/><circle class="donut-background" cx="72" cy="72" r="52"/>${arcs}<text x="72" y="72" class="donut-number">${metrics.summary.active}</text><text x="72" y="91" class="donut-label">有效主任务</text></svg>`;
}
function activityChart(days) {
 const maximum = Math.max(1,...days.map(day=>day.count));
 const width = 420, height = 120, left = 28, bottom = 95, plotHeight = 67, step = (width-left-8)/days.length;
 return `<svg class="activity-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${days.map(day=>day.label+' '+day.count+'条变更').join('，')}"><path class="activity-grid" d="M${left},${bottom-plotHeight} H${width-8} M${left},${bottom-plotHeight/2} H${width-8} M${left},${bottom} H${width-8}"/><text x="0" y="${bottom-plotHeight+4}" class="chart-axis">${maximum}</text><text x="7" y="${bottom+4}" class="chart-axis">0</text>${days.map((day,index)=>{
  const barWidth = Math.min(28,step*.52), barHeight=day.count/maximum*plotHeight, x=left+step*index+(step-barWidth)/2;
  return `<g><title>${day.key}：${day.count}条变更记录</title>${day.count ? `<rect class="activity-bar" x="${x}" y="${bottom-barHeight}" width="${barWidth}" height="${barHeight}" rx="4"/><text x="${x+barWidth/2}" y="${bottom-barHeight-6}" class="activity-value">${day.count}</text>` : `<line class="activity-zero" x1="${x}" x2="${x+barWidth}" y1="${bottom}" y2="${bottom}"/>`}<text x="${x+barWidth/2}" y="113" class="activity-date">${day.label}</text></g>`;
 }).join('')}</svg>`;
}
function renderOverview(metrics = projectMetrics()) {
 const {summary} = metrics;
 $('#overview-page').innerHTML = `<div class="analytics-heading"><div class="console-copy"><span class="eyebrow">PROJECT OVERVIEW</span><h1>${escapeHtml(state.doc.project_name)}</h1></div><div class="console-side"><svg class="console-blueprint" viewBox="0 0 190 112" aria-hidden="true"><defs><linearGradient id="blueprint-fade"><stop stop-color="currentColor" stop-opacity=".1"/><stop offset=".5" stop-color="currentColor" stop-opacity=".9"/><stop offset="1" stop-color="currentColor" stop-opacity=".1"/></linearGradient></defs><path class="blueprint-guide" d="M6 56h178M95 4v104M21 15h148v82H21"/><circle class="blueprint-orbit" cx="95" cy="56" r="43"/><path class="blueprint-arc" d="M60 30a43 43 0 0 1 68-1M130 82a43 43 0 0 1-68 2"/><path class="blueprint-frame" d="M72 32l23-13 23 13v47L95 92 72 79zM72 32l23 14 23-14M95 46v46M72 56l23 13 23-13"/><path class="blueprint-circuit" d="M47 36H32l-9-9H6M143 76h15l9 9h17M45 78H29l-9 9H6M146 33h16l9-9h13"/><g class="blueprint-nodes"><circle cx="47" cy="36" r="2"/><circle cx="143" cy="76" r="2"/><circle cx="45" cy="78" r="2"/><circle cx="146" cy="33" r="2"/></g><path class="blueprint-scan" d="M42 20h106"/><path class="blueprint-brackets" d="M6 18V6h18M166 6h18v12M6 94v12h18M166 106h18V94"/></svg><div class="data-stamp"><span><i></i>${state.settings.auto_refresh ? state.settings.refresh_seconds+' 秒自动刷新' : '手动刷新模式'}</span><small>数据修订 ${state.doc.revision} · ${formatTime(state.doc.updated_at)}</small></div></div></div>
 <div class="command-console"><div class="console-rail" aria-hidden="true"><span><i></i> PROJECT WORKSPACE</span></div>
 <div class="analytics-metrics" aria-label="项目关键指标">
  <div class="data-metric main-metric"><span>项目完成度</span><strong id="data-completion">${Number(summary.percent.toFixed(1))}<small>%</small></strong><em>${summary.done} / ${summary.active} 项主任务已验收</em><span class="metric-trace" aria-hidden="true"><i style="width:${summary.percent}%"></i></span></div>
  <button class="data-metric" data-focus="p0"><span>P0 未完成 ${icon('arrow')}</span><strong id="data-p0">${metrics.p0Open}</strong><em>优先关注的主任务</em></button>
  <button class="data-metric" data-status="待验收"><span>等待验收 ${icon('arrow')}</span><strong id="data-review">${metrics.counts[2]}</strong><em>已有实现，待确认结果</em></button>
  <button class="data-metric" ${metrics.checklistTask ? `data-task="${escapeHtml(metrics.checklistTask)}"` : 'disabled'}><span>检查项完成 ${icon('arrow')}</span><strong id="data-calibration">${metrics.checkedSubtasks}<small>/ ${metrics.subtaskCount}</small></strong><em>单独统计，不扩大任务分母</em></button>
 </div>
 <div class="analytics-grid">
  <section class="analytics-panel module-panel"><div class="panel-heading"><div><span class="panel-kicker">01 / MODULE MAP</span><h2>模块交付矩阵</h2></div><span class="panel-hint">点击模块进入任务</span></div><div class="matrix-scroll"><div class="module-matrix"><div class="matrix-head"><span>模块</span><span>任务状态构成</span><span>主任务验收</span><span>检查项完成</span></div>${metrics.modules.map(row=>`<button class="matrix-row module-tile" data-module="${escapeHtml(row.name)}" data-main-total="${row.total}" data-parameter-total="${row.subtaskCount}"><span class="matrix-module">${icon('box')}${escapeHtml(row.name)}</span><span class="matrix-composition">${row.total ? `<span class="module-state-bar">${stateSegments(row.counts,row.total)}</span>` : '<span class="matrix-empty">仅含检查项</span>'}</span><span class="matrix-count">${row.total ? `<b>${row.done}</b> / ${row.total}` : '—'}</span><span class="matrix-count">${row.subtaskCount ? `<b>${row.checkedSubtasks}</b> / ${row.subtaskCount}` : '—'}</span></button>`).join('') || '<p class="data-empty">创建任务时填写所属模块，即可在这里查看模块进度。</p>'}</div></div><div class="chart-legend">${states.slice(0,4).map(status=>`<span><i class="chart-${stateClass(status)}"></i>${status}</span>`).join('')}</div><p class="data-caption">项目完成度按主任务计算，检查项单独统计。</p></section>
  <section class="analytics-panel distribution-panel"><div class="panel-heading"><div><span class="panel-kicker">02 / WORKFLOW</span><h2>任务状态分布</h2></div><span class="panel-hint">${summary.active} 项有效任务</span></div><div class="donut-layout">${statusDonut(metrics)}<div class="donut-legend">${metrics.counts.map((count,index)=>`<button data-status="${states[index]}"><span><i class="chart-${stateClass(states[index])}"></i>${states[index]}</span><strong>${count}</strong><small>${summary.active ? Math.round(count/summary.active*100) : 0}%</small></button>`).join('')}</div></div></section>
  <section class="analytics-panel activity-panel"><div class="panel-heading"><div><span class="panel-kicker">03 / CHANGE ACTIVITY</span><h2>近期变更 <b id="data-change-count">${metrics.changes}<small>条记录</small></b></h2></div><div class="range-switch" aria-label="变更记录时间范围"><button data-range="7" class="${activityDays===7?'active':''}">7 天</button><button data-range="14" class="${activityDays===14?'active':''}">14 天</button></div></div>${activityChart(metrics.days)}<p class="data-caption">含有效主任务及子项的历史变更，排除创建、初始化；记录数不等同完成任务数。</p></section>
 </div>
 <div class="analytics-lower">
  <section class="analytics-panel queue-panel"><div class="panel-heading"><div><span class="panel-kicker">04 / NEXT ACTIONS</span><h2>优先推进</h2></div><button class="panel-link" data-page="board">进入看板 ${icon('arrow')}</button></div><div class="action-queue">${metrics.queue.length ? metrics.queue.map((item,index)=>`<button class="queue-row" data-task="${escapeHtml(item.id)}"><span class="queue-index">0${index+1}</span><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.module)} · ${escapeHtml(item.id)}</small></span><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span><span class="status-chip ${stateClass(item.status)}">${item.status}</span>${icon('arrow')}</button>`).join('') : '<p class="data-empty">当前没有待推进任务。</p>'}</div></section>
  <section class="analytics-panel recent-panel"><div class="panel-heading"><div><span class="panel-kicker">05 / AUDIT TRAIL</span><h2>最近变更记录</h2></div><span class="panel-hint">可点击追溯任务</span></div><div class="recent-events">${metrics.events.length ? metrics.events.slice(0,3).map(event=>`<button class="recent-event" data-task="${escapeHtml(event.taskId)}"><i class="event-point ${stateClass(event.to)}"></i><span><strong>${escapeHtml(event.title)}</strong><small>${escapeHtml(event.from&&event.from!==event.to ? event.from+' → '+event.to : event.action==='更新'?'备注记录':event.action)} · ${escapeHtml(event.actor)}</small></span><time>${formatTime(event.at)}</time></button>`).join('') : '<p class="data-empty">尚无可统计的变更记录，创建记录不计入活动图。</p>'}</div></section>
 </div><div class="console-bottom-rail" aria-hidden="true"><span>PROJECT ACTIVITY</span><span>LOCAL WORKSPACE</span></div></div><p class="analytics-footnote">项目完成度 = 已完成任务 ÷ 有效任务。已取消任务保留历史。</p>`;
}
async function selectPage(next) {
 await flush(); page = next;
 $('#board-page').hidden = page !== 'board'; $('#overview-page').hidden = page !== 'overview';
 $('#workspace-location').textContent = page === 'board' ? '任务看板' : '数据总览';
 $$('[data-page]').forEach(button => button.classList.toggle('active',button.dataset.page === page));
}
async function pickStatus(status) {
 await flush(); p0OpenOnly=false; statusFilter = status; query = moduleFilter = priorityFilter = '';
 $('#search').value = ''; await selectPage('board'); render();
}
async function openTask(id) {
 await flush(); selectedId = id; drawerTab = 'detail'; dirtyNote = false;
 renderDrawer(); $('#task-drawer').showModal();
}
function renderDrawer() {
 const item = task(); if(!item) return;
 $('#drawer-content').innerHTML = `<div class="drawer-top"><div class="drawer-toolbar"><span class="card-id">${escapeHtml(item.id)} / TASK DETAILS</span><div class="drawer-tools"><button class="icon-button" data-theme-toggle aria-label="切换详情主题">${icon(state.settings.light ? 'moon' : 'sun')}</button><button class="close-button" data-close="task-drawer" aria-label="关闭任务详情">×</button></div></div><h2 id="detail-title">${escapeHtml(item.title)}</h2><div class="detail-metadata"><span class="module-tag">${escapeHtml(item.module)}</span><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span><select class="detail-state" id="detail-state" aria-label="任务状态">${states.map(status => `<option ${status === item.status ? 'selected' : ''}>${status}</option>`).join('')}</select></div></div>
 <div class="drawer-tabs"><button data-detail-tab="detail" class="${drawerTab === 'detail' ? 'active' : ''}">任务详情</button><button data-detail-tab="history" class="${drawerTab === 'history' ? 'active' : ''}">变更记录 <span>${item.history.length}</span></button></div>
 <div class="drawer-scroll" id="detail-body">${detailBody(item)}</div><div class="drawer-bottom"><div id="detail-external" class="external-banner" hidden><span>外部有更新，草稿已保留。</span><button data-merge-external>载入并合并备注</button></div><label for="detail-notes">备注与验收结果</label><textarea id="detail-notes" aria-label="备注与验收结果" placeholder="补充进展、结论或验收结果。">${escapeHtml(item.notes)}</textarea><div class="autosave"><i></i><span id="detail-save-label">状态即时记录，备注停顿后自动记录</span></div></div>`;
}
function detailBody(item) {
 if(drawerTab === 'history') return item.history.slice().reverse().map(change => `<div class="history-entry"><time>${formatTime(change.at)} · ${escapeHtml(change.actor)}</time><strong>${escapeHtml(change.action)}${change.from ? `：${escapeHtml(change.from)} → ${escapeHtml(change.to)}` : `：${escapeHtml(change.to)}`}</strong><p>${escapeHtml(change.note)}</p></div>`).join('') || '<p class="overview-footnote">尚无变更记录</p>';
 const done = item.subtasks.filter(child => child.status === '已完成').length, draft = childDrafts.get(item.id);
 return `${item.subtasks.length ? `<section class="detail-section"><div class="subtask-heading"><h3>检查清单</h3><span id="subtask-count">${done} / ${item.subtasks.length} 已确认</span></div><div class="progress-track"><i id="subtask-progress" style="width:${done/item.subtasks.length*100}%"></i></div><div class="subtask-list">${item.subtasks.map(child => `<label class="subtask-row" title="${escapeHtml(child.description+'\n验收：'+child.acceptance)}"><input type="checkbox" data-child="${escapeHtml(child.id)}" ${(draft ? draft.has(child.id) : child.status === '已完成') ? 'checked' : ''}><span>${escapeHtml(child.title)}<small>${escapeHtml(child.module)}</small></span></label>`).join('')}</div><p class="overview-footnote">勾选即时记录。将整组设为已完成，会同步确认全部子项。</p></section>` : ''}
 <section class="detail-section"><h3>任务说明</h3><p>${escapeHtml(item.description || '未填写任务说明。')}</p></section><section class="detail-section acceptance"><h3>${icon('check')} 怎样算完成</h3><p>${escapeHtml(item.acceptance)}</p></section><section class="detail-section"><h3>相关资料</h3><div class="sources">${escapeHtml(item.sources.join('\n') || '暂无来源记录')}</div></section>`;
}
function refreshDrawer() {
 if(!selectedId || !$('#task-drawer').open) return;
 const item = task(); if(!item) return;
 $('#detail-title').textContent = item.title;
 $('#detail-state').value = item.status;
 $('[data-theme-toggle]').innerHTML=icon(state.settings.light?'moon':'sun');
 $('[data-detail-tab=history]').innerHTML = `变更记录 <span>${item.history.length}</span>`;
 if(!dirtyNote && document.activeElement !== $('#detail-notes')) $('#detail-notes').value = item.notes;
 if(drawerTab === 'history') $('#detail-body').innerHTML = detailBody(item);
 else {
  const done = item.subtasks.filter(child => child.status === '已完成').length;
  if($('#subtask-count')) $('#subtask-count').textContent = `${done} / ${item.subtasks.length} 已确认`;
  if($('#subtask-progress')) $('#subtask-progress').style.width = `${done/item.subtasks.length*100}%`;
  const draft = childDrafts.get(item.id);
  $$('[data-child]').forEach(input => input.checked = draft ? draft.has(input.dataset.child) : item.subtasks.some(child => child.id === input.dataset.child && child.status === '已完成'));
 }
}
async function closeDialog(id) {
 if(id === 'task-drawer') await flush();
 $('#'+id).close(); if(id === 'task-drawer') selectedId = null;
}
function updateTask(id, changes) {
 mutationCount++; setSaving('正在自动记录…');
 const job = mutationTail.catch(() => {}).then(async () => {
  const current = task(id);
  const status = changes.status || current.status;
  const notes = changes.notes !== undefined ? changes.notes : current.notes;
  const next = await request('update', {project_id:state.project_id,hash:state.hash,id,status,notes:notes || `用户将任务状态设为「${status}」。`,children:changes.children ?? null});
  applyState(next); return next;
 });
 mutationTail = job.catch(() => {});
 return job.then(next => {setSaving('刚刚自动记录');return next;}).catch(error => {if(error.message.includes('任务文件已被其他'))request('load').then(showExternal).catch(()=>{});toast(error.message,true);throw error;}).finally(() => {
  mutationCount--; if(!mutationCount) {childDrafts.delete(id);refreshDrawer();}
 });
}
async function saveNote() {
 clearTimeout(noteTimer);
 if(!dirtyNote || !selectedId || !$('#detail-notes')) return;
 const id = selectedId, value = $('#detail-notes').value;
 await updateTask(id,{notes:value});
 if(selectedId === id && $('#detail-notes')?.value === value) dirtyNote = false;
}
async function flush() { await saveNote(); await mutationTail; }
async function setPreference(changes) {
 const next = await request('settings',{settings:{...state.settings,...changes}});
 applyState({...state,settings:next.settings}); if($('#settings-dialog').open) renderSettings();
}
function renderSettings() {
 $('#settings-content').innerHTML = `<section class="settings-section"><h3>界面主题</h3><div class="theme-options">${['light','dark'].map(theme => `<button class="theme-option ${state.settings.light === (theme === 'light') ? 'selected' : ''}" data-theme-option="${theme}"><div class="theme-mini ${theme}"><i></i><i></i><i></i></div><span>${theme === 'light' ? '浅色 · 蓝白科技' : '深色 · 冰蓝控制台'}${state.settings.light === (theme === 'light') ? icon('check') : ''}</span></button>`).join('')}</div></section>
 <section class="settings-section"><h3>保持数据同步</h3><label class="setting-row">自动检测任务文件变化<input class="switch" id="auto-refresh" type="checkbox" ${state.settings.auto_refresh ? 'checked' : ''}></label><label class="setting-row">刷新间隔<select id="refresh-interval">${[1.5,3,5].map(seconds => `<option value="${seconds}" ${state.settings.refresh_seconds === seconds ? 'selected' : ''}>${seconds} 秒</option>`).join('')}</select></label></section>
 <section class="settings-section"><h3>项目与数据</h3><div class="file-path">${escapeHtml(state.file)}</div><div class="setting-buttons"><button data-open="tasks">打开任务文件 ↗</button><button data-open="folder">打开项目目录 ↗</button><button data-copy>复制路径</button><button id="rename-project">重命名项目</button></div></section><section class="settings-section"><h3>关于工作区</h3><p class="settings-about">进度工作台 · 1.0<br>每个项目的任务与历史保存在各自的本地文件中。</p></section>`;
}
function formatTime(value) {
 if(!value) return '尚无记录'; const date = new Date(value);
 return Number.isNaN(date.getTime()) ? escapeHtml(value) : date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
}

document.addEventListener('click', async event => {
 const button = event.target.closest('button,a'); if(!button) return;
 if(!state){try{if(button.id==='refresh'||button.hasAttribute('data-retry-load'))applyState(await request('load'));if(button.id==='open-file')await request('open',{target:'tasks'});}catch(error){toast(error.message,true);}return;}
 try {
  if(button.matches('a')) event.preventDefault();
  if(button.dataset.page) await selectPage(button.dataset.page);
  if(button.dataset.action) await selectPage(button.dataset.action);
  if(button.dataset.range) {activityDays=Number(button.dataset.range);render();}
  if(button.dataset.focus==='p0') {await flush();p0OpenOnly=true;priorityFilter='P0';moduleFilter=statusFilter=query='';$('#search').value='';await selectPage('board');render();}
  if(button.id==='clear-focus') {p0OpenOnly=false;priorityFilter='';render();}
  if(button.hasAttribute('data-status')) await pickStatus(button.dataset.status);
  if(button.dataset.task) await openTask(button.dataset.task);
  if(button.dataset.module) {await flush();p0OpenOnly=false; moduleFilter = button.dataset.module;statusFilter=query=priorityFilter='';$('#search').value='';await selectPage('board');render();}
  if(button.dataset.close) await closeDialog(button.dataset.close);
  if(button.dataset.view) await setPreference({layout:button.dataset.view});
  if(button.dataset.detailTab) {await flush();drawerTab=button.dataset.detailTab;$('#detail-body').innerHTML=detailBody(task());$$('[data-detail-tab]').forEach(tab=>tab.classList.toggle('active',tab.dataset.detailTab===drawerTab));}
  if(button.dataset.themeOption) await setPreference({light:button.dataset.themeOption === 'light'});
  if(button.dataset.open) await request('open',{target:button.dataset.open});
  if(button.hasAttribute('data-copy')) {await request('copyPath');toast('任务文件路径已复制');}
  if(button.id === 'theme-toggle' || button.hasAttribute('data-theme-toggle')) await setPreference({light:!state.settings.light});
  if(button.id === 'settings-button') {await flush();renderSettings();$('#settings-dialog').showModal();}
  if(button.id === 'new-project' || button.id === 'rename-project') {await flush();openProjectDialog(button.id === 'rename-project');}
  if(button.id === 'new-task') {await flush();$('#new-form').reset();$('#form-error').textContent='';$('#new-dialog').showModal();$('#new-title-input').focus();}
  if(button.id === 'open-file') await request('open',{target:'tasks'});
  if(button.id === 'refresh') {await flush();applyState(await request('load'));toast('已读取最新任务文件');}
  if(button.id === 'merge-external' || button.hasAttribute('data-merge-external')) {
   const value = dirtyNote ? $('#detail-notes')?.value : null;
   dirtyNote=false;applyState(external || await request('load'));external=null;$('#external-banner').hidden=true;
   if($('#detail-external'))$('#detail-external').hidden=true;
   if(value != null && $('#detail-notes') && value !== task().notes) {$('#detail-notes').value=task().notes+'\n\n【本地草稿，待核对】\n'+value;dirtyNote=true;toast('最新备注与本地草稿已并列保留，请核对。');}
  }
 } catch(error) {toast(error.message,true);}
});
document.addEventListener('input', event => {
 if(event.target.id === 'search') {query=event.target.value;renderBoard();}
 if(event.target.id === 'detail-notes') {dirtyNote=true;setSaving('正在编辑，停顿后记录…');clearTimeout(noteTimer);noteTimer=setTimeout(()=>saveNote().catch(()=>{}),650);}
 if(event.target.closest('#new-form')) $('#form-error').textContent='';
});
document.addEventListener('change', async event => {
 const input = event.target;
 try {
  if(input.id === 'project-select') {
   try {await changeProject('switchProject',{project_id:input.value});}
   finally {renderProjectSelect();}
  }
  if(input.id === 'module-filter') {p0OpenOnly=false;moduleFilter=input.value;renderBoard();}
  if(input.id === 'priority-filter') {p0OpenOnly=false;priorityFilter=input.value;renderBoard();}
  if(input.id === 'detail-state') {
   const desiredStatus=input.value;await saveNote(); const current=task(), children=desiredStatus==='已完成'&&current.subtasks.length ? current.subtasks.map(child=>child.id) : null;
   if(children) childDrafts.set(current.id,new Set(children));
   await updateTask(current.id,{status:desiredStatus,children});
  }
  if(input.dataset.child) {
   const checked=input.checked;await saveNote();const current=task(), completed=childDrafts.get(current.id)||new Set(current.subtasks.filter(child=>child.status==='已完成').map(child=>child.id));
   checked ? completed.add(input.dataset.child) : completed.delete(input.dataset.child);childDrafts.set(current.id,completed);
   const status=completed.size===current.subtasks.length?'待验收':completed.size?'进行中':'待做';
   await updateTask(current.id,{status,children:[...completed]});
  }
  if(input.id === 'auto-refresh') await setPreference({auto_refresh:input.checked});
  if(input.id === 'refresh-interval') await setPreference({refresh_seconds:Number(input.value)});
 } catch(error) {toast(error.message,true);}
});
$('#project-form').addEventListener('submit', async event => {
 event.preventDefault();
 const name = $('#project-name').value.trim();
 if(!name) {$('#project-error').textContent = '请输入项目名称。';return;}
 const form = event.currentTarget, submit = $('button[type=submit]',form);
 submit.disabled = true;
 try {
  await changeProject(projectMode,{name,project_id:state.project_id,hash:state.hash});
  $('#project-dialog').close();
  toast(projectMode === 'createProject' ? '项目已创建' : '项目名称已保存');
 } catch(error) {$('#project-error').textContent = error.message;}
 finally {submit.disabled = false;}
});
$('#new-form').addEventListener('submit', async event => {
 event.preventDefault();const fields=Object.fromEntries(new FormData(event.target));
 if(!fields.title.trim()||!fields.module.trim()||!fields.acceptance.trim()) {$('#form-error').textContent='请填写任务标题、所属模块与验收标准。';return;}
 const submit=$('button[type=submit]',event.target);submit.disabled=true;
 try {const next=await request('add',{project_id:state.project_id,hash:state.hash,...fields});applyState(next);$('#new-dialog').close();await selectPage('board');await openTask(state.doc.tasks.at(-1).id);toast('任务已创建，历史已记录');}
 catch(error) {$('#form-error').textContent=error.message;}
 finally {submit.disabled=false;}
});
$$('dialog').forEach(dialog => {
 dialog.addEventListener('cancel',event=>{event.preventDefault();closeDialog(dialog.id).catch(error=>toast(error.message,true));});
 dialog.addEventListener('click',event=>{const rect=dialog.getBoundingClientRect();if(event.target===dialog&&(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom))closeDialog(dialog.id).catch(error=>toast(error.message,true));});
});
document.addEventListener('keydown',event=>{
 if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'&&!$$('dialog[open]').length){event.preventDefault();selectPage('board').then(()=>$('#search').focus());}
});
$('#search-icon').innerHTML=icon('search');$('#refresh').innerHTML=icon('refresh');
$('#settings-button').innerHTML=icon('settings')+'<span>设置</span>';
$$('[data-icon]').forEach(element=>element.innerHTML=icon(element.dataset.icon));
$$('[data-view]').forEach(button=>button.innerHTML=icon(button.dataset.view));
startIntro();
if(window.chrome?.webview) {window.chrome.webview.addEventListener('message',event=>receive(event.data));window.chrome.webview.postMessage({op:'ready'});}
else {finishIntro('no-host',true);$('#heading-copy').textContent='请通过桌面工作台打开，以连接本地任务文件。';$('#app').setAttribute('aria-busy','false');}
window.taskApp={flush,getSnapshot:()=>state,getView:()=>({page,selectedId,moduleFilter,statusFilter,layout}),getIntro:()=>({...introState,visible:!$('#startup-splash').hidden}),receive};
