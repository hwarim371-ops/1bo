const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("retired sheet example has no deployment handlers or live spreadsheet connection", () => {
  let calls = 0;
  const example = vm.createContext({SpreadsheetApp: {
    openById() { calls++; },
    getActiveSpreadsheet() { calls++; },
  }});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../google-apps-script.gs"), "utf8"), example);
  assert.equal(example.doGet, undefined);
  assert.equal(example.doPost, undefined);
  assert.throws(() => example.setupSheets(), /AUTO_PROJECTS/);
  assert.throws(() => example.getSpreadsheet_({spreadsheetId: "sample"}), /AUTO_PROJECTS/);
  assert.equal(calls, 0);
});
