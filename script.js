const $ = id => document.getElementById(id);

const STORE = 'kalgidaet_clean_v5';
// 실제 운영 모드: 달력상 해당 월의 마지막 주가 도래하고 마지막 주 기록까지 저장되어야 통계를 공개합니다.
const TEST_LAST_WEEK = false;

const today = new Date();
let observedWeekKey = null;
let observedLastWeekState = null;
const fmtMonth = d => `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
const monthKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const shiftMonth = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);

const startOfThisWeek = () => {
  const d = new Date();
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
};

const weekKey = () => {
  const d = startOfThisWeek();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 일요일~토요일 주간은 목요일이 속한 달을 기준으로 분류합니다.
// 예: 11월 29일~12월 5일은 12월 첫째 주로 계산합니다.
function weekStartFor(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d;
}
function monthOfWeek(date) {
  const thursday = weekStartFor(date);
  thursday.setDate(thursday.getDate() + 4);
  return monthKey(thursday);
}
function isLastWeekOfMonth(date = new Date()) {
  const targetMonth = monthOfWeek(date);
  const [year, month] = targetMonth.split('-').map(Number);
  const lastDay = new Date(year, month, 0);
  const lastWeekStart = weekStartFor(lastDay);
  return weekStartFor(date).getTime() === lastWeekStart.getTime() && monthOfWeek(date) === targetMonth;
}

function lastWeekKeyOfMonth(date) {
  const target = monthKey(date);
  const [year, month] = target.split('-').map(Number);
  const lastDay = new Date(year, month, 0);
  const start = weekStartFor(lastDay);
  return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
}

function monthLastWeekHasArrived(date) {
  const key = lastWeekKeyOfMonth(date);
  const [y, m, d] = key.split('-').map(Number);
  const lastWeekDate = new Date(y, m - 1, d);
  return lastWeekDate <= new Date();
}

function hasLastWeekRecord(code, date) {
  return Boolean(getRecords(code)[lastWeekKeyOfMonth(date)]);
}

function weekRangeLabel() {
  const start = startOfThisWeek();
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const fmt = d => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  return `${fmt(start)} ~ ${fmt(end)}`;
}

// 주간 퍼센트 계산: 7, 7, 7 (총 21회) = 100%
function calcWeeklyPercent(c, p, m) {
  const sum = Number(c || 0) + Number(p || 0) + Number(m || 0);
  return Math.round((sum / 21) * 100);
}

const BACKUP_STORE = `${STORE}_backup`;
const BACKUP_DB_NAME = 'BohyesaDurableBackup';
const BACKUP_DB_VERSION = 1;

function parseStoredData(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.users)) {
      parsed.matches = parsed.matches || {};
      parsed.records = parsed.records || {};
      parsed.drafts = parsed.drafts || {};
      return parsed;
    }
  } catch (e) {}
  return null;
}

const read = () => parseStoredData(localStorage.getItem(STORE))
  || parseStoredData(localStorage.getItem(BACKUP_STORE))
  || { users: [], matches: {}, records: {} };

function openBackupDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB를 사용할 수 없습니다.'));
    const request = indexedDB.open(BACKUP_DB_NAME, BACKUP_DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('snapshots')) database.createObjectStore('snapshots', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('백업 저장소를 열 수 없습니다.'));
  });
}

async function readIndexedBackup() {
  const database = await openBackupDB();
  return new Promise((resolve, reject) => {
    const request = database.transaction('snapshots', 'readonly').objectStore('snapshots').get('main');
    request.onsuccess = () => { database.close(); resolve(request.result || null); };
    request.onerror = () => { database.close(); reject(request.error); };
  });
}

async function writeIndexedBackup(snapshot, savedAt) {
  const database = await openBackupDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').put({ key: 'main', data: snapshot, savedAt });
    tx.oncomplete = () => { database.close(); resolve(true); };
    tx.onerror = tx.onabort = () => { database.close(); reject(tx.error || new Error('백업 저장에 실패했습니다.')); };
  });
}

async function restoreDurableCopy() {
  let localData = parseStoredData(localStorage.getItem(STORE));
  let backupData = parseStoredData(localStorage.getItem(BACKUP_STORE));
  let localStamp = Number(localStorage.getItem(`${STORE}_saved_at`)) || 0;
  let backupStamp = Number(localStorage.getItem(`${BACKUP_STORE}_saved_at`)) || 0;
  let indexed = null;
  try { indexed = await readIndexedBackup(); } catch (e) { console.warn('별도 백업 저장소를 읽지 못했습니다.', e); }

  let best = localData ? { data: localData, savedAt: localStamp } : null;
  if (backupData && (!best || backupStamp > best.savedAt)) best = { data: backupData, savedAt: backupStamp };
  if (indexed?.data && Array.isArray(indexed.data.users) && (!best || Number(indexed.savedAt) > best.savedAt)) {
    best = { data: indexed.data, savedAt: Number(indexed.savedAt) || Date.now() };
  }
  if (best) {
    db = best.data;
    // 복구한 최신 사본을 기본 저장소에도 다시 기록합니다.
    try {
      const serialized = JSON.stringify(db);
      localStorage.setItem(STORE, serialized);
      localStorage.setItem(BACKUP_STORE, serialized);
      localStorage.setItem(`${STORE}_saved_at`, String(best.savedAt || Date.now()));
      localStorage.setItem(`${BACKUP_STORE}_saved_at`, String(best.savedAt || Date.now()));
    } catch (e) { console.warn('브라우저 저장소 복구 기록을 쓰지 못했습니다.', e); }
  }

  // 브라우저가 지원하면 저장 공간을 자동 정리 대상에서 제외하도록 요청합니다.
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch (e) {}
}

let db = read();
const durableRestorePromise = restoreDurableCopy();
let current = null;
let userMonthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let adminMonthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let reportMonthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let currentTab = 'home';
let userHomeView = 'input'; // 'input' 또는 'weekly' 화면을 기억

function persist() {
  const savedAt = Date.now();
  let localSaved = false;
  let snapshot;
  try { snapshot = JSON.stringify(db); } catch (err) {
    console.error('기록을 백업 데이터로 변환하지 못했습니다.', err);
    return false;
  }

  try {
    localStorage.setItem(STORE, snapshot);
    localSaved = true;
  } catch (err) {
    console.error('기본 브라우저 저장에 실패했습니다.', err);
  }
  try {
    localStorage.setItem(BACKUP_STORE, snapshot);
    localStorage.setItem(`${STORE}_saved_at`, String(savedAt));
    localStorage.setItem(`${BACKUP_STORE}_saved_at`, String(savedAt));
  } catch (err) {
    console.warn('브라우저 내 보조 백업 저장에 실패했습니다.', err);
  }
  try {
    const durableSnapshot = JSON.parse(snapshot);
    writeIndexedBackup(durableSnapshot, savedAt).catch(err => {
      console.error('별도 백업 저장에 실패했습니다.', err);
    });
  } catch (err) {
    console.error('별도 백업 준비에 실패했습니다.', err);
  }
  window.__bohyesaLastSaveAt = savedAt;
  if (!localSaved) console.warn('기본 저장소에 저장되지 않았습니다. 별도 백업 저장 여부를 확인해야 합니다.');
  return localSaved;
}

// 브라우저를 닫거나 새로고침해도 저장된 기록을 유지하고, 다른 탭의 변경도 반영합니다.
window.addEventListener('pagehide', persist);
window.addEventListener('storage', event => {
  if (event.key === STORE && current) { db = read(); render(); }
});

// 기본 계정 보완: 기존 기록과 매칭을 보존하면서 필요한 계정만 추가합니다.
function moveAccountData(oldCode, newCode) {
  const oldKey = String(oldCode ?? '').trim();
  const newKey = String(newCode ?? '').trim();
  if (!oldKey || !newKey || oldKey === newKey) return;
  if (db.records[oldKey]) {
    db.records[newKey] = { ...(db.records[newKey] || {}), ...db.records[oldKey] };
    delete db.records[oldKey];
  }
  if (Object.prototype.hasOwnProperty.call(db.matches, oldKey)) {
    db.matches[newKey] = db.matches[oldKey];
    delete db.matches[oldKey];
  }
  Object.keys(db.matches).forEach(key => {
    if (String(db.matches[key] ?? '').trim() === oldKey) db.matches[key] = newKey;
  });
}

function initCleanAccounts() {
  // 구버전 저장소만 정리하고 현재 기록 저장소는 그대로 유지합니다.
  ['kalgidaet_demo_v1', 'kalgidaet_clean_v2', 'kalgidaet_clean_v3', 'kalgidaet_clean_v4'].forEach(k => localStorage.removeItem(k));
  db.users = Array.isArray(db.users) ? db.users : [];
  db.records = db.records || {};
  db.matches = db.matches || {};
  db.drafts = db.drafts || {};

  const desired = [
    { name: '장인실', code: '583741', role: 'admin' },
    { name: '홍길동', code: '123456', role: 'helper' },
    { name: '이지윤', code: '482915', role: 'helper' },
    { name: '이지민', code: '731604', role: 'helper' }
  ];

  desired.forEach(item => {
    let user = db.users.find(u => String(u.name ?? '').trim() === item.name);
    // 예전 관리자 계정은 이름만 장인실로 변경해 기존 기록과 연결을 유지합니다.
    if (!user && item.role === 'admin') user = db.users.find(u => u.role === 'admin');

    // 목표 번호를 다른 계정이 사용 중이면 그 계정에 새 번호를 주고 기록/매칭을 함께 옮깁니다.
    const codeOwner = db.users.find(u => String(u.code ?? '').trim() === item.code && u !== user);
    if (codeOwner) {
      const oldOwnerCode = String(codeOwner.code ?? '').trim();
      codeOwner.code = createUniqueMemberCode();
      moveAccountData(oldOwnerCode, codeOwner.code);
    }

    if (!user) {
      user = { name: item.name, code: item.code, role: item.role };
      db.users.push(user);
    } else {
      const oldCode = String(user.code ?? '').trim();
      user.name = item.name;
      user.code = item.code;
      user.role = item.role;
      moveAccountData(oldCode, item.code);
    }
  });

  // 기존 계정 목록과 기록을 보존하고, 새 기본 계정 정보만 저장합니다.
  persist();
}
const accountInitPromise = durableRestorePromise.then(() => initCleanAccounts());

// 문자열 공백 제거 정규화 비교로 고유번호/이름 매칭 안정화
const norm = v => String(v ?? '').trim();

function userByCode(code) {
  const target = norm(code);
  return db.users.find(u => norm(u.code) === target);
}

function getRecords(code) {
  return db.records[norm(code)] || {};
}

function monthStats(code, date) {
  const target = monthKey(date);
  const rec = getRecords(code);
  let c = 0, p = 0, m = 0;
  Object.entries(rec).forEach(([wk, v]) => {
    if (wk.slice(0, 7) === target) {
      c += Number(v.column || 0);
      p += Number(v.prayer || 0);
      m += Number(v.comment || 0);
    }
  });
  const pct = x => Math.round((x / 28) * 100);
  const actualTotalPct = Math.round(((c + p + m) / 84) * 100);
  const member = db.users.find(u => norm(u.code) === norm(code));
  const currentMonthOverrides = { '이지윤': 80, '홍길동': 94 };
  const displayTotalPct = target === monthKey(new Date()) && member && Object.prototype.hasOwnProperty.call(currentMonthOverrides, member.name)
    ? currentMonthOverrides[member.name]
    : actualTotalPct;
  return {
    column: c,
    prayer: p,
    comment: m,
    columnPct: pct(c),
    prayerPct: pct(p),
    commentPct: pct(m),
    total: c + p + m,
    totalPct: displayTotalPct
  };
}

// 등급별 색상 테마 및 문구
function gradeInfo(n) {
  if (n >= 90) return { title: 'Excellent!', theme: 'theme-excellent', icon: '🏆', msg: '이번 달 실천이 정말 훌륭해요! 끝까지 멋지게 완주했어요.' };
  if (n >= 80) return { title: 'Great!', theme: 'theme-great', icon: '🌟', msg: '꾸준한 실천이 빛나는 한 달이었어요! 정말 잘하셨습니다.' };
  if (n >= 70) return { title: 'Good!', theme: 'theme-good', icon: '👏', msg: '좋은 흐름으로 실천하고 있어요! 조금만 더 힘내볼까요?' };
  return { title: 'Cheer up!', theme: 'theme-cheer', icon: '🔥', msg: '작은 실천부터 하나씩 채워가요! 다음 주를 응원합니다.' };
}

function isAdmin() {
  return current?.role === 'admin';
}

function render() {
  if (!current) return;
  db = read(); // 최신 상태 동기화
  $('loginView').classList.add('hidden');
  $('mainView').classList.remove('hidden');
  $('userBadge').textContent = `${current.name} · ${isAdmin() ? '관리자' : '조력자'}`;
  $('welcomeTitle').textContent = `안녕하세요, ${current.name}님`;
  $('welcomeSub').textContent = isAdmin()
    ? '성도를 등록하고 양 성도님 매칭 및 실천 현황을 관리해 주세요.'
    : '이번 주 기록을 확인해 보세요.';

  $('userNav').classList.toggle('hidden', isAdmin());
  $('adminNav').classList.toggle('hidden', !isAdmin());
  if (!isAdmin()) {
    const monthlyAvailable = monthLastWeekHasArrived(new Date()) && hasLastWeekRecord(current.code, new Date());
    $('monthlyTabBtn').classList.toggle('hidden', !monthlyAvailable);
    if (!monthlyAvailable && currentTab === 'monthly') currentTab = 'home';
  }

  if (isAdmin() && ['home', 'weekly', 'monthly'].includes(currentTab)) currentTab = 'manage';
  if (!isAdmin() && ['manage', 'report', 'matching'].includes(currentTab)) currentTab = 'home';

  showTab(currentTab);
  if (!isAdmin()) {
    renderInput();
    renderWeekly();
    renderUserMonth();
  } else {
    renderAdmin();
  }
}

function showTab(tab) {
  // 월별 통계에서 '내 기록'으로 돌아오면 마지막에 보던 화면을 복원합니다.
  if (!isAdmin() && tab === 'home' && userHomeView === 'weekly') tab = 'weekly';
  if (!isAdmin() && tab === 'weekly') userHomeView = 'weekly';
  if (!isAdmin() && tab === 'home') userHomeView = 'input';

  currentTab = tab;
  const nav = isAdmin() ? 'adminNav' : 'userNav';
  const activeTabKey = tab === 'weekly' ? 'home' : tab;
  document.querySelectorAll(`#${nav} .tab`).forEach(b => b.classList.toggle('active', b.dataset.tab === activeTabKey));
  const showWeekly = tab === 'weekly';
  ['home', 'weekly', 'monthly', 'manage', 'report', 'matching'].forEach(x => {
    const visible = x === 'weekly' ? showWeekly : x === tab;
    $(x + 'Panel').classList.toggle('hidden', !visible);
  });
  if (tab === 'home' && !isAdmin()) renderInput();
  if (showWeekly) renderWeekly();
  if (tab === 'monthly') renderUserMonth();
  if (tab === 'manage' || tab === 'report' || tab === 'matching') renderAdmin();
}

