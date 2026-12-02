const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
function prepare(source, root = path.join(__dirname, "..")) {
  if (!source.includes('const SCRIPT_VERSION = "secure-sync-2026-06-12"') || source.includes("extraSummaryProtection: true,")) throw new Error("Unexpected legacy source; inspect before updating.");
  const replaceOnce = (before, after) => {
    if (source.split(before).length !== 2) throw new Error("Expected exactly one matching handler: " + before.slice(0, 60));
    source = source.replace(before, after);
  };
  const adminPrepared = source.includes("function passwordManagerPage_");
  const recordsPrepared = source.includes("function checkRecordWrite_");
  if (!adminPrepared) {
    replaceOnce("  const auth = authorize_(params);", '  if (params.action === "manage") return passwordManagerPage_(params.project);\n  const auth = authorize_(params);');
    replaceOnce("      scriptVersion: SCRIPT_VERSION,\n      project,", "      scriptVersion: SCRIPT_VERSION,\n      settingsProtection: true,\n      project,");
    replaceOnce("  lock.waitLock(15000);\n  try {\n    const ss = getSpreadsheet_();", "  lock.waitLock(15000);\n  try {\n    const currentAuth = authorize_(payload);\n    if (!currentAuth.ok) return json_(currentAuth);\n    const ss = getSpreadsheet_();");
    replaceOnce("function authorize_(payload) {", 'function authorize_(payload) {\n  if (passwordAttemptBlocked_()) return { ok: false, code: "RATE_LIMITED", message: "비밀번호 오류가 반복되었습니다. 1분 후 다시 시도해주세요." };');
    replaceOnce('  if (!secureEqual_(expected, String(payload.accessKey || ""))) {', '  if (!secureEqual_(expected, String(payload.accessKey || ""))) {\n    notePasswordFailure_();');
    replaceOnce("  return { ok: true };\n}", "  clearPasswordFailures_();\n  return { ok: true };\n}");
    for (const name of ["setupProjectPassword", "setupSheets", "inspectConnectedData"]) replaceOnce("function " + name + "() {", "function " + name + "() {\n  requireLegacyOwner_();");
    replaceOnce('      saveAppState_(ss, project, payload.stateData || {});', '      saveAppState_(ss, project, mergeProtectedSettings_(readAppState_(ss, project), payload.stateData || {}, payload, requirePasswordAdministrator_));');
    for (const file of ["legacy-password-admin.gs", "password-throttle.gs", "admin-bridge.gs", "settings-guard.gs"]) source += "\n" + fs.readFileSync(path.join(root, file), "utf8");
  }
  replaceOnce("      settingsProtection: true,\n", "      settingsProtection: true,\n      extraSummaryProtection: true,\n");
  replaceOnce('      saveAppState_(ss, project, mergeProtectedSettings_(readAppState_(ss, project), payload.stateData || {}, payload, requirePasswordAdministrator_));',
    '      saveAppState_(ss, project, mergeSharedAppState_(readAppState_(ss, project), payload.stateData || {}, payload, requirePasswordAdministrator_, project));');
  if (!source.includes("function mergeSharedAppState_")) {
    const settings = fs.readFileSync(path.join(root, "settings-guard.gs"), "utf8");
    source += "\n" + settings.slice(settings.indexOf("function extraSummaryValue_"));
  }
  if (!recordsPrepared) replaceOnce("      extraSummaryProtection: true,\n      project,", "      extraSummaryProtection: true,\n      recordWriteProtection: RECORD_WRITE_PROTECTION,\n      project,");
  const readers = ["workEntries", "materialOrders"].map(field => {
    const expression = recordsPrepared
      ? new RegExp("\\b" + field + ': versionedRecords_\\("' + field + '", ([\\w$]+)\\(ss, project\\)\\),')
      : new RegExp("\\b" + field + ": ([\\w$]+)\\(ss, project\\),");
    const reader = source.match(expression)?.[1];
    if (!reader) throw new Error("Expected one secure-sync reader for " + field);
    if (!recordsPrepared) replaceOnce(field + ": " + reader + "(ss, project),", field + ': versionedRecords_("' + field + '", ' + reader + "(ss, project)),");
    return reader;
  });
  const locked = "    const currentAuth = authorize_(payload);\n    if (!currentAuth.ok) return json_(currentAuth);\n    const ss = getSpreadsheet_();";
  if (!recordsPrepared) replaceOnce(locked, locked + `
    const workWrite = payload.type === "workEntries" || payload.type === "deleteWorkEntries";
    const materialWrite = payload.type === "materialOrders" || payload.type === "deleteMaterialOrders";
    if (workWrite || materialWrite) {
      const recordProject = String(payload.project || "");
      const current = workWrite ? ${readers[0]}(ss, recordProject) : ${readers[1]}(ss, recordProject);
      try {
        checkRecordWrite_(workWrite ? "workEntries" : "materialOrders", payload.records, payload.expectedRecordVersions, current, payload.type.startsWith("delete"));
      } catch (error) {
        return json_({ ok: false, message: error.message });
      }
    }`);
  const legacyReplace = adminPrepared
    ? '      const protectedState = mergeProtectedSettings_(readAppState_(ss, project), payload.stateData || {}, payload, requirePasswordAdministrator_);\n      replaceProjectData_(ss, project, { ...payload, stateData: protectedState });'
    : '      replaceProjectData_(ss, project, payload);';
  if (!recordsPrepared) replaceOnce(legacyReplace, '      return json_({ ok: false, message: "업무일지 화면을 새로고침한 뒤 미전송 기록을 다시 저장해주세요." });');
  const snapshotWrite = source.match(/\bsaveSummarySnapshot_\(\s*ss\s*,\s*project\s*,\s*[^;\n]+\);/)?.[0];
  if (!snapshotWrite) throw new Error("Expected one secure-sync summary writer");
  replaceOnce(snapshotWrite,
    `saveSummarySnapshot_(ss, project, buildSettlementSnapshot_(${readers[0]}(ss, project), ${readers[1]}(ss, project), readAppState_(ss, project)));`);
  if (!recordsPrepared) source += "\n" + fs.readFileSync(path.join(root, "record-write-guard.gs"), "utf8");
  source += "\n" + fs.readFileSync(path.join(root, "settlement-snapshot.gs"), "utf8");
  new vm.Script(source);
  return source;
}
module.exports = { prepare };
if (require.main === module) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output || path.resolve(input) === path.resolve(output)) throw new Error("Use separate input backup and output paths.");
  fs.writeFileSync(output, prepare(fs.readFileSync(input, "utf8").replaceAll("\r\n", "\n")));
}
