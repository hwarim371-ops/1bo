const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
function app() {
  const storage = new Map();
  const context = vm.createContext({
    window: { APP_CONFIG: { projects: [{ name: "P" }, { name: "Q" }] }, SHEET_DATA: {}, alert() {}, confirm: () => true },
    document: { addEventListener() {}, body: { classList: { contains: () => false } } },
    navigator: { onLine: true },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    crypto: require("node:crypto").webcrypto, AbortSignal, console, setTimeout, clearTimeout
  });
  vm.runInContext(source, context);
  const run = (code) => vm.runInContext(code, context);
  run('elements.summaryStart = {value:""}; elements.summaryEnd = {value:""};');
  return { run, context, plain: (code) => JSON.parse(JSON.stringify(run(code))) };
}

test("project directory refresh preserves active project, legacy URL and unsent edits", async () => {
  const {run,context,plain}=app();
  context.document.querySelectorAll=()=>[];
  context.window.ProjectDirectory={enabled:true,list:async()=>[{name:"P",syncEndpoint:"new",managed:true},{name:"New",syncEndpoint:"central",managed:true}]};
  run('fillSelect=()=>{}; renderProjectSettings=()=>{}; elements.accessProjectSelect={value:"P"}; elements.projectSelect={value:"P"}; state.projects[0].syncEndpoint="legacy";state.entries=[{id:"pending",project:"P",status:"failed"}];state.sheetEdits={P:{draft:true}};');
  await run('refreshProjectDirectory({})');
  assert.equal(run('state.activeProject'),"P");assert.equal(run('state.projects[0].syncEndpoint'),"legacy");
  assert.equal(run('state.projects.find(p=>p.name==="New").managed'),true);
  assert.equal(run('state.entries[0].status'),"failed");assert.deepEqual(plain('state.sheetEdits'),{P:{draft:true}});
});
test("directory network failure leaves existing project list intact", async () => {
  const {run,context}=app();context.document.querySelectorAll=()=>[];
  context.window.ProjectDirectory={enabled:true,list:async()=>{throw new Error("offline")}};
  assert.equal(await run('refreshProjectDirectory({})'),false);assert.equal(run('state.projects.length'),2);
});
test("managed project flag survives local normalization",()=>{
  const {run}=app();assert.equal(run('normalizeProjects([{name:"new",managed:true}])[0].managed'),true);
});
test("explicit zero survives normalization and numeric parsing", () => {
  const { plain, run } = app();
  assert.equal(run('normalizeEntries([{cost:0}])[0].cost'), 0);
  assert.equal(run('normalizeMaterialOrders([{orderAmount:0,creditAmount:0}])[0].creditAmount'), 0);
  assert.equal(run('numberOrBlank("300,000원")'), 300000);
  assert.equal(run('numberOrBlank(Infinity)'), "");
  assert.equal(run('Number.isNaN(parseAmount("금액오류"))'), true);
});
test("all recorded work costs including unknown categories are counted", () => {
  const { plain } = app();
  const result = plain('calculateTotals([{cost:300000,costType:"",paymentStatus:"외상"}, {cost:400000,costType:"장비대",paymentStatus:"결제완료"}], [{orderAmount:500000,creditAmount:200000}], [])');
  assert.equal(result.totalCost, 1200000);
  assert.equal(result.paidAmount, 700000);
  assert.equal(result.credit, 500000);
  assert.equal(result.otherCost, 300000);
  assert.equal(result.difference, 0);
});
test("table, category and process totals use same complete work set", () => {
  const { run } = app();
  run('state.entries = [{id:"x",project:"P",cost:300000,costType:"기타",mainProcess:"공정",date:"2026-09-01"}]');
  assert.equal(run('workTableTotals(projectEntries()).totalCost'), 300000);
  assert.equal(run('buildProcessCostRows(projectEntries(), [])[0].total'), 300000);
  assert.equal(run('buildCategoryBreakdownRows("other", projectEntries(), [])[0].value'), 300000);
});
test("unknown and partial payment labels cannot imply full payment", () => {
  const { run } = app();
  assert.equal(run('isPaidPaymentStatus("부분결제")'), false);
  assert.equal(run('isPaidPaymentStatus("미지급")'), false);
  assert.equal(run('isPaidPaymentStatus("카드결제")'), true);
  assert.equal(run('summaryLedgerRows([{cost:100,paymentStatus:"부분결제"}],[],[])[0].issues.length > 0'), true);
});
test("invalid historical credit is exposed rather than silently capped", () => {
  const { run } = app();
  assert.equal(run('materialCreditAmount({orderAmount:100,creditAmount:150})'), 150);
  assert.equal(run('calculateTotals([], [{orderAmount:100,creditAmount:150}], []).difference'), -50);
  assert.throws(() => run('validateMaterialAmounts({orderAmount:100,creditAmount:150})'), /외상/);
});
test("dated extras are not repeated in another month; legacy dates remain untouched", () => {
  const { run } = app();
  run('state.extraSummaryItems = [{project:"P",id:"a",date:"2026-08-01",amount:100}, {project:"P",id:"b",date:"2026-09-01",amount:200}, {project:"P",id:"old",amount:300}]; elements.summaryStart.value="2026-09-01"; elements.summaryEnd.value="2026-09-30";');
  assert.equal(run('calculateTotals([],[]).totalCost'), 200);
  assert.equal(run('projectExtraSummaryItems().length'), 3);
  run('elements.summaryStart.value=""; elements.summaryEnd.value=""');
  assert.equal(run('calculateTotals([],[]).totalCost'), 600);
});
test("ledger sums match cards for valid data and all categories", () => {
  const { run } = app();
  run('state.entries=[{project:"P",id:"a",date:"2026-08-01",cost:100,paymentStatus:"결제완료",costType:"인건비"},{project:"P",id:"b",date:"2026-08-01",cost:20,paymentStatus:"외상",costType:""}]; state.materialOrders=[{project:"P",id:"m",date:"2026-08-01",orderAmount:80,creditAmount:50}];');
  assert.equal(run('sum(summaryLedgerRows(projectEntries(),projectMaterialOrders(),[]).map(r=>r.total))'), run('calculateTotals(projectEntries(),projectMaterialOrders(),[]).totalCost'));
  assert.equal(run('sum(summaryLedgerRows(projectEntries(),projectMaterialOrders(),[]).map(r=>r.credit))'), 70);
});
test("construction start date is independent from report dates and project", () => {
  const { run } = app();
  run('state.projects[0].constructionStartDate="2026-05-01"; state.projects[1].constructionStartDate="2026-07-01"; elements.summaryStart.value="2026-09-01";');
  assert.equal(run('getProjectStartDate()'), "2026-05-01");
  run('state.activeProject="Q"');
  assert.equal(run('getProjectStartDate()'), "2026-07-01");
});
test("work days count distinct dates while elapsed days include the start", () => {
  const { run } = app();
  run('state.projects[0].constructionStartDate="2026-05-01"; state.entries=[{project:"P",date:"2026-05-01"},{project:"P",date:"2026-05-01"},{project:"P",date:"2026-05-02"},{project:"P",date:"2026-04-01"},{project:"Q",date:"2026-05-03"}]; elements.summaryStart.value="2026-05-02"; elements.summaryEnd.value="2026-05-31";');
  assert.equal(run('calculateOperationStats().workDays'), 2);
  assert.equal(run('calculateOperationStats().periodWorkDays'), 1);
  assert.equal(run('elapsedDaysInclusive("2026-05-01","2026-05-01")'), 1);
});

