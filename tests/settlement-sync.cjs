const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
const settingsSource = fs.readFileSync(path.join(root, "settings-guard.gs"), "utf8");
const expense = (id, amount, date = "2026-12-01", project = "P") => ({ id, project, name: id, amount, date, type: "spent" });

function sheets({ guarded = true, settingsProtection = true } = {}) {
  const state = new Map();
  const requests = [];
  const settings = vm.createContext({});
  vm.runInContext(settingsSource, settings);
  return {
    requests,
    expenses: project => state.get(project)?.extraSummaryItems ?? [],
    load(project) {
      return { scriptVersion: "secure-sync-2026-06-12", settingsProtection, extraSummaryProtection: guarded,
        workEntries: [], materialOrders: [], stateData: structuredClone(state.get(project) ?? {}) };
    },
    post(request) {
      requests.push(request);
      if (request.type !== "appState") return;
      const current = state.get(request.project) || {};
      const incoming = request.stateData || {};
      if (!guarded) {
        state.set(request.project, settingsProtection ? {...current, ...incoming} : incoming);
        return;
      }
      Object.assign(settings, { current, incoming, request });
      try {
        const next = vm.runInContext("mergeSharedAppState_(current, incoming, request, () => {}, request.project)", settings);
        state.set(request.project, structuredClone(next));
      } catch {
        // The opaque Apps Script response is followed by a readback.
      }
    }
  };
}

function client(server) {
  const storage = new Map();
  const context = vm.createContext({
    window: { APP_CONFIG: { projects: [{name:"P",syncEndpoint:"https://example.test"}, {name:"Q",syncEndpoint:"https://example.test"}] }, alert(){} },
    document: { addEventListener(){} }, navigator: {onLine:true}, crypto: require("node:crypto").webcrypto, AbortSignal,
    localStorage: { getItem:key => storage.get(key) ?? null, setItem:(key,value) => storage.set(key,value) }
  });
  vm.runInContext(appSource, context);
  const run = code => vm.runInContext(code, context);
  context.loadBackup = project => server.load(project);
  context.fetch = async (_, request) => server.post(JSON.parse(request.body));
  run(`renderSummary=()=>{}; renderMetrics=()=>{}; renderSyncState=()=>{};
    getAccessKey=()=>""; elements.summaryStart={value:""}; elements.summaryEnd={value:""};
    loadSheetBackupJsonp=async ()=>loadBackup(getActiveProjectName()); wait=async()=>{};`);
  return {
    run,
    load() { return run("reconcileExtraSummary(getActiveProjectName(), loadBackup(getActiveProjectName()).stateData)"); },
    queue(before, value) {
      context.before = before;
      context.value = value;
      run("queueExtraChange(before, value)");
    },
    async sync() {
      run('getAccessKey=()=>"test-key"');
      try { return await run("syncSharedBackup()"); }
      finally { run('getAccessKey=()=>""'); }
    },
    read: code => JSON.parse(JSON.stringify(run(code))),
    interceptPost(handler) { context.fetch = async (_, request) => handler(JSON.parse(request.body)); }
  };
}

test("ordinary sync from a stale device preserves extra settlement entries and disjoint edits merge", async () => {
  for (const options of [{}, {guarded:false}, {guarded:false,settingsProtection:false}]) {
    const server = sheets(options);
    const a = client(server);
    const b = client(server);
    a.load();
    b.load();
    a.queue(null, expense("폐기물 처리비", 55000));
    assert.equal(await a.sync(), true);
    assert.equal(await b.sync(), true);
    assert.deepEqual(server.expenses("P").map(row => row.amount), [55000]);
    b.queue(null, expense("배송비", 7000));
    assert.equal(await b.sync(), true);
    assert.deepEqual(server.expenses("P").map(row => row.amount), [55000,7000]);
    assert.equal(b.run("pendingExtraChanges().length"), 0);
  }
});

test("reloaded stale changes keep both values and old servers do not send the conflicting local row", async () => {
  const server = sheets({guarded:false});
  const a = client(server);
  const b = client(server);
  const first = expense("운반비", 9900);
  a.queue(null, first);
  await a.sync();
  b.load();
  a.queue(first, {...first, date:"2026-12-04"});
  await a.sync();
  b.queue(first, null);
  b.queue(null, expense("포장비", 2100));
  b.run("state=loadState()");
  await b.sync();
  const pending = b.read("pendingExtraChanges()");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, "conflict");
  assert.equal(pending[0].value, null);
  assert.equal(pending[0].remote.date, "2026-12-04");
  assert.deepEqual(server.expenses("P").map(row => [row.id,row.date]), [["운반비","2026-12-04"],["포장비","2026-12-01"]]);
});

test("an older unsent snapshot becomes an explicit review and never deletes a server-only item", async () => {
  const server = sheets();
  const a = client(server);
  const b = client(server);
  a.queue(null, expense("시트 항목", 20000));
  await a.sync();
  b.run('state.pendingShared.P={extraSummaryItems:[{id:"local-only",name:"기기 항목",date:"2026-12-02",amount:5000}],deletedRecords:{work:[],material:[]}}; saveState(); state=loadState()');
  assert.equal(await b.sync(), true);
  assert.deepEqual(server.expenses("P").map(row => row.id), ["시트 항목"]);
  assert.equal(b.run("pendingExtraChanges()[0].status"), "conflict");
  assert.equal(b.run("pendingExtraChanges()[0].value.amount"), 5000);
  assert.equal(b.run("projectExtraSummaryItems().length"), 2);
});

test("an edit made during an earlier acknowledged write is rebased and saved", async () => {
  const server = sheets();
  const a = client(server);
  const original = expense("비용", 4000);
  a.queue(null, original);
  let first = true;
  a.interceptPost(request => {
    if (first && request.extraSummaryChanges) {
      first = false;
      a.queue(original, {...original,date:"2026-12-09"});
    }
    server.post(request);
  });
  await a.sync();
  assert.equal(server.expenses("P")[0].date, "2026-12-09");
  assert.equal(a.run("pendingExtraChanges().length"), 0);
  const patches = server.requests.filter(request => request.extraSummaryChanges);
  assert.equal(patches.length, 2);
  assert.equal(patches[1].extraSummaryChanges[0].before.date, "2026-12-01");
});
