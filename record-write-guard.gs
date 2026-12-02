const RECORD_WRITE_PROTECTION = true;
const RECORD_VERSION_FIELDS = {
  workEntries: ["date", "mainProcess", "subProcess", "detailProcess", "equipment", "labor", "workAmount", "costType", "cost", "paymentStatus", "memo", "contractFlag", "contractTotal", "contractGroupId", "contractOriginalCost", "contractOriginalCostType", "createdAt", "updatedAt"],
  materialOrders: ["date", "process", "product", "vendor", "area", "orderAmount", "lowPrice", "highPrice", "memo", "creditAmount", "createdAt", "updatedAt"]
};

function recordVersion_(type, row) {
  const values = RECORD_VERSION_FIELDS[type].map(field => row[field] ?? "");
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(values), Utilities.Charset.UTF_8);
  return Array.from(digest, byte => (byte & 255).toString(16).padStart(2, "0")).join("");
}

function versionedRecords_(type, rows) {
  return rows.map(row => ({ ...row, _recordVersion: recordVersion_(type, row) }));
}

// Call under the same write lock as the row mutation. Validate the whole batch first.
function checkRecordWrite_(type, records, versions, current, removing) {
  const validId = /^[\w-]{1,100}$/;
  const expected = new Map();
  if (!Array.isArray(records) || !Array.isArray(versions) || versions.length !== records.length) {
    throw new Error("업무일지 화면을 새로고침한 뒤 다시 저장해주세요.");
  }
  for (const entry of versions) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string"
      || !validId.test(entry[0]) || expected.has(entry[0])
      || (entry[1] !== null && (typeof entry[1] !== "string" || !/^[a-f0-9]{64}$/.test(entry[1])))) {
      throw new Error("저장할 기록의 버전을 확인하지 못했습니다.");
    }
    expected.set(entry[0], entry[1]);
  }
  const byId = new Map(current.map(row => [String(row.id), row]));
  for (const record of records) {
    const id = String(record?.id ?? "");
    if (!expected.has(id)) throw new Error("기록 ID가 없거나 중복됩니다.");
    const previous = byId.get(id);
    if (!(removing && !previous) && (previous ? recordVersion_(type, previous) : null) !== expected.get(id)) {
      throw new Error("다른 곳에서 같은 기록을 변경했습니다. 최신 값을 확인하고 다시 저장해주세요.");
    }
    expected.delete(id);
  }
}