test("old servers receive all-date snapshots from current Sheet records, independent of the browser's filter and cache", async () => {
  const { run, context, plain } = app();
  context.Date = class extends Date { static now() { return Date.parse("2026-12-01T15:01:00Z"); } };
  run(`
    elements.summaryStart.value="2026-12-01"; elements.summaryEnd.value="2026-12-31";
    state.entries=[{project:"P",date:"2026-12-02",cost:100000}];
    state.extraSummaryItems=[{project:"P",amount:99999,name:"미전송"}];
    var backup = {
      scriptVersion:REQUIRED_SCRIPT_VERSION,
      workEntries:[{date:"2026-11-10",cost:"900,000원",paymentStatus:"완납"},{date:"2026-12-02",cost:100000}],
      materialOrders:[{date:"",orderAmount:20000,creditAmount:3000}],
      stateData:{extraSummaryItems:[{name:"정산 추가비용",amount:55000}]}
    };
    var posted = [];
    loadSheetBackupJsonp=async()=>backup;
    syncPayload=async(type,rows)=>{posted.push({type, rows});return true;};
  `);
  assert.equal(await run("syncSharedSummarySnapshot()"), true);
  const snapshot = plain("posted[0]");
  const rows = Object.fromEntries(snapshot.rows.map((row) => [row.name, row.value]));
  assert.equal(snapshot.type, "summarySnapshot");
  assert.equal(rows["총공사비"], 1075000);
  assert.equal(rows["현지출액"], 972000);
  assert.equal(rows["외상"], 103000);
  assert.equal(rows["작업일"], "2일");
  assert.equal(rows["공사 시작일"], "2026-11-10");
  assert.equal(rows["경과일"], "23일");
  assert.equal(rows["미전송"], undefined);
  assert.equal(run("elements.summaryStart.value"), "2026-12-01");
  run('delete backup.materialOrders');
  assert.equal(await run("syncSharedSummarySnapshot()"), false);
  assert.equal(run("posted.length"), 1);
});

