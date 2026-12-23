// Read-only views of an order for the call screens. Order data lives in order.note (JSON);
// these helpers read it the same way the order service does, without changing it.

const STATUS_DONE = new Set(["delivered"]);
const STATUS_CANCELLED = new Set(["cancelled"]);
const STATUS_INACTIVE = new Set(["delivered", "cancelled", "incomplete"]);

const parseMeta = (note) => {
  if (!note || typeof note !== "string") return {};
  try {
    const parsed = JSON.parse(note);
    return parsed && parsed.__frontendOrder ? parsed : {};
  } catch {
    return {};
  }
};

const statusKeyOf = (row) => String(row?.status || "").trim().toLowerCase();

const adminNoteTexts = (meta) =>
  (Array.isArray(meta.adminNotes) ? meta.adminNotes : [])
    .map((item) => ({
      text: typeof item === "string" ? item : item?.text,
      createdAt: typeof item === "string" ? null : item?.createdAt || null,
    }))
    .filter((item) => item.text);

// Short view of one order, used on the call panel.
const orderSummary = (row) => {
  if (!row) return null;
  const meta = parseMeta(row.note);
  const items = Array.isArray(meta.items)
    ? meta.items.map((item) => ({ name: item.name || "", qty: Number(item.qty || 1) }))
    : [{ name: row.productName || "", qty: Number(row.quantity || 1) }];
  const courier = meta.courierIntegration && Object.keys(meta.courierIntegration)[0];
  const courierData = courier ? meta.courierIntegration[courier] || {} : null;
  return {
    id: row.Id,
    invoiceId: row.orderId || null,
    status: statusKeyOf(row),
    total: Number(row.totalBill || 0),
    items,
    address: meta.customerAddress || [row.customerArea, row.customerDistrict].filter(Boolean).join(", "),
    courier: courier ? { provider: courier, status: courierData.status || courierData.consignmentStatus || null } : null,
    paymentStatus: meta.paymentStatus || "pending",
    createdAt: row.createdAt || null,
  };
};

// Counts and the active orders of one caller, from the orders found by phone (newest first).
const callerStats = (orders) => {
  const activeOrders = orders
    .filter((row) => !STATUS_INACTIVE.has(statusKeyOf(row)))
    .map((row) => ({ id: row.Id, invoiceId: row.orderId || null, status: statusKeyOf(row), total: Number(row.totalBill || 0) }));
  return {
    totalOrders: orders.length,
    delivered: orders.filter((row) => STATUS_DONE.has(statusKeyOf(row))).length,
    cancelled: orders.filter((row) => STATUS_CANCELLED.has(statusKeyOf(row))).length,
    totalAmount: orders.reduce((sum, row) => sum + Number(row.totalBill || 0), 0),
    activeOrders,
  };
};

module.exports = { parseMeta, adminNoteTexts, orderSummary, callerStats };

// What the call screens show of one call's analysis (the manager's score wins over the AI score).
const analysisView = (row) => {
  const raw = row.raw || {};
  return {
    score: row.score === null || row.score === undefined ? null : Number(row.score),
    aiScore: raw.aiScore ?? null,
    summary: row.summary || "",
    sentiment: row.sentiment || null,
    customerIntent: raw.customer_intent || null,
    problem: raw.problem || "",
    blame: raw.blame || "none",
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions : [],
    missedOpportunity: raw.missed_opportunity || "",
    ruleScores: Array.isArray(raw.ruleScores) ? raw.ruleScores : [],
    manager: raw.manager || null,
    hasTranscript: Boolean(row.transcript),
  };
};

module.exports.analysisView = analysisView;
