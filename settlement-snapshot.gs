function buildSettlementSnapshot_(workRows, materialRows, stateData) {
  function amount(value) {
    const clean = typeof value === "number" ? value : String(value ?? "").trim().replace(/원$/, "").replace(/,/g, "").trim();
    const parsed = typeof clean === "number" || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(clean) ? Number(clean) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function isDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  }

  const extras = Array.isArray(stateData?.extraSummaryItems) ? stateData.extraSummaryItems.filter((item) => item && typeof item === "object") : [];
  const endDate = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const workDates = workRows.map((row) => row.date).filter(isDate);
  const materialDates = materialRows.map((row) => row.date).filter(isDate);
  const configuredStart = stateData?.projectSettings?.constructionStartDate;
  const startDate = isDate(configuredStart) ? configuredStart : [...workDates, ...materialDates].sort()[0] || "";
  const workDays = new Set(workDates.filter((date) => date >= startDate && date <= endDate)).size;
  const elapsedDays = startDate && startDate <= endDate ? (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1 : 0;
  const paidStatuses = new Set(["결제완료", "현장결제", "카드결제", "지급완료", "완납"]);
  let laborCost = 0, equipmentCost = 0, materialCost = 0, comparisonProfit = 0;
  let total = 0, paid = 0, credit = 0;
  for (const row of workRows) {
    const cost = amount(row.cost);
    total += cost;
    if (row.costType === "인건비") laborCost += cost;
    if (row.costType === "장비대") equipmentCost += cost;
    if (paidStatuses.has(String(row.paymentStatus || "").trim())) paid += cost;
    else credit += cost;
  }
  for (const row of materialRows) {
    const cost = amount(row.orderAmount);
    const balance = amount(row.creditAmount);
    materialCost += cost;
    total += cost;
    paid += Math.max(0, cost - balance);
    credit += balance;
    comparisonProfit += Math.max(0, amount(row.highPrice) - cost);
  }
  for (const item of extras) {
    const cost = amount(item.amount);
    total += cost;
    if (item.type === "credit") credit += cost;
    else paid += cost;
  }

  return [
    { group: "총괄", name: "총공사비", value: total, type: "금액" },
    { group: "총괄", name: "현지출액", value: paid, type: "금액" },
    { group: "총괄", name: "외상", value: credit, type: "금액" },
    ...extras.map((item) => ({ group: "추가항목", name: item.name, value: amount(item.amount), type: item.type === "credit" ? "외상" : "현지출액" })),
    { group: "일정", name: "공사 시작일", value: startDate, type: "날짜" },
    { group: "일정", name: "작업일", value: `${workDays}일`, type: "일수" },
    { group: "일정", name: "경과일", value: `${elapsedDays}일`, type: "일수" },
    { group: "비용분석", name: "인건비", value: laborCost, type: "금액" },
    { group: "비용분석", name: "자재비", value: materialCost, type: "금액" },
    { group: "비용분석", name: "장비대", value: equipmentCost, type: "금액" },
    { group: "비용분석", name: "자재비교이익", value: comparisonProfit, type: "금액" }
  ];
}