test("acknowledged record retries refresh the shared summary even without pending app state", async () => {
  const { run, plain } = app();
  run(`
    renderSyncState=renderLogs=renderMaterialTable=renderSummary=()=>{};
    projectAccessKeys.set("P","test");
    state.entries=[{project:"P",id:"pending",status:"failed"}];
    var steps=[];
    syncPayload=async type=>{steps.push(type);return true;};
    updateRecordsSyncStatus=()=>{state.entries[0].status="sent";};
    syncSharedSummarySnapshot=async()=>{steps.push("summarySnapshot");return true;};
  `);
  assert.equal(await run("retryPendingRecords()"), true);
  assert.deepEqual(plain("steps"), ["workEntries", "summarySnapshot"]);
  assert.equal(await run("retryPendingRecords()"), true);
  assert.deepEqual(plain("steps"), ["workEntries", "summarySnapshot"]);
  assert.equal(await run("syncCurrentProjectSnapshot()"), true);
  assert.deepEqual(plain("steps"), ["workEntries", "summarySnapshot", "summarySnapshot"]);
});
test("editing only a memo preserves missing legacy fields and multiline content", () => {
  const { plain } = app();
  const row = plain('patchedRecord({id:"a",date:"",mainProcess:"",subProcess:"",costType:"",cost:0,memo:"이전",detailProcess:"첫줄\\n둘째줄"}, {memo:{before:"이전",value:"수정\\n메모"}}, "work")');
  assert.equal(row.date, "");
  assert.equal(row.costType, "");
  assert.equal(row.cost, 0);
  assert.equal(row.detailProcess, "첫줄\n둘째줄");
  assert.equal(row.memo, "수정\n메모");
});
test("work table editing validates changed process pairs and preserves historical pairs on unrelated edits", () => {
  const { run, plain } = app();
  run(`state.config.processes = [{name:"토목",subs:["굴착","검수"]},{name:"전기",subs:["배선","검수"]}];
    const originalWorkProcess = {mainProcess:"토목",subProcess:"굴착",memo:"원본"};
    const changeMainProcess = {mainProcess:{before:"토목",value:"전기"}};`);
  assert.throws(() => run('patchedRecord(originalWorkProcess, changeMainProcess, "work")'), /등록된 부공정/);
  assert.throws(() => run('patchedRecord(originalWorkProcess, {...changeMainProcess, subProcess:{before:"굴착",value:""}}, "work")'), /등록된 부공정/);
  const valid = plain('patchedRecord(originalWorkProcess, {...changeMainProcess, subProcess:{before:"굴착",value:"배선"}}, "work")');
  assert.deepEqual([valid.mainProcess, valid.subProcess], ["전기", "배선"]);
  assert.equal(run('patchedRecord({...originalWorkProcess, subProcess:"검수"}, changeMainProcess, "work").subProcess'), "검수");
  const legacy = plain('patchedRecord({...originalWorkProcess,mainProcess:"예전 공정"}, {memo:{before:"원본",value:"수정"}}, "work")');
  assert.deepEqual([legacy.mainProcess, legacy.subProcess, legacy.memo], ["예전 공정", "굴착", "수정"]);
});
test("bulk process change rejects an incompatible target without altering any record", async () => {
  const { run, context, plain } = app();
  const alerts = [];
  context.window.alert = message => alerts.push(message);
  context.window.confirm = () => { throw new Error("an invalid batch must not be offered for confirmation"); };
  run(`state.config.processes = [{name:"토목",subs:["굴착","검수"]},{name:"전기",subs:["배선","검수"]}];
    state.entries = [{project:"P",id:"one",mainProcess:"토목",subProcess:"굴착"},{project:"P",id:"two",mainProcess:"토목",subProcess:"검수"}];
    currentLogRows = state.entries;
    elements.logBulkField = {value:"mainProcess",options:[{textContent:"주공정"}],selectedIndex:0};
    elements.logBulkValue = {value:"전기"};`);
  const baseline = plain("state.entries");
  await run("applyLogBulkEdit()");
  assert.deepEqual(plain("state.entries"), baseline);
  assert.match(alerts[0], /표 수정모드/);
});
test("material memo-only edit does not demand correcting unrelated legacy fields", () => {
  const { run } = app();
  assert.equal(run('patchedRecord({memo:"a",product:"",process:"",orderAmount:100,creditAmount:150},{memo:{before:"a",value:"b"}},"material").memo'), "b");
  assert.throws(() => run('patchedRecord({orderAmount:100,creditAmount:50},{creditAmount:{before:50,value:150}},"material")'), /외상/);
});
test("only touched required fields are validated; competing cell changes stop save", () => {
  const { run } = app();
  assert.throws(() => run('patchedRecord({date:"2026-09-01"},{date:{before:"2026-09-01",value:""}},"work")'), /필수/);
  assert.throws(() => run('patchedRecord({memo:"remote"},{memo:{before:"old",value:"mine"}},"work")'), /다른 곳/);
});
test("failed unsent rows survive an empty server restore with other projects intact", () => {
  const { plain } = app();
  const rows = plain('mergeProjectRecords([{id:"failed",project:"P",status:"failed",cost:30},{id:"q",project:"Q",status:"synced",cost:40}], [], "P", "work")');
  assert.deepEqual(rows.map(r=>r.id).sort(), ["failed","q"]);
});
test("acknowledged retry is deduplicated; differing remote data is retained as conflict", () => {
  const { run, plain } = app();
  assert.equal(run('mergeProjectRecords([{id:"a",project:"P",status:"failed",cost:30}], [{id:"a",cost:30}], "P","work").length'), 1);
  assert.equal(run('mergeProjectRecords([{id:"a",project:"P",status:"failed",cost:30}], [{id:"a",cost:30}], "P","work")[0].status'), "synced");
  const rows = plain('mergeProjectRecords([{id:"a",project:"P",status:"failed",cost:30}], [{id:"a",cost:40}], "P","work")');
  assert.equal(rows[0].cost, 30);
  assert.equal(rows[0].status, "conflict");
  assert.equal(rows[0]._remoteConflict.cost, 40);
});
test("unacknowledged edit retains last server version through localStorage reload", () => {
  const { run } = app();
  run('state.entries=[{id:"a",project:"P",status:"synced",cost:30}]; saveState(); state.entries[0]={...state.entries[0],cost:40,status:"failed"}; saveState(); state=loadState();');
  assert.equal(run('state.entries[0]._syncBase'), run('workSyncKey({cost:30})'));
  assert.equal(run('mergeProjectRecords(state.entries,[{id:"a",cost:30}],"P","work")[0].status'), "failed");
});
test("deleted remote records do not discard unsent local edits", () => {
  const { run } = app();
  run('state.deletedRecords.work=[{id:"a",project:"P"}]');
  assert.equal(run('mergeProjectRecords([{id:"a",project:"P",status:"failed",cost:30}], [], "P","work")[0].status'), "conflict");
});
test("sync skips a POST when a prior response was lost but server already has record", async () => {
  const { run, context } = app();
  let posts = 0;
  context.fetch = async () => { posts++; };
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,workEntries:[{id:"a",cost:30}],materialOrders:[]});');
  assert.equal(await run('syncPayload("workEntries",[{id:"a",project:"P",cost:30,status:"failed"}])'), true);
  assert.equal(posts, 0);
});
test("sync never posts a conflicting edit", async () => {
  const { run, context } = app();
  let posts = 0;
  context.fetch = async () => { posts++; };
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); state.entries=[{id:"a",project:"P",cost:30,status:"failed"}]; loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,workEntries:[{id:"a",cost:40}],materialOrders:[]});');
  assert.equal(await run('syncPayload("workEntries",state.entries)'), false);
  assert.equal(run('state.entries[0].status'), "conflict");
  assert.equal(posts, 0);
});