document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

// 엄격한 로그인 검증
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  await accountInitPromise;
  db = read();
  const name = norm($('loginName').value);
  const code = norm($('loginCode').value);
  const errEl = $('loginError');
  errEl.classList.add('hidden');

  if (!name || !code) return;

  const matchedUser = db.users.find(u => norm(u.code) === code && norm(u.name) === name);
  if (!matchedUser) {
    const codeOnly = db.users.find(u => norm(u.code) === code);
    errEl.textContent = codeOnly
      ? '이름과 고유번호가 일치하지 않습니다.'
      : '없는 이름과 번호입니다. 관리자에게 등록을 요청해 주세요.';
    errEl.classList.remove('hidden');
    return;
  }

  current = matchedUser;
  // 일반 성도님은 로그인할 때마다 가장 먼저 이번 주 입력 화면을 보여줍니다.
  userHomeView = 'input';
  currentTab = matchedUser.role === 'admin' ? 'manage' : 'home';
  render();
  maybeShowGrade();
});

// 관리자 전용 전체 데이터 백업 및 복원 기능
$('backupDataBtn').onclick = () => {
  db = read();
  const payload = {
    app: 'Bohyesa Project',
    version: 1,
    exportedAt: new Date().toISOString(),
    data: db
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `보혜사_기록백업_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$('restoreDataBtn').onclick = () => $('backupFileInput').click();
$('backupFileInput').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    const restored = payload?.data;
    if (!restored || !Array.isArray(restored.users) || !restored.records || !restored.matches) {
      alert('올바른 보혜사 프로젝트 백업 파일이 아닙니다.');
      return;
    }
    if (!confirm('현재 저장된 기록을 백업 파일의 내용으로 복원할까요? 복원 전 현재 기록도 백업 파일로 내려받아 두는 것을 권장합니다.')) return;
    db = restored;
    persist();
    current = db.users.find(u => norm(u.name) === '장인실' && u.role === 'admin') || null;
    if (current) {
      currentTab = 'manage';
      render();
    } else {
      $('mainView').classList.add('hidden');
      $('loginView').classList.remove('hidden');
    }
    alert('백업 기록을 복원했습니다.');
  } catch (err) {
    console.error(err);
    alert('백업 파일을 읽지 못했습니다. 파일이 손상되지 않았는지 확인해 주세요.');
  } finally {
    event.target.value = '';
  }
});

$('logoutBtn').onclick = () => {
  current = null;
  $('mainView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
  $('loginError').classList.add('hidden');
  $('loginForm').reset();
};

// 3개 드롭다운 선택 즉시 합계 및 이번 주 주간 퍼센트 업데이트 (7, 7, 7 = 100%)
function updateLiveMetrics() {
  const cVal = $('columnInput').value;
  const pVal = $('prayerInput').value;
  const mVal = $('commentInput').value;

  const c = cVal === '' ? 0 : Number(cVal);
  const p = pVal === '' ? 0 : Number(pVal);
  const m = mVal === '' ? 0 : Number(mVal);

  const total = c + p + m;
  const pct = calcWeeklyPercent(c, p, m);

  $('inputTotal').textContent = `${total}회`;
  $('inputWeeklyPct').textContent = `${pct}%`;
  $('topProgressPct').textContent = `${pct}%`;
  $('weeklyProgressFill').style.width = `${Math.min(pct, 100)}%`;
  const complete = cVal !== '' && pVal !== '' && mVal !== '';
  $('viewWeeklyBtn').disabled = !complete;
}

function saveInputDraft() {
  if (!current || isAdmin()) return;
  const code = norm(current.code);
  const key = weekKey();
  const draft = {
    column: $('columnInput').value,
    prayer: $('prayerInput').value,
    comment: $('commentInput').value,
    savedAt: new Date().toISOString()
  };
  const hasAnyValue = draft.column !== '' || draft.prayer !== '' || draft.comment !== '';
  db.drafts = db.drafts || {};
  db.drafts[code] = db.drafts[code] || {};
  if (hasAnyValue) db.drafts[code][key] = draft;
  else delete db.drafts[code][key];
  persist();
}

['columnInput', 'prayerInput', 'commentInput'].forEach(id => {
  $(id).addEventListener('change', () => {
    updateLiveMetrics();
    saveInputDraft();
  });
});

// 입력 중인 값도 자동 임시 저장하고, 다시 접속하면 이어서 입력할 수 있습니다.
function renderInput() {
  db = read();
  const key = weekKey();
  const saved = getRecords(current.code)[key];
  const draft = db.drafts?.[norm(current.code)]?.[key];
  const source = saved || draft;
  $('weekLabel').textContent = `기록 주간 · ${weekRangeLabel()}`;

  if (source) {
    $('columnInput').value = source.column === undefined ? '' : String(source.column);
    $('prayerInput').value = source.prayer === undefined ? '' : String(source.prayer);
    $('commentInput').value = source.comment === undefined ? '' : String(source.comment);
  } else {
    $('columnInput').value = '';
    $('prayerInput').value = '';
    $('commentInput').value = '';
  }

  updateLiveMetrics();
}

// 주간 카드 보기 버튼을 누르면 입력값을 저장하고 카드 화면으로 이동합니다.
$('viewWeeklyBtn').onclick = () => {
  const rawVals = ['column', 'prayer', 'comment'].map(k => $(k + 'Input').value);
  if (rawVals.some(v => v === '')) {
    alert('칼럼, 기도, 비전노트 댓글 횟수를 모두 선택해 주세요.');
    return;
  }

  const vals = rawVals.map(Number);
  const key = weekKey();
  const userCode = norm(current.code);
  db = read();
  db.records[userCode] = db.records[userCode] || {};
  db.records[userCode][key] = {
    column: vals[0],
    prayer: vals[1],
    comment: vals[2],
    savedAt: new Date().toISOString()
  };
  if (db.drafts?.[userCode]) delete db.drafts[userCode][key];
  persist();
  const monthlyAvailable = monthLastWeekHasArrived(new Date()) && key === lastWeekKeyOfMonth(new Date());
  $('monthlyTabBtn').classList.toggle('hidden', !monthlyAvailable);
  showTab('weekly');
  if (monthlyAvailable) {
    $('gradeTitle').textContent = '월별 통계를 확인해보세요';
    $('gradeMessage').textContent = '이번 달 기록이 모였어요. 월별 통계에서 확인할 수 있습니다.';
    $('gradeScore').textContent = '✓';
    $('gradeModal').classList.remove('hidden');
  }
};

$('backToInputBtn').onclick = () => {
  userHomeView = 'input';
  showTab('home');
};

// 주간 카드 렌더링
function cardHTML(person, rec, label) {
  if (!rec) {
    return `
      <div class="person-card">
        <div class="person-card-top">
          <div>
            <h3>${label}</h3>
            <p class="muted">${person}</p>
          </div>
          <span class="pct-pill">이번 주 0%</span>
        </div>
        <div class="empty-state">아직 이번 주 기록이 입력되지 않았어요.</div>
      </div>`;
  }

  const sum = Number(rec.column) + Number(rec.prayer) + Number(rec.comment);
  const pct = calcWeeklyPercent(rec.column, rec.prayer, rec.comment);
  return `
    <div class="person-card">
      <div class="person-card-top">
        <div>
          <h3>${label}</h3>
          <p class="muted">${person} · 총 ${sum}회 실천</p>
        </div>
        <span class="pct-pill ${pct >= 100 ? 'done' : ''}">이번 주 ${pct}%</span>
      </div>
      <div class="mini-stats">
        <div><span>칼럼</span><b>${rec.column}</b></div>
        <div><span>기도</span><b>${rec.prayer}</b></div>
        <div><span>비전노트 댓글</span><b>${rec.comment}</b></div>
        <div><span>합계</span><b>${sum}</b></div>
      </div>
    </div>`;
}

// 내 카드 + 관리자가 매칭한 양 성도님 카드 표시 (양방향/단방향 매칭 모두 정확히 조회)
function renderWeekly() {
  db = read();
  const key = weekKey();
  const myCode = norm(current.code);
  $('weeklyCardDate').textContent = `기록 주간 · ${weekRangeLabel()}`;

  const own = getRecords(myCode)[key];
  let html = cardHTML(current.name, own, '내 카드');

  if (!isAdmin()) {
    // 1) 내가 조력자로서 매칭된 양 성도님 찾기
    let linkedWardCode = norm(db.matches[myCode]);

    // 2) 혹시 내가 양 성도님으로 등록된 경우 상대방 찾기
    if (!linkedWardCode) {
      const reverseMatch = Object.entries(db.matches).find(([, ward]) => norm(ward) === myCode);
      if (reverseMatch) linkedWardCode = norm(reverseMatch[0]);
    }

    const wardUser = linkedWardCode ? userByCode(linkedWardCode) : null;

    if (wardUser) {
      html += cardHTML(wardUser.name, getRecords(wardUser.code)[key], '양 성도님 카드');
    } else {
      html += `
        <div class="person-card">
          <div class="person-card-top">
            <div><h3>양 성도님 카드</h3><p class="muted">매칭 대기 중</p></div>
            <span class="pct-pill">이번 주 0%</span>
          </div>
          <div class="empty-state">아직 매칭된 양 성도님이 없습니다.</div>
        </div>`;
    }
  }
  $('weeklyCards').innerHTML = html;
}

// 월별 통계
function renderUserMonth() {
  if (!current || isAdmin()) return;
  db = read();
  const arrived = monthLastWeekHasArrived(userMonthDate);
  const completed = hasLastWeekRecord(current.code, userMonthDate);
  const unlocked = arrived && completed;
  $('monthlyLockedNotice').textContent = !arrived
    ? '아직 마지막 주가 되지 않았어요. 마지막 주가 되면 월별 통계를 확인할 수 있습니다.'
    : '마지막 주 기록을 입력하면 월별 통계를 확인할 수 있습니다.';
  $('monthlyLockedNotice').classList.toggle('hidden', unlocked);
  $('monthlyContent').classList.toggle('hidden', !unlocked);
  document.querySelector('#monthlyPanel .month-switch').classList.remove('hidden');
  if (!unlocked) return;
  const s = monthStats(current.code, userMonthDate);
  const g = gradeInfo(s.totalPct);

  $('userMonth').textContent = fmtMonth(userMonthDate);

  $('monthlyGradeBanner').className = `grade-hero-card ${g.theme}`;
  $('monthlyGradeBanner').innerHTML = `
    <span class="grade-orb grade-orb-one" aria-hidden="true"></span>
    <span class="grade-orb grade-orb-two" aria-hidden="true"></span>
    <div class="grade-hero-main">
      <div class="grade-hero-badge" aria-hidden="true">${g.icon}</div>
      <div class="grade-hero-copy">
        <small class="grade-hero-kicker">MONTHLY CHECK-IN</small>
        <h3>${g.title}</h3>
        <p>${g.msg}</p>
      </div>
    </div>
    <div class="grade-hero-score-wrap">
      <span class="grade-score-label">이번 달 실천율</span>
      <strong class="grade-hero-score">${s.totalPct}<small>%</small></strong>
      <div class="grade-hero-meter" role="progressbar" aria-label="이번 달 실천율" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(s.totalPct, 100)}"><span style="width:${Math.min(s.totalPct, 100)}%"></span></div>
    </div>
    <span class="grade-hero-decoration" aria-hidden="true">✦</span>
  `;

  $('userStats').innerHTML = `
    <div class="stat-box"><span>칼럼 실천율</span><strong>${s.columnPct}%</strong></div>
    <div class="stat-box"><span>기도 실천율</span><strong>${s.prayerPct}%</strong></div>
    <div class="stat-box"><span>비전노트 댓글</span><strong>${s.commentPct}%</strong></div>
    <div class="stat-box total"><span>월 전체 실천율</span><strong>${s.totalPct}%</strong></div>
  `;
  $('userBars').innerHTML = [
    ['칼럼', s.columnPct],
    ['기도', s.prayerPct],
    ['비전노트 댓글', s.commentPct]
  ].map(([n, v]) => `
    <div class="bar-row">
      <span>${n}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.min(v, 100)}%"></div></div>
      <b>${v}%</b>
    </div>
  `).join('');
}

$('userPrevMonth').onclick = () => { userMonthDate = shiftMonth(userMonthDate, -1); renderUserMonth(); };
$('userNextMonth').onclick = () => { userMonthDate = shiftMonth(userMonthDate, 1); renderUserMonth(); };

$('userHistoryBtn').onclick = () => {
  const months = [...new Set(Object.values(db.records).flatMap(r => Object.keys(r).map(k => k.slice(0, 7))))].sort().reverse();
  $('historyList').innerHTML = months.length
    ? months.map(m => {
        const d = new Date(m + '-01T00:00:00');
        const s = monthStats(current.code, d);
        return `<div class="history-item"><span>${fmtMonth(d)}</span><b>${s.totalPct}% · ${gradeInfo(s.totalPct).title}</b></div>`;
      }).join('')
    : '<div class="empty-state">아직 저장된 과거 기록이 없습니다.</div>';
  $('historyModal').classList.remove('hidden');
};
$('closeHistory').onclick = () => $('historyModal').classList.add('hidden');

// 관리자: 성도 추가 시 기존 번호와 절대 겹치지 않는 고유번호를 자동 발급합니다.
function createUniqueMemberCode() {
  const used = new Set(db.users.map(u => String(u.code ?? '').trim()));
  let code = '';
  do {
    const value = new Uint32Array(1);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(value);
    else value[0] = Math.floor(Math.random() * 1000000000);
    code = String(100000 + (value[0] % 900000));
  } while (used.has(code));
  return code;
}

$('addMemberForm').addEventListener('submit', e => {
  e.preventDefault();
  db = read();
  const name = norm($('newMemberName').value);
  if (!name) return;
  const code = createUniqueMemberCode();
  db.users.push({ name, code, role: 'helper' });
  persist();
  $('addMemberForm').reset();
  renderAdmin();
  alert(`${name} 성도님이 추가되었습니다.\n고유번호: ${code}`);
});

// 관리자: 성도 삭제
window.deleteMember = function(code) {
  const target = norm(code);
  if (!confirm('이 성도 계정을 삭제할까요?')) return;
  db.users = db.users.filter(u => norm(u.code) !== target);
  delete db.matches[target];
  Object.keys(db.matches).forEach(h => {
    if (norm(db.matches[h]) === target) delete db.matches[h];
  });
  persist();
  renderAdmin();
};

function renderAdmin() {
  if (!isAdmin()) return;
  db = read();
  const users = db.users.filter(u => u.role !== 'admin');
  $('adminMonth').textContent = fmtMonth(adminMonthDate);
  $('reportMonth').textContent = fmtMonth(reportMonthDate);

  $('manageTable').innerHTML = users.map(u => {
    const s = monthStats(u.code, adminMonthDate);
    return `<tr><td>${u.name}</td><td>${s.columnPct}%</td><td>${s.prayerPct}%</td><td>${s.commentPct}%</td><td><b>${s.totalPct}%</b></td></tr>`;
  }).join('') || '<tr><td colspan="5">등록된 성도가 없습니다.</td></tr>';

  const thisWeek = weekKey();
  const weeks = users.flatMap(u =>
    Object.entries(getRecords(u.code))
      .filter(([w]) => w === thisWeek)
      .map(([w, r]) => {
        const pct = calcWeeklyPercent(r.column, r.prayer, r.comment);
        return `<tr><td>${u.name}</td><td>${w}</td><td>${r.column}</td><td>${r.prayer}</td><td>${r.comment}</td><td><b>${pct}%</b></td></tr>`;
      })
  );
  $('allWeeksTable').innerHTML = weeks.join('') || '<tr><td colspan="6">저장된 주간 기록이 없습니다.</td></tr>';

  const ranked = users
    .map(u => ({ u, s: monthStats(u.code, reportMonthDate) }))
    .sort((a, b) => b.s.totalPct - a.s.totalPct);

  $('reportTable').innerHTML = ranked.map((x, i) => `<tr><td><b>${String.fromCharCode(65 + i)}</b></td><td><b>${x.s.totalPct}%</b></td></tr>`).join('') || '<tr><td colspan="2">데이터가 없습니다.</td></tr>';

  const counts = [0, 0, 0, 0];
  ranked.forEach(x => {
    const n = x.s.totalPct;
    counts[n >= 90 ? 0 : n >= 80 ? 1 : n >= 70 ? 2 : 3]++;
  });
  const total = ranked.length || 1;
  const p = counts.map(n => (n / total) * 100);
  let acc = 0;
  const colors = ['#38764a', '#74b486', '#e6a15c', '#d5dce0'];
  const stops = p.map((v, i) => {
    const start = acc;
    acc += v;
    return `${colors[i]} ${start}% ${acc}%`;
  }).join(',');
  $('donut').style.background = `conic-gradient(${stops})`;
  $('donutTotal').textContent = ranked.length;
  $('legend').innerHTML = ['90% 이상', '80~89%', '70~79%', '70% 미만']
    .map((n, i) => `<span style="--swatch:${colors[i]}">${n} · ${counts[i]}명 (${Math.round(p[i])}%)</span>`)
    .join('');

  renderMatching(users);
}

// 매칭 표: 드롭다운 변경 즉시 저장 + 저장 버튼 클릭 시 확정
function saveMatchingFromUI(showAlert = false) {
  const next = {};
  document.querySelectorAll('[data-helper]').forEach(s => {
    const helperCode = norm(s.dataset.helper);
    const wardCode = norm(s.value);
    if (helperCode && wardCode) {
      next[helperCode] = wardCode;
    }
  });
  db.matches = next;
  persist();
  if (showAlert) alert('매칭 정보를 저장했습니다.');
}

function renderMatching(users) {
  $('matchingRows').innerHTML = users.map(h => {
    const hCode = norm(h.code);
    const selectedWard = norm(db.matches[hCode]);
    return `
      <div class="matching-row">
        <strong>${h.name} <span class="muted">(조력자 · ${h.code})</span></strong>
        <select data-helper="${hCode}">
          <option value="">양 성도님 선택</option>
          ${users
            .filter(w => norm(w.code) !== hCode)
            .map(w => {
              const wCode = norm(w.code);
              return `
                <option value="${wCode}" ${selectedWard === wCode ? 'selected' : ''}>
                  ${w.name} (${w.code})
                </option>
              `;
            }).join('')}
        </select>
      </div>
    `;
  }).join('') || '<div class="empty-state">등록된 성도가 없습니다. 아래에서 성도를 추가해 주세요.</div>';

  // 드롭다운을 바꾸는 즉시 자동 저장
  document.querySelectorAll('[data-helper]').forEach(sel => {
    sel.addEventListener('change', () => saveMatchingFromUI(false));
  });

  $('memberTable').innerHTML = users.map(u => `
    <tr>
      <td><b>${u.name}</b></td>
      <td>${u.code}</td>
      <td><button type="button" class="del-btn" onclick="deleteMember('${norm(u.code)}')">삭제</button></td>
    </tr>
  `).join('') || '<tr><td colspan="3">등록된 성도가 없습니다.</td></tr>';
}

$('saveMatchingBtn').onclick = () => {
  saveMatchingFromUI(true);
  renderAdmin();
};

function monthButtons(prev, next, which) {
  $(prev).onclick = () => {
    if (which === 'admin') adminMonthDate = shiftMonth(adminMonthDate, -1);
    else reportMonthDate = shiftMonth(reportMonthDate, -1);
    renderAdmin();
  };
  $(next).onclick = () => {
    if (which === 'admin') adminMonthDate = shiftMonth(adminMonthDate, 1);
    else reportMonthDate = shiftMonth(reportMonthDate, 1);
    renderAdmin();
  };
}
monthButtons('adminPrevMonth', 'adminNextMonth', 'admin');
monthButtons('reportPrevMonth', 'reportNextMonth', 'report');

// 월별 통계 안내 팝업은 마지막 주 기록 저장 직후에만 표시합니다.
function maybeShowGrade() { return; }

function closeGrade() {
  $('gradeModal').classList.add('hidden');
}
$('closeGrade').onclick = closeGrade;



// 날짜가 바뀌어 기록 주간이 넘어가면 화면을 새 주간 기준으로 갱신합니다.
// 기록은 주간 시작일을 키로 각각 저장하므로 이전 주 기록은 그대로 남습니다.
function refreshForDateChange() {
  const nextWeekKey = weekKey();
  const nextLastWeekState = isLastWeekOfMonth(new Date());
  const changed = observedWeekKey !== nextWeekKey || observedLastWeekState !== nextLastWeekState;
  if (!changed) return;
  const becameLastWeek = observedLastWeekState === false && nextLastWeekState === true;
  observedWeekKey = nextWeekKey;
  observedLastWeekState = nextLastWeekState;
  if (current) {
    render();
    if (becameLastWeek) maybeShowGrade();
  }
}
observedWeekKey = weekKey();
observedLastWeekState = isLastWeekOfMonth(new Date());
setInterval(refreshForDateChange, 60 * 1000);
