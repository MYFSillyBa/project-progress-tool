'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const paths = {
 overview:'M3 20h18M5 17V9m7 8V4m7 13v-5',
 search:'M21 21l-5-5M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15',
 sun:'M12 3v1m0 16v1M3 12h1m16 0h1M5.6 5.6l.7.7m11.4 11.4.7.7M5.6 18.4l.7-.7M17.7 6.3l.7-.7M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 moon:'M20 14a8 8 0 0 1-10-10 8.5 8.5 0 1 0 10 10',
 board:'M3 4h7v16H3zM14 4h7v10h-7z', list:'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1',
 refresh:'M20 8a8 8 0 1 0 0 8M20 3v5h-5', arrow:'M6 18L18 6M6 6h12v12',
 settings:'M9 4l1-2h4l1 2 3 2 2 1v4l-2 1-2 3-1 2h-4l-1-2-3-2-2-1V8l2-1zM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 box:'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10',
 check:'M5 12l4 4L19 6', clock:'M12 6v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
 spark:'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.box}"/></svg>`;
const states = ['待做','进行中','待验收','已完成','已取消'];
const stateClass = status => ({'待做':'todo','进行中':'doing','待验收':'review','已完成':'done','已取消':'cancelled'}[status] || 'todo');
let state = null, page = 'overview', moduleFilter = '', statusFilter = '', priorityFilter = '', query = '', layout = 'board';
let activityDays = 7, p0OpenOnly = false;
let selectedId = null, drawerTab = 'detail', dirtyNote = false, noteTimer, external = null;
let projectMode = 'createProject', switchingProject = false;
let editingModule = null, removingModule = null, moduleBusy = false;
let checkingUpdates = false, downloadingUpdate = false;
let offeredUpdate = null, dismissedTag = null, updateReady = false, updateAction = null, scheduledOnStartup = false;
let completionPending = false, acknowledgingUpdate = false;
let mutationCount = 0, mutationTail = Promise.resolve(), requestNumber = 0, toastTimer;
let preferenceTail = Promise.resolve();
const replies = new Map(), childDrafts = new Map();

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
 } else if(message.type === 'error') {if(!state){$('#heading-copy').textContent=message.error;$('#overview-page').innerHTML=`<div class="analytics-error"><h2>任务文件暂时无法读取</h2><p>${escapeHtml(message.error)}</p><button class="primary" data-retry-load>重新读取任务</button></div>`;$('#app').setAttribute('aria-busy','false');}toast(message.error,true);}
 else if(message.type === 'update-available') queueUpdate(message.release,false,message.scheduled === true);
 else if(message.type === 'update-complete') {
  completionPending = true;
  $('#update-complete-version').textContent = message.version;
  $('#update-complete-notes').textContent = releaseNotesText(message.notes);
  showPendingUpdate();
 }
 else if(message.type === 'update-progress' && downloadingUpdate && offeredUpdate?.tag === message.tag) {
  renderDownloadProgress(message.bytes,message.total);
 }
 else if(message.type === 'update-failed') toast('自动安装未完成，已重新打开工作台。',true);
 else if(message.type === 'update-notice') toast(message.message,true);
 else if(message.type === 'close-request') flush().then(() => window.chrome.webview.postMessage({op:'closeReady'})).catch(error => toast('当前输入未保存：'+error.message,true));
}
function applyState(next) {
 state = next; layout = state.settings.layout || 'board';
 document.documentElement.dataset.theme = state.settings.light ? 'light' : 'dark';
 $('#app').setAttribute('aria-busy','false');
 $('#theme-toggle').innerHTML = icon(state.settings.light ? 'moon' : 'sun');
 $('#theme-toggle').setAttribute('aria-label', state.settings.light ? '切换暗色主题' : '切换亮色主题');
 renderProjectSelect(); render(); refreshDrawer();
 if($('#modules-dialog').open) renderModuleManager();
 showPendingUpdate();
}
function queueUpdate(release, manual = false, scheduled = false) {
 if(!release) return;
 if(offeredUpdate?.tag === release.tag) {
  if(manual || (release.force_update && !offeredUpdate.force_update)) dismissedTag = null;
  if(!updateAction) offeredUpdate = release;
 } else {
  if(updateAction) return;
  offeredUpdate = release;
  updateReady = false;
  dismissedTag = null;
  scheduledOnStartup = scheduled;
  $('#update-progress').hidden = true;
  $('#update-progress-label').hidden = true;
  $('#download-status').textContent = release.has_installer ? '' : '该版本暂未提供可校验的安装包。';
 }
 renderUpdateOffer();
 showPendingUpdate();
}
function renderUpdateOffer() {
 const release = offeredUpdate;
 $('#update-title').textContent = release.force_update ? '发现重要更新' : '发现新版本';
 $('#update-current').textContent = state.app_version;
 $('#update-latest').textContent = release.version;
 $('#update-notes').textContent = releaseNotesText(release.notes);
 renderUpdateControls();
}
function releaseNotesText(notes) {
 return (notes || '').trim().replace(/^#{1,6}\s+/gm,'').replace(/^[-*]\s+/gm,'• ') || '该版本暂无详细更新说明。';
}
function renderUpdateControls() {
 const disabled = !offeredUpdate?.has_installer || !!updateAction;
 $('#postpone-update').disabled = disabled;
 $('#install-update').disabled = disabled;
 $('#update-dialog .close-button').disabled = updateAction === 'now';
 $('#no-auto-update').checked = state.settings.startup_update === false;
}
function showPendingUpdate() {
 if(!state || switchingProject) return;
 if(completionPending) {
  const completed = $('#update-complete-dialog');
  if(!completed.open && !$('dialog[open]')) completed.showModal();
  return;
 }
 const dialog = $('#update-dialog');
 if(!offeredUpdate || dismissedTag === offeredUpdate.tag) return;
 if(!dialog.open && $('dialog[open]')) return;
 renderUpdateControls();
 if(!dialog.open) dialog.showModal();
 if(scheduledOnStartup && !updateAction) {
  scheduledOnStartup = false;
  chooseUpdate('now');
 }
}
async function acknowledgeCompletedUpdate() {
 if(acknowledgingUpdate || !completionPending) return;
 acknowledgingUpdate = true;
 $('#acknowledge-update').disabled = true;
 try { await request('acknowledgeUpdate'); }
 catch(error) { toast(error.message,true); }
 finally {
  completionPending = false;
  acknowledgingUpdate = false;
  $('#acknowledge-update').disabled = false;
  $('#update-complete-dialog').close();
 }
}
function renderDownloadProgress(bytes, total) {
 const percent = Math.min(100,Math.floor(bytes / total * 100));
 $('#update-progress').value = percent;
 $('#update-percent').textContent = percent + '%';
 $('#update-size').textContent = (bytes/1048576).toFixed(2)+' / '+(total/1048576).toFixed(2)+' MB';
 $('#download-status').textContent = percent === 100 ? '正在校验安装包…' : '正在下载更新…';
}
async function downloadUpdate() {
 downloadingUpdate = true;
 updateReady = false;
 $('#update-progress').value = 0;
 $('#update-progress').hidden = false;
 $('#update-progress-label').hidden = false;
 $('#update-size').textContent = '';
 $('#update-percent').textContent = '0%';
 $('#download-status').textContent = '正在连接下载服务器…';
 try {
  await request('downloadUpdate',{tag:offeredUpdate.tag});
  $('#update-progress').value = 100;
  $('#update-percent').textContent = '100%';
  updateReady = true;
 } finally {
  downloadingUpdate = false;
 }
}
async function chooseUpdate(action) {
 if(updateAction || !offeredUpdate?.has_installer) return;
 updateAction = action;
 renderUpdateControls();
 let scheduled = false, restarting = false;
 try {
  if(action === 'later') {
   await request('scheduleUpdate',{tag:offeredUpdate.tag});
   scheduled = true;
   dismissedTag = offeredUpdate.tag;
   $('#update-dialog').close();
   toast('已安排下次启动时更新，正在后台准备安装包。');
  }
  if(!updateReady) await downloadUpdate();
  if(action === 'later') {
   $('#download-status').textContent = '下载完成，下次启动时自动安装。';
   toast('更新已准备就绪，下次打开软件时自动安装。');
   return;
  }
  $('#download-status').textContent = '正在保存数据并启动更新…';
  await flush();
  await request('installUpdate',{tag:offeredUpdate.tag});
  restarting = true;
  window.chrome.webview.postMessage({op:'closeReady'});
 } catch(error) {
  updateReady = false;
  $('#download-status').textContent = error.message;
  if(scheduled) toast('后台下载未完成，下次启动将继续更新。',true);
 } finally {
  if(!restarting) {
   updateAction = null;
   renderUpdateControls();
  }
 }
}
async function checkForUpdates() {
 if(checkingUpdates) return;
 checkingUpdates = true;
 $('#check-updates').disabled = true;
 $('#update-status').textContent = '正在检查…';
 try {
  const release = await request('checkUpdates');
  if(release && $('#settings-dialog').open) $('#settings-dialog').close();
  if(release) queueUpdate(release,true);
  else if($('#update-status')) $('#update-status').textContent = '当前已是最新版本。';
 } catch(error) {
  if($('#update-status')) $('#update-status').textContent = error.message;
 } finally {
  checkingUpdates = false;
  if($('#check-updates')) $('#check-updates').disabled = false;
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
  showPendingUpdate();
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
 return [state.unclassified,...[...state.doc.modules].sort((a,b) => a.localeCompare(b,'zh'))];
}
function moduleOptions() {
 return allModules().map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
}
function renderNewTaskModules(selection = $('#new-task-module').value) {
 const select = $('#new-task-module');
 select.innerHTML = moduleOptions() + '<option value="">新建模块…</option>';
 select.value = selection === '' || allModules().includes(selection) ? selection : state.unclassified;
 $('#new-task-module-field').hidden = select.value !== '';
}
function editModule(name = null) {
 editingModule = name;
 removingModule = null;
 $('#module-form-label').textContent = name ? '重命名模块' : '新建模块';
 $('#module-submit').textContent = name ? '保存名称' : '添加';
 $('#module-cancel-edit').hidden = !name;
 $('#module-name').value = name || '';
 $('#module-error').textContent = '';
 renderModuleManager();
 $('#module-name').focus();
 if(name) $('#module-name').select();
}
function renderModuleManager() {
 const counts = new Map();
 for(const task of state.doc.tasks) {
  const main = counts.get(task.module) || {tasks:0,checks:0};
  main.tasks++;
  counts.set(task.module,main);
  for(const child of task.subtasks) {
   const entry = counts.get(child.module) || {tasks:0,checks:0};
   entry.checks++;
   counts.set(child.module,entry);
  }
 }
 const modules = allModules().filter(name => name !== state.unclassified);
 if(removingModule && !modules.includes(removingModule)) removingModule = null;
 $('#module-delete').hidden = !removingModule;
 if(removingModule) {
  const {tasks,checks} = counts.get(removingModule) || {tasks:0,checks:0};
  $('#module-delete-message').textContent = tasks || checks
   ? `删除「${removingModule}」后，${tasks} 项任务和 ${checks} 个检查项会移到「${state.unclassified}」。`
   : `删除模块「${removingModule}」？`;
 }
 $('#module-list').innerHTML = modules.map(name => {
  const label = escapeHtml(name), total = counts.get(name)?.tasks || 0;
  return `<div class="module-row"><div><strong>${label}</strong><small>${total} 项任务</small></div>
   <button type="button" data-module-edit="${label}" aria-label="重命名 ${label}" ${moduleBusy ? 'disabled' : ''}>重命名</button>
   <button type="button" class="delete-button" data-module-delete="${label}" aria-label="删除 ${label}" ${moduleBusy ? 'disabled' : ''}>删除</button></div>`;
 }).join('') || '<p class="data-empty">暂无自定义模块。</p>';
}
async function saveModule(op, name, previous = null) {
 if(moduleBusy) return;
 moduleBusy = true;
 const controls = $$('#modules-dialog button, #module-name');
 controls.forEach(control => control.disabled = true);
 $('#module-error').textContent = '';
 try {
  const next = await request(op,{project_id:state.project_id,hash:state.hash,name,previous});
  if(previous && moduleFilter === previous) moduleFilter = name;
  applyState(next);
  editModule();
 } catch(error) {
  $('#module-error').textContent = error.message;
  if(error.message.includes('任务文件已被其他')) applyState(await request('load'));
 } finally {
  controls.forEach(control => control.disabled = false);
  moduleBusy = false;
  renderModuleManager();
  $('#module-name').focus();
 }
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
 $('#board-completion').value = summary.percent;
 if(moduleFilter && !allModules().includes(moduleFilter)) moduleFilter = '';
 $('#module-filter').innerHTML = '<option value="">全部模块</option>'+moduleOptions();
 $('#module-filter').value = moduleFilter;
 $('#priority-filter').value = priorityFilter;
 if($('#new-dialog').open) renderNewTaskModules();
 $('#state-tabs').innerHTML = ['',...states].map(status => `<button data-status="${status}" class="${status === statusFilter ? 'active' : ''}">${status || '有效任务'}<b>${status ? counts[status] : summary.active}</b></button>`).join('');
 $$('[data-view]').forEach(button => button.classList.toggle('active',button.dataset.view === layout));
 $('#board-insights').innerHTML = `<button data-focus="p0">${icon('spark')}<span>P0 未完成 <b>${metrics.p0Open}</b></span></button><button ${metrics.checklistTask ? `data-task="${escapeHtml(metrics.checklistTask)}"` : 'disabled'}>${icon('check')}<span>检查项完成 <b>${metrics.checkedSubtasks} / ${metrics.subtaskCount}</b></span></button><button data-page="overview">${icon('clock')}<span>近 ${activityDays} 天 <b>${metrics.changes}</b> 条变更</span>${icon('arrow')}</button>`;
 renderBoard(); renderOverview(metrics);
 $('#footer-info').textContent = `修订 ${state.doc.revision}  /  ${formatTime(state.doc.updated_at)}  /  仅本地保存`;
}
function card(item) {
 const total = item.subtasks.length, done = item.subtasks.filter(child => child.status === '已完成').length;
 return `<button class="task-card" data-task="${escapeHtml(item.id)}" aria-label="打开任务：${escapeHtml(item.title)}">
 <div class="card-eyebrow"><span class="card-module">${escapeHtml(item.module)}</span><span class="priority ${item.priority.toLowerCase()}">${escapeHtml(item.priority)}</span></div>
 <h3>${escapeHtml(item.title)}</h3>${item.description ? `<p>${escapeHtml(item.description)}</p>` : ''}
 ${total ? `<div class="card-progress"><div class="progress-label"><span>检查项</span><span>${done} / ${total}</span></div><progress max="${total}" value="${done}" aria-label="检查项完成度"></progress></div>` : ''}</button>`;
}
function renderBoard() {
 const positions = Object.fromEntries($$('.column-body').map(column => [column.dataset.column,column.scrollTop]));
 const rows = filteredTasks(), shownStates = statusFilter ? [statusFilter] : states.slice(0,4);
 $('#clear-focus').hidden = !p0OpenOnly;
 const board = $('#task-board'); board.classList.toggle('single-state',!!statusFilter);
 board.hidden = layout !== 'board'; $('#task-list').hidden = layout !== 'list';
 board.innerHTML = shownStates.map(status => {
  const items = rows.filter(item => item.status === status);
  return `<section class="board-column"><div class="column-head"><i class="status-dot ${stateClass(status)}"></i><h2>${status}</h2><span class="column-count">${items.length}</span></div><div class="column-body" data-column="${status}">${items.length ? items.map(card).join('') : '<p class="empty-column">暂无任务</p>'}</div></section>`;
 }).join('');
 $$('.column-body').forEach(column => column.scrollTop = positions[column.dataset.column] || 0);
 $('#task-list').innerHTML = rows.length ? '<div class="list-row list-header"><span>任务</span><span>模块</span><span>状态</span><span>优先级</span></div>' + rows.map(item => `<button class="list-row" data-task="${escapeHtml(item.id)}"><span class="list-title">${escapeHtml(item.title)}</span><span class="list-module">${escapeHtml(item.module)}</span><span class="status-chip ${stateClass(item.status)}">${item.status}</span><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span></button>`).join('') : '<div class="zero-result">没有匹配的任务，试试调整筛选条件。</div>';
}
// 数据总览与看板共用统计口径；检查项不进入主任务分母。
function projectMetrics(now = new Date()) {
 const active = activeTasks(), summary = stats();
 const subtasks = active.flatMap(item => item.subtasks).filter(item => item.status !== '已取消');
 const completedChecks = subtasks.filter(item => item.status === '已完成').length;
 const counts = states.slice(0,4).map(status => active.filter(item => item.status === status).length);
 const modules = allModules().filter(name => name !== state.unclassified || active.some(item => item.module === name) || subtasks.some(item => item.module === name)).map(name => {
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
 return `<svg class="status-donut" viewBox="0 0 144 144" role="img" aria-label="${metrics.counts.map((count,index)=>states[index]+count+'项').join('，')}"><circle class="donut-background" cx="72" cy="72" r="52"/>${arcs}<text x="72" y="72" class="donut-number">${metrics.summary.active}</text><text x="72" y="91" class="donut-label">有效主任务</text></svg>`;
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
 $('#overview-page').innerHTML = `<div class="page-heading"><h1>${escapeHtml(state.doc.project_name)}</h1></div>
 <div class="analytics-metrics" aria-label="项目关键指标">
  <div class="data-metric main-metric"><span>项目完成度</span><strong id="data-completion">${Number(summary.percent.toFixed(1))}<small>%</small></strong><em>${summary.done} / ${summary.active} 项主任务已验收</em><progress max="100" value="${summary.percent}" aria-label="项目完成度"></progress></div>
  <button class="data-metric" data-focus="p0"><span>P0 未完成 ${icon('arrow')}</span><strong id="data-p0">${metrics.p0Open}</strong></button>
  <button class="data-metric" data-status="待验收"><span>等待验收 ${icon('arrow')}</span><strong id="data-review">${metrics.counts[2]}</strong></button>
  <button class="data-metric" ${metrics.checklistTask ? `data-task="${escapeHtml(metrics.checklistTask)}"` : 'disabled'}><span>检查项完成 ${icon('arrow')}</span><strong id="data-calibration">${metrics.checkedSubtasks}<small>/ ${metrics.subtaskCount}</small></strong></button>
 </div>
 <div class="analytics-grid">
  <section class="analytics-panel module-panel"><div class="panel-heading"><div><h2>模块进度</h2></div><button class="panel-link" type="button" data-manage-modules>管理模块</button></div><div class="matrix-scroll"><div class="module-matrix"><div class="matrix-head"><span>模块</span><span>任务状态构成</span><span>主任务验收</span><span>检查项完成</span></div>${metrics.modules.map(row=>`<button class="matrix-row module-tile" data-module="${escapeHtml(row.name)}" data-main-total="${row.total}" data-parameter-total="${row.subtaskCount}"><span class="matrix-module">${icon('box')}${escapeHtml(row.name)}</span><span class="matrix-composition">${row.total ? `<span class="module-state-bar">${stateSegments(row.counts,row.total)}</span>` : `<span class="matrix-empty">${row.subtaskCount ? '仅含检查项' : '暂无任务'}</span>`}</span><span class="matrix-count">${row.total ? `<b>${row.done}</b> / ${row.total}` : '—'}</span><span class="matrix-count">${row.subtaskCount ? `<b>${row.checkedSubtasks}</b> / ${row.subtaskCount}` : '—'}</span></button>`).join('') || '<p class="data-empty">创建任务时填写所属模块，即可在这里查看模块进度。</p>'}</div></div><div class="chart-legend">${states.slice(0,4).map(status=>`<span><i class="chart-${stateClass(status)}"></i>${status}</span>`).join('')}</div></section>
  <section class="analytics-panel distribution-panel"><div class="panel-heading"><div><h2>任务状态</h2></div><span class="panel-hint">${summary.active} 项有效任务</span></div><div class="donut-layout">${statusDonut(metrics)}<div class="donut-legend">${metrics.counts.map((count,index)=>`<button data-status="${states[index]}"><span><i class="chart-${stateClass(states[index])}"></i>${states[index]}</span><strong>${count}</strong><small>${summary.active ? Math.round(count/summary.active*100) : 0}%</small></button>`).join('')}</div></div></section>
  <section class="analytics-panel activity-panel"><div class="panel-heading"><div><h2>近期变更 <b id="data-change-count">${metrics.changes}<small>条记录</small></b></h2></div><div class="range-switch" aria-label="变更记录时间范围"><button data-range="7" class="${activityDays===7?'active':''}">7 天</button><button data-range="14" class="${activityDays===14?'active':''}">14 天</button></div></div>${activityChart(metrics.days)}<p class="data-caption">统计有效任务与检查项的状态和备注变更。</p></section>
 </div>
 <div class="analytics-lower">
  <section class="analytics-panel queue-panel"><div class="panel-heading"><div><h2>优先任务</h2></div><button class="panel-link" data-page="board">进入看板 ${icon('arrow')}</button></div><div class="action-queue">${metrics.queue.length ? metrics.queue.map(item=>`<button class="queue-row" data-task="${escapeHtml(item.id)}"><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.module)} · ${escapeHtml(item.id)}</small></span><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span><span class="status-chip ${stateClass(item.status)}">${item.status}</span>${icon('arrow')}</button>`).join('') : '<p class="data-empty">当前没有待推进任务。</p>'}</div></section>
  <section class="analytics-panel recent-panel"><div class="panel-heading"><div><h2>最近变更记录</h2></div></div><div class="recent-events">${metrics.events.length ? metrics.events.slice(0,3).map(event=>`<button class="recent-event" data-task="${escapeHtml(event.taskId)}"><i class="event-point ${stateClass(event.to)}"></i><span><strong>${escapeHtml(event.title)}</strong><small>${escapeHtml(event.from&&event.from!==event.to ? event.from+' → '+event.to : event.action==='更新'?'备注记录':event.action)} · ${escapeHtml(event.actor)}</small></span><time>${formatTime(event.at)}</time></button>`).join('') : '<p class="data-empty">尚无可统计的变更记录，创建记录不计入活动图。</p>'}</div></section>
 </div>`;
}
async function selectPage(next) {
 await flush(); page = next;
 $('#board-page').hidden = page !== 'board'; $('#overview-page').hidden = page !== 'overview';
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
 $('#drawer-content').innerHTML = `<div class="drawer-top"><div class="drawer-toolbar"><span class="card-id">${escapeHtml(item.id)}</span><div class="drawer-tools"><button class="icon-button" data-theme-toggle aria-label="切换详情主题">${icon(state.settings.light ? 'moon' : 'sun')}</button><button class="close-button" data-close="task-drawer" aria-label="关闭任务详情">×</button></div></div><h2 id="detail-title">${escapeHtml(item.title)}</h2><div class="detail-metadata"><label class="task-module-label">模块 <select id="task-module" aria-label="所属模块"></select></label><span class="priority ${item.priority.toLowerCase()}">${item.priority}</span><select class="detail-state" id="detail-state" aria-label="任务状态">${states.map(status => `<option ${status === item.status ? 'selected' : ''}>${status}</option>`).join('')}</select></div></div>
 <div class="drawer-tabs"><button data-detail-tab="detail" class="${drawerTab === 'detail' ? 'active' : ''}">任务详情</button><button data-detail-tab="history" class="${drawerTab === 'history' ? 'active' : ''}">变更记录 <span>${item.history.length}</span></button></div>
 <div class="drawer-scroll" id="detail-body">${detailBody(item)}</div><div class="drawer-bottom"><div id="detail-external" class="external-banner" hidden><span>外部有更新，草稿已保留。</span><button data-merge-external>载入并合并备注</button></div><label for="detail-notes">备注与验收结果</label><textarea id="detail-notes" aria-label="备注与验收结果" placeholder="补充进展、结论或验收结果。">${escapeHtml(item.notes)}</textarea><div class="autosave"><i></i><span id="detail-save-label">状态即时记录，备注停顿后自动记录</span></div></div>`;
 $('#task-module').innerHTML = moduleOptions();
 $('#task-module').value = item.module;
}
function detailBody(item) {
 if(drawerTab === 'history') return item.history.slice().reverse().map(change => `<div class="history-entry"><time>${formatTime(change.at)} · ${escapeHtml(change.actor)}</time><strong>${escapeHtml(change.action)}${change.from ? `：${escapeHtml(change.from)} → ${escapeHtml(change.to)}` : `：${escapeHtml(change.to)}`}</strong><p>${escapeHtml(change.note)}</p></div>`).join('') || '<p class="overview-footnote">尚无变更记录</p>';
 const done = item.subtasks.filter(child => child.status === '已完成').length, draft = childDrafts.get(item.id);
 return `${item.subtasks.length ? `<section class="detail-section"><div class="subtask-heading"><h3>检查清单</h3><span id="subtask-count">${done} / ${item.subtasks.length} 已确认</span></div><div class="progress-track"><i id="subtask-progress" style="width:${done/item.subtasks.length*100}%"></i></div><div class="subtask-list">${item.subtasks.map(child => `<label class="subtask-row" title="${escapeHtml(child.description+'\n验收：'+child.acceptance)}"><input type="checkbox" data-child="${escapeHtml(child.id)}" ${(draft ? draft.has(child.id) : child.status === '已完成') ? 'checked' : ''}><span>${escapeHtml(child.title)}<small>${escapeHtml(child.module)}</small></span></label>`).join('')}</div><p class="overview-footnote">勾选即时记录。将整组设为已完成，会同步确认全部子项。</p></section>` : ''}
 <section class="detail-section"><h3>任务说明</h3><p>${escapeHtml(item.description || '未填写任务说明。')}</p></section><section class="detail-section acceptance"><h3>${icon('check')} 验收标准</h3><p>${escapeHtml(item.acceptance)}</p></section><section class="detail-section"><h3>相关资料</h3><div class="sources">${escapeHtml(item.sources.join('\n') || '暂无来源记录')}</div></section>`;
}
function refreshDrawer() {
 if(!selectedId || !$('#task-drawer').open) return;
 const item = task(); if(!item) return;
 $('#detail-title').textContent = item.title;
 $('#detail-state').value = item.status;
 $('#task-module').innerHTML = moduleOptions();
 $('#task-module').value = item.module;
 $('[data-theme-toggle]').innerHTML=icon(state.settings.light?'moon':'sun');
 $('[data-detail-tab=history]').innerHTML = `变更记录 <span>${item.history.length}</span>`;
 if(!dirtyNote && document.activeElement !== $('#detail-notes')) $('#detail-notes').value = item.notes;
 if(drawerTab === 'history') $('#detail-body').innerHTML = detailBody(item);
 else {
  const done = item.subtasks.filter(child => child.status === '已完成').length;
  if($('#subtask-count')) $('#subtask-count').textContent = `${done} / ${item.subtasks.length} 已确认`;
  if($('#subtask-progress')) $('#subtask-progress').style.width = `${done/item.subtasks.length*100}%`;
  const draft = childDrafts.get(item.id);
  $$('[data-child]').forEach(input => {
   const child = item.subtasks.find(check => check.id === input.dataset.child);
   if(!child) return;
   input.checked = draft ? draft.has(child.id) : child.status === '已完成';
   input.closest('.subtask-row').querySelector('small').textContent = child.module;
  });
 }
}
async function closeDialog(id) {
 if(id === 'update-complete-dialog') { await acknowledgeCompletedUpdate(); return; }
 if(id === 'update-dialog' && updateAction === 'now') return;
 if(id === 'task-drawer') await flush();
 $('#'+id).close(); if(id === 'task-drawer') selectedId = null;
}
function updateTask(id, changes) {
 mutationCount++; setSaving('正在自动记录…');
 const job = mutationTail.catch(() => {}).then(async () => {
  const current = task(id);
  const status = changes.status || current.status;
  const notes = changes.notes !== undefined ? changes.notes : current.notes;
  const context = {project_id:state.project_id,hash:state.hash,id};
  const next = changes.module !== undefined
   ? await request('moveTask',{...context,name:changes.module})
   : await request('update',{...context,status,notes:notes || `用户将任务状态设为「${status}」。`,children:changes.children ?? null});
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
async function flush() { await saveNote(); await mutationTail; await preferenceTail; }
function setPreference(changes) {
 const job = preferenceTail.then(async () => {
  try {
   const next = await request('settings',{settings:{...state.settings,...changes}});
   applyState({...state,settings:next.settings});
  } finally {
   if($('#settings-dialog').open) renderSettings();
   if($('#update-dialog').open) renderUpdateControls();
  }
 });
 preferenceTail = job.catch(() => {});
 return job;
}
function renderSettings() {
 $('#settings-content').innerHTML = `<section class="settings-section"><h3>界面主题</h3><div class="theme-options">${['light','dark'].map(theme => `<button class="theme-option ${state.settings.light === (theme === 'light') ? 'selected' : ''}" data-theme-option="${theme}"><span>${theme === 'light' ? '浅色' : '深色'}${state.settings.light === (theme === 'light') ? icon('check') : ''}</span></button>`).join('')}</div></section>
 <section class="settings-section"><h3>保持数据同步</h3><label class="setting-row">自动检测任务文件变化<input class="switch" id="auto-refresh" type="checkbox" ${state.settings.auto_refresh ? 'checked' : ''}></label><label class="setting-row">刷新间隔<select id="refresh-interval">${[1.5,3,5].map(seconds => `<option value="${seconds}" ${state.settings.refresh_seconds === seconds ? 'selected' : ''}>${seconds} 秒</option>`).join('')}</select></label></section>
 <section class="settings-section"><h3>项目与数据</h3><div class="file-path">${escapeHtml(state.file)}</div><div class="setting-buttons"><button data-open="tasks">打开任务文件 ↗</button><button data-open="folder">打开项目目录 ↗</button><button data-copy>复制路径</button><button id="rename-project">重命名项目</button></div></section><section class="settings-section"><h3>软件更新</h3><label class="setting-row">启动时检测更新<input class="switch" id="startup-update" type="checkbox" ${state.settings.startup_update !== false ? 'checked' : ''}></label><p class="settings-about">关闭后仅提示重要更新，可随时手动检查。</p><div class="setting-row"><span>版本 ${escapeHtml(state.app_version)}</span><button id="check-updates" type="button" ${checkingUpdates ? 'disabled' : ''}>检查更新</button></div><p id="update-status" class="settings-about" role="status">${checkingUpdates ? '正在检查…' : ''}</p></section>
 <section class="settings-section"><h3>快捷方式</h3><div class="setting-buttons"><button id="create-desktop-shortcut" type="button">新建桌面快捷方式</button></div></section>
 <section class="settings-section"><h3>开发者与项目</h3><div class="developer-link-row"><div><strong>Gitee</strong><small>myfsillyb</small></div><div class="setting-buttons"><button type="button" data-open="gitee-repository">项目仓库 ↗</button><button type="button" data-open="gitee-profile">个人主页 ↗</button></div></div><div class="developer-link-row"><div><strong>GitHub</strong><small>MYFSillyBa</small></div><div class="setting-buttons"><button type="button" data-open="github-repository">项目仓库 ↗</button><button type="button" data-open="github-profile">个人主页 ↗</button></div></div></section>`;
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
  if(button.hasAttribute('data-manage-modules')) {
   await flush();
   $('#modules-dialog').showModal();
   editModule();
  }
  if(button.dataset.moduleEdit) editModule(button.dataset.moduleEdit);
  if(button.dataset.moduleDelete) {
   editModule();
   removingModule = button.dataset.moduleDelete;
   renderModuleManager();
   $('#module-cancel-delete').focus();
  }
  if(button.id === 'module-cancel-edit' || button.id === 'module-cancel-delete') editModule();
  if(button.id === 'module-confirm-delete' && removingModule) await saveModule('deleteModule',removingModule);
  if(button.dataset.module) {await flush();p0OpenOnly=false; moduleFilter = button.dataset.module;statusFilter=query=priorityFilter='';$('#search').value='';await selectPage('board');render();}
  if(button.dataset.close) await closeDialog(button.dataset.close);
  if(button.dataset.view) await setPreference({layout:button.dataset.view});
  if(button.dataset.detailTab) {await flush();drawerTab=button.dataset.detailTab;$('#detail-body').innerHTML=detailBody(task());$$('[data-detail-tab]').forEach(tab=>tab.classList.toggle('active',tab.dataset.detailTab===drawerTab));}
  if(button.dataset.themeOption) await setPreference({light:button.dataset.themeOption === 'light'});
  if(button.dataset.open) await request('open',{target:button.dataset.open});
  if(button.hasAttribute('data-copy')) {await request('copyPath');toast('任务文件路径已复制');}
  if(button.id === 'theme-toggle' || button.hasAttribute('data-theme-toggle')) await setPreference({light:!state.settings.light});
  if(button.id === 'check-updates') await checkForUpdates();
  if(button.id === 'create-desktop-shortcut') {
   await request('createDesktopShortcut');
   toast('桌面快捷方式已创建。');
  }
  if(button.id === 'postpone-update') await chooseUpdate('later');
  if(button.id === 'install-update') await chooseUpdate('now');
  if(button.id === 'settings-button') {await flush();renderSettings();$('#settings-dialog').showModal();}
  if(button.id === 'new-project' || button.id === 'rename-project') {await flush();openProjectDialog(button.id === 'rename-project');}
  if(button.id === 'new-task') {
   await flush();
   $('#new-form').reset();
   renderNewTaskModules(state.unclassified);
   $('#form-error').textContent = '';
   $('#new-dialog').showModal();
   $('#new-title-input').focus();
  }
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
  if(input.id === 'new-task-module') {
   const creatingModule = input.value === '';
   $('#new-task-module-field').hidden = !creatingModule;
   if(creatingModule) $('#new-task-module-name').focus();
  }
  if(input.id === 'module-filter') {p0OpenOnly=false;moduleFilter=input.value;renderBoard();}
  if(input.id === 'priority-filter') {p0OpenOnly=false;priorityFilter=input.value;renderBoard();}
  if(input.id === 'task-module') {
   const module = input.value;
   await saveNote();
   if(module !== task().module) await updateTask(selectedId,{module});
  }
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
  if(input.id === 'startup-update') await setPreference({startup_update:input.checked});
  if(input.id === 'no-auto-update') await setPreference({startup_update:!input.checked});
 } catch(error) {toast(error.message,true);}
});
$('#module-form').addEventListener('submit', async event => {
 event.preventDefault();
 const name = $('#module-name').value.trim();
 if(!name) {$('#module-error').textContent = '请输入模块名称。';return;}
 if(name === editingModule) {editModule();return;}
 await saveModule(editingModule ? 'renameModule' : 'createModule',name,editingModule);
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
 event.preventDefault();
 const {new_module,...fields} = Object.fromEntries(new FormData(event.target));
 fields.module = fields.module || new_module.trim();
 if(!fields.title.trim()||!fields.module||!fields.acceptance.trim()) {$('#form-error').textContent='请填写任务标题、所属模块与验收标准。';return;}
 const submit=$('button[type=submit]',event.target);submit.disabled=true;
 try {const next=await request('add',{project_id:state.project_id,hash:state.hash,...fields});applyState(next);$('#new-dialog').close();await selectPage('board');await openTask(state.doc.tasks.at(-1).id);toast('任务已创建，历史已记录');}
 catch(error) {$('#form-error').textContent=error.message;}
 finally {submit.disabled=false;}
});
$('#update-dialog').addEventListener('close',() => {
 dismissedTag = offeredUpdate?.tag;
});
$$('dialog').forEach(dialog => {
 dialog.addEventListener('close',showPendingUpdate);
 dialog.addEventListener('cancel',event=>{event.preventDefault();closeDialog(dialog.id).catch(error=>toast(error.message,true));});
 dialog.addEventListener('click',event=>{const rect=dialog.getBoundingClientRect();if(event.target===dialog&&(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom))closeDialog(dialog.id).catch(error=>toast(error.message,true));});
});
document.addEventListener('keydown',event=>{
 if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'&&!$$('dialog[open]').length){event.preventDefault();selectPage('board').then(()=>$('#search').focus());}
});
$('#search-icon').innerHTML=icon('search');$('#refresh').innerHTML=icon('refresh');
$('#settings-button').innerHTML=icon('settings')+'<span>设置</span>';
$('#update-complete-icon').innerHTML=icon('check');
$$('[data-icon]').forEach(element=>element.innerHTML=icon(element.dataset.icon));
$$('[data-view]').forEach(button=>button.innerHTML=icon(button.dataset.view));
if(window.chrome?.webview) {window.chrome.webview.addEventListener('message',event=>receive(event.data));window.chrome.webview.postMessage({op:'ready'});}
else {$('#overview-page').textContent='请通过桌面工作台打开，以连接本地任务文件。';$('#app').setAttribute('aria-busy','false');}
window.taskApp={flush,getSnapshot:()=>state,getView:()=>({page,selectedId,moduleFilter,statusFilter,layout}),receive};