test("a guarded write passes the expected version and preserves both values when another client wins", async () => {
  const { run, context, plain } = app();
  const posts = [];
  context.fetch = async (_, request) => { posts.push(JSON.parse(request.body)); run("remote = newer;"); };
  run(`state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test");
    var original = {id:"a",project:"P",memo:"original",cost:100,status:"synced",_recordVersion:"a".repeat(64)};
    var newer = {...original, memo:"other editor", _recordVersion:"b".repeat(64)};
    var remote = original;
    loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,recordWriteProtection:true,workEntries:[remote]});
    wait=async()=>{};
    state.entries=[original]; saveState();
    state.entries=[{...original,cost:200,status:"sending"}]; saveState(); state=loadState();
  `);
  assert.equal(await run('syncPayload("workEntries", state.entries)'), false);
  assert.deepEqual(posts[0].expectedRecordVersions, [["a", "a".repeat(64)]]);
  assert.equal(posts[0].records[0]._recordVersion, undefined);
  const row = plain("loadState().entries[0]");
  assert.equal(row.status, "conflict");
  assert.equal(row.cost, 200);
  assert.equal(row._remoteConflict.memo, "other editor");
  assert.equal(row._remoteConflict.cost, 100);
});

test("legacy endpoints still accept and verify a new record without the new guard", async () => {
  const { run, context } = app();
  let sent;
  context.fetch = async (_, request) => { sent = JSON.parse(request.body); run("remote = state.entries;"); };
  run(`state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test");
    state.entries=[{id:"a",project:"P",memo:"new",cost:100,status:"sending"}];
    var remote = [];
    loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,workEntries:remote});
    wait=async()=>{};
  `);
  assert.equal(await run('syncPayload("workEntries", state.entries)'), true);
  assert.equal(Object.hasOwn(sent, "expectedRecordVersions"), false);
});

test("settings writes are acknowledged by readback, not opaque HTTP response", async () => {
  const { run, context } = app();
  context.fetch = async () => ({ type: "opaque" });
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); wait=async()=>{}; loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,settingsProtection:true,stateData:{config:{old:true},settingsRevision:0}});');
  assert.equal(await run('syncPayload("appState",[],{stateData:{config:{changed:true},projectSettings:{},projects:[]},settingsUpdate:true,expectedSettingsRevision:0,adminToken:"fake"})'), false);
});
test("empty persisted arrays remain empty rather than restoring seed records", () => {
  const { run } = app();
  run('saveState(); seedState.entries=[{id:"seed",cost:10}]; state=loadState()');
  assert.equal(run('state.entries.length'), 0);
});

test("restore rejects malformed payload without deleting local records", async () => {
  const { run } = app();
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); elements.restoreSyncButton={}; state.entries=[{id:"a",project:"P",cost:30,status:"failed"}]; loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION});');
  await assert.rejects(run('restoreFromGoogleSheet({silent:true})'), /목록/);
  assert.equal(run('state.entries[0].id'), "a");
  assert.equal(run('syncInFlight'), 0);
});

test("real restore preserves unsent records, cell drafts and pending project settings", async () => {
  const { run } = app();
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); elements.restoreSyncButton={}; renderAll=()=>{}; state.entries=[{id:"a",project:"P",cost:30,status:"failed"}]; sheetEdits("work").a={memo:{before:"old",value:"draft"}}; state.pendingSettings.P={stateData:{config:{labor:["my list"]}},expectedRevision:0}; state.config.labor=["my list"]; loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,workEntries:[],materialOrders:[],stateData:{config:{labor:["remote list"]}}});');
  assert.equal(await run('restoreFromGoogleSheet({silent:true})'),true);
  assert.equal(run('state.entries[0].id'),"a");
  assert.equal(run('sheetEdits("work").a.memo.value'),"draft");
  assert.equal(run('state.config.labor[0]'),"my list");
});

test("old mixed settings pending is retained for admin review but cannot replace live references",async()=>{
  const {run}=app();run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); elements.restoreSyncButton={}; renderAll=()=>{}; state.pendingShared.P={config:{labor:["old unsent"]}}; loadSheetBackupJsonp=async()=>({ok:true,scriptVersion:REQUIRED_SCRIPT_VERSION,workEntries:[],materialOrders:[],stateData:{config:{labor:["current"]},settingsRevision:5}});');
  await run('restoreFromGoogleSheet({silent:true})');assert.equal(run('state.config.labor[0]'),'current');assert.equal(run('state.pendingSettings.P.stateData.config.labor[0]'),'old unsent');assert.equal(run('state.pendingSettings.P.needsReview'),true);
});

test("administrator settings are never sent to a server without settings protection",async()=>{
  const {run,context}=app();let posted=false;context.fetch=async()=>{posted=true};
  run('state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test"); loadSheetBackupJsonp=async()=>({scriptVersion:REQUIRED_SCRIPT_VERSION,stateData:{}})');
  assert.equal(await run('syncPayload("appState",[],{settingsUpdate:true,stateData:{}})'),false);assert.equal(posted,false);
});

test("storage failure aborts save rather than reporting success", () => {
  const { run, context } = app();
  context.localStorage.setItem=()=>{throw new Error("quota");};
  assert.throws(()=>run("saveState()"),/quota/);
});

test("cancelling a contract restores blank and zero costs after redistribution and reload", async () => {
  const { run, plain } = app();
  run(`
    renderAll = () => {};
    elements.contractTotalAmount = {value: "300000"};
    state.entries = normalizeEntries([
      {id:"blank", project:"P", date:"2026-11-01", labor:"A", cost:"", costType:"인건비"},
      {id:"zero", project:"P", date:"2026-11-02", labor:"B", cost:0, costType:"인건비"}
    ]);
    selectedContractEntryIds = new Set(["blank", "zero"]);
  `);
  await run("applyContractDistribution()");
  assert.deepEqual(plain("state.entries.map(entry => entry.cost)"), [150000, 150000]);
  run('elements.contractTotalAmount.value = "400000";');
  await run("applyContractDistribution()");
  run("state = loadState();");
  assert.deepEqual(plain("state.entries.map(entry => entry.cost)"), [200000, 200000]);
  await run("cancelContractDistribution()");
  assert.deepEqual(plain("state.entries.map(entry => entry.cost)"), ["", 0]);
  assert.equal(run("calculateTotals(projectEntries(), [], []).totalCost"), 0);
});

test("cancelling a legacy contract with no preserved original keeps its recorded cost", async () => {
  const { run } = app();
  run(`
    renderAll = () => {};
    state.entries = normalizeEntries([{id:"legacy", project:"P", cost:50000, contractFlag:true}]);
    selectedContractEntryIds.add("legacy");
  `);
  await run("cancelContractDistribution()");
  assert.equal(run("state.entries[0].cost"), 50000);
  assert.equal(run("state.entries[0].contractFlag"), false);
});

test("payment chart calculates shares once across paid and credit amounts", () => {
  const { run, plain, context } = app();
  context.document.createElement = () => ({children: [], append(item) { this.children.push(item); }});
  run(`
    elements.summaryChartTitle = {};
    elements.summaryChartMode = {};
    elements.summaryChart = document.createElement("div");
    state.summaryTab = "payment";
    const paidWork = [{cost:100000, costType:"인건비", paymentStatus:"결제완료"}];
  `);
  const percentages = () => plain(`elements.summaryChart.children[0].children.map(row => row.innerHTML.match(/<span>([0-9]+%)/)[1])`);
  run("renderSummaryChart(paidWork, [], calculateTotals(paidWork, []));");
  assert.deepEqual(percentages(), ["100%", "100%"]);

  run(`
    elements.summaryChart = document.createElement("div");
    const materialCredit = [{orderAmount:50000, creditAmount:50000}];
    renderSummaryChart(paidWork, materialCredit, calculateTotals(paidWork, materialCredit));
  `);
  assert.deepEqual(percentages(), ["67%", "33%", "67%", "33%"]);
});

test("failed deletions survive reload, retry only their project, and wait for remote confirmation", async () => {
  const {run, plain, context} = app();
  const work = {id:"same", project:"P", status:"synced", detailProcess:"demo", _recordVersion:"a".repeat(64)};
  const material = {id:"m", project:"P", status:"synced", product:"steel", _recordVersion:"b".repeat(64)};
  Object.assign(context, {work, material});
  run(`
    state.projects[0].syncEndpoint="mock";
    projectAccessKeys.set("P","test");
    state.entries=[work,{...work, project:"Q"}];
    state.materialOrders=[material];
    renderAll=renderSyncState=renderLogs=renderMaterialTable=renderSummary=()=>{};
    const backup={scriptVersion:REQUIRED_SCRIPT_VERSION, recordWriteProtection:true, workEntries:[work], materialOrders:[material]};
    let network=false; const sent=[];
    loadSheetBackupJsonp=async()=>{if(!network) throw Error("offline"); return backup;};
    syncPayload=async(type, rows, extra)=>{
      sent.push([type, rows.map(row=>row.id),extra.expectedRecordVersions]);
      return false;
    };
    syncSharedBackup=async()=>{delete state.pendingShared.P; return true;};
  `);
  await run('deleteEntry("same")');
  await run('deleteMaterialOrder("m")');
  assert.equal(run('pendingRecords().length'),2);
  assert.deepEqual(plain('state.entries.map(row=>row.project)'),["Q"]);
  run('state=loadState();network=true');
  assert.equal(await run('retryPendingRecords()'),false);
  assert.deepEqual(plain('sent'),[
    ["deleteWorkEntries",["same"],[["same","a".repeat(64)]]],
    ["deleteMaterialOrders",["m"],[["m","b".repeat(64)]]]
  ]);
  run('backup.workEntries=[];backup.materialOrders=undefined');
  assert.equal(await run('retryPendingRecords()'),false);
  assert.deepEqual(plain('state.pendingDeletes.map(request=>request.id)'),["m"]);
  run('backup.materialOrders=[]');
  assert.equal(await run('retryPendingRecords()'),true);
  assert.equal(run('pendingRecords().length'),0);
});

test("changed and legacy unconfirmed deleted rows require review before another delete", async () => {
  const {run, plain} = app();
  run(`
    const old = {id:"old", project:"P", product:"steel"};
    localStorage.setItem(STORAGE_KEY, JSON.stringify({deletedRecords:{work:[],material:[{project:"P",id:"old",key:materialContentKey(old),deletedAt:new Date().toISOString()}]}}));
    state=loadState();
    const backup={scriptVersion:REQUIRED_SCRIPT_VERSION,recordWriteProtection:true,workEntries:[{id:"w",_recordVersion:"2".repeat(64)}],materialOrders:[old]};
    migrateUnconfirmedDeletes(backup,"P");
    migrateUnconfirmedDeletes(backup,"P");
    state.pendingDeletes.push({id:"w",project:"P",type:"work",version:"1".repeat(64),status:"failed"});
    loadSheetBackupJsonp=async()=>backup;
    syncPayload=async()=>{throw Error("must not send");};
  `);
  await run('retryPendingDeletes()');
  assert.deepEqual(plain('state.pendingDeletes.map(request=>[request.id,request.status])'),[["old","conflict"],["w","conflict"]]);
  assert.deepEqual(plain('state.legacyDeleteProjects'),[]);
});

test("legacy endpoints retry verified deletes and never resend a changed row", async () => {
  const {run, plain} = app();
  run(`
    const stale = {id:"m",product:"New delivery"};
    const live = {id:"w",detailProcess:"old"};
    state.pendingDeletes=[
      {id:"m",project:"P",type:"material",status:"failed",key:materialContentKey({id:"m",product:"Old delivery"})},
      {id:"w",project:"P",type:"work",status:"failed",key:workSyncKey(live)}
    ];
    loadSheetBackupJsonp=async()=>({scriptVersion:REQUIRED_SCRIPT_VERSION, materialOrders:[stale],workEntries:[live]});
    const posts=[];
    syncPayload=async(...args)=>{posts.push(args);return true;};
  `);
  await run("retryPendingDeletes()");
  assert.deepEqual(plain("posts"),[["deleteWorkEntries",[{id:"w"}],{}]]);
  assert.deepEqual(plain("state.pendingDeletes.map(item=>[item.id,item.status])"),[["m","conflict"]]);
});

test("bulk edits only change and submit rows in the active project when record ids repeat", async () => {
  const { run, plain } = app();
  run(`
    state.entries = [{project:"Q", id:"same", memo:"Q-work"}, {project:"P", id:"same", memo:"P-work"}];
    state.materialOrders = [{project:"Q", id:"same", memo:"Q-order"}, {project:"P", id:"same", memo:"P-order"}];
    currentLogRows=projectEntries(); currentMaterialRows=projectMaterialOrders();
    elements.logBulkField=elements.materialBulkField={value:"memo"};
    elements.logBulkValue={value:"work updated"}; elements.materialBulkValue={value:"order updated"};
    var submitted=[];
    renderAll=()=>{};
    syncWorkRowsWithOverlay=syncMaterialRowsWithOverlay=async rows=>submitted.push(...rows);
  `);
  await run("applyLogBulkEdit()");
  await run("applyMaterialBulkEdit()");
  assert.deepEqual(plain("submitted.map(r=>[r.project,r.memo])"), [["P","work updated"],["P","order updated"]]);
  assert.deepEqual(plain("loadState().entries.map(r=>[r.project,r.memo])"), [["Q","Q-work"],["P","work updated"]]);
  assert.deepEqual(plain("loadState().materialOrders.map(r=>[r.project,r.memo])"), [["Q","Q-order"],["P","order updated"]]);
});

test("contract distribution, cancellation and selection stay within the active project", async () => {
  const { run, plain } = app();
  run(`
    renderAll=()=>{};
    state.entries=[{project:"Q",id:"same",labor:"B",cost:90000},{project:"P",id:"same",labor:"A",cost:10000}];
    elements.contractTotalAmount={value:"30000"}; selectedContractEntryIds.add("same");
  `);
  await run("applyContractDistribution()");
  assert.deepEqual(plain("state.entries.map(r=>[r.project,r.cost])"), [["Q",90000],["P",30000]]);
  await run("cancelContractDistribution()");
  assert.deepEqual(plain("state.entries.map(r=>[r.project,r.cost])"), [["Q",90000],["P",10000]]);
  run('activateProject("Q")');
  assert.equal(run('contractSelectedEntries().length'), 0);
});

test("a new labor row split from an unsent equipment edit does not inherit the old write guard", async () => {
  const { run, plain } = app();
  run(`
    renderAll=()=>{}; window.prompt=(_,v)=>v || "30000";
    state.entries=[{project:"Q",id:"same",equipment:"Q",cost:150000},
      {project:"P",id:"same",equipment:"P",cost:100000,_recordVersion:"a".repeat(64),
       _syncBase:"base",_syncBaseVersion:"a".repeat(64),sourceRow:10,status:"failed"}];
  `);
  await run('splitEquipmentCost("same")');
  assert.deepEqual(plain("state.entries.map(r=>[r.project,r.cost])"), [["Q",150000],["P",70000],["P",30000]]);
  assert.equal(run("projectEntries()[0]._syncBase"),"base");
  assert.equal(run("matchesRecordBase(undefined,projectEntries()[1],workSyncKey)"),true);
  assert.equal(run("projectEntries()[1]._recordVersion"), undefined);
  assert.ok(!run("projectEntries()[1].sourceRow"));
});

test("metrics and CSV exclude other projects' unsent entries, drafts and orders", () => {
  const { run, plain } = app();
  run(`
    state.entries=[{project:"Q",status:"failed",memo:"other"},{project:"P",status:"failed",memo:"work"}];
    state.draft=[{project:"Q"},{project:"P"}];
    state.materialOrders=[{project:"Q",date:isoToday,memo:"other"},{project:"P",date:isoToday,memo:"material"}];
    var metrics, csv;
    setMetrics=(...args)=>metrics=args; downloadCsv=rows=>csv=rows; renderMetrics(); exportCsv();
  `);
  assert.equal(run("metrics[7]"), "2건");
  assert.deepEqual(plain("csv.slice(1).map(row=>row[10])"),["work"]);
  run('state.activeView="materials"; renderMetrics(); exportCsv()');
  assert.equal(run("metrics[1]"), "1건");
  assert.deepEqual(plain("csv.slice(1).map(row=>row[8])"),["material"]);
});

test("mixed project or duplicate-id uploads are refused before reaching the server", async () => {
  const { run } = app();
  run(`
    state.projects[0].syncEndpoint="https://example.invalid"; projectAccessKeys.set("P","test");
    var reads=0; loadSheetBackupJsonp=async()=>{reads++;throw Error("should not load")};
  `);
  for (const type of ["workEntries", "materialOrders"]) {
    assert.equal(await run('syncPayload("'+type+'", [{id:"row",project:"Q"}])'), false);
    assert.equal(await run('syncPayload("'+type+'", [{id:"row",project:"P"},{id:"row",project:"P"}])'), false);
  }
  assert.equal(run("reads"), 0);
});

test("removing a project cannot discard an unsent record or an unresolved draft", () => {
  const {run} = app();
  run(`ensureSettingsAdministrator=()=>true; renderAll=queueSettingsBackup=()=>{};
    state.entries=[{project:"Q",id:"w",status:"failed"}]; removeProject("Q");`);
  assert.equal(run("state.projects.length"), 2);
  assert.equal(run("state.entries[0].id"), "w");
  run('state.entries=[]; state.sheetEdits.Q={work:{w:{memo:{before:"",value:"pending"}}}}; removeProject("Q")');
  assert.equal(run("state.projects.length"), 2);
  run('delete state.sheetEdits.Q; removeProject("Q")');
  assert.equal(run("state.projects.length"), 1);
});

test("a temporary shared backup outage keeps the retry queue and the authorized project intact", async () => {
  const {run} = app();
  run(`
    state.projects[0].syncEndpoint="https://example.invalid";
    projectAccessKeys.set("P","test");
    state.pendingShared.P=buildSharedStatePayload(); saveState();
    renderSyncState=renderLogs=renderMaterialTable=renderSummary=()=>{};
    loadSheetBackupJsonp=async()=>{throw Error("network offline")};
  `);
  assert.equal(await run("retryPendingRecords()"), false);
  assert.equal(run("loadState().pendingShared.P.project"), "P");
  assert.equal(run("getAccessKey()"), "test");
  assert.equal(run("retryingPending"), false);
  assert.equal(run("sharedBackupTask"), null);
});
