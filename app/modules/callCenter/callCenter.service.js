// Call center core: click-to-call, inbound calls to the Stasis app "callcenter", call records,
// call outcomes mapped to order statuses, and agent setup.
//
// Dependencies are passed in (repo, ari adapter, socket emit, order status update) so the logic
// can run against fakes in tests and against the real Asterisk/DB in production.
//
// appArgs convention on the Stasis app (passed by this service when it originates a leg):
//   inbound-customer                       the caller who came in (no args needed)
//   inbound-agent,<callId>,<userId>        an agent extension rung for an incoming call
//   outbound-agent,<callId>,<userId>       the agent extension rung for a click-to-call
//   outbound-customer,<callId>             the customer leg dialled by the trunk

const ApiError = require("../../../error/ApiError");
const { normalizeBdPhone } = require("./phone");
const { RESULT_CODE_VALUES } = require("./callCenter.settings");
const { parseMeta, adminNoteTexts, orderSummary, callerStats, analysisView } = require("./summary");
const { recordingName, fileNameFor } = require("./recordings");
const { validateScoringRules } = require("./analysis/scoring");
const path = require("path");
const fs = require("fs");
const rules = require("./autoCall.rules");
const audio = require("./autoCall.audio");

const EXTENSION_PATTERN = /^\d{3,6}$/;

const createCallCenterService = ({
  repo,
  ari,
  emit, // (userId, eventName, payload) => void, backed by Socket.IO in production
  orderStatus, // { updateOrderStatusInDB(orderId, statusKey, actorUserId) }
  logger = console,
  // Agent presence (presence.js). Only agents that are online receive calls.
  presence = { isOnline: () => true },
  now = () => new Date(),
  agentTimeoutMs = Number(process.env.CALL_AGENT_TIMEOUT_MS) || 30000,
  agentDialTemplate = process.env.CALL_AGENT_DIAL_TEMPLATE || "PJSIP/{extension}",
  customerDialTemplate = process.env.CALL_CUSTOMER_DIAL_TEMPLATE || "PJSIP/trunk/{phone}",
  // Folder with autocall/<clip>.wav (see tools/generate-autocall-audio.js). Asterisk must be able to read it.
  audioDir = process.env.CALL_AUDIO_DIR || path.join(process.cwd(), "audio"),
  // How long the robot waits for a key after the prompt (ms).
  keyWaitMs = Number(process.env.CALL_AUTOCALL_KEY_WAIT_MS) || 8000,
  // Call analysis pipeline (callCenter.analysis.js). null: no analysis after calls.
  analysis = null,
} = {}) => {
  // Live state of calls in progress, keyed by call id. Lost on restart; the calls table keeps history.
  const sessions = new Map();
  // Maps an ARI channel id to the call it belongs to.
  const channelToCall = new Map();

  const safeHangup = async (channelId) => {
    if (!channelId) return;
    try {
      await ari.hangup(channelId);
    } catch (error) {
      logger.warn("[callcenter] hangup failed:", error.message);
    }
  };

  const newSession = (fields) => ({
    callId: fields.callId,
    direction: fields.direction,
    phone: fields.phone,
    businessNumber: fields.businessNumber || "",
    orderId: fields.orderId || null,
    customerName: fields.customerName || null,
    agentUserId: fields.agentUserId || null,
    bridgeId: null,
    customerChannelId: null,
    customerAnswered: false,
    agentAnswered: false,
    ringing: new Set(),
    agentChannelIds: new Set(),
    answeredAt: null,
    timer: null,
    finalized: false,
  });

  const track = (session, channelId) => {
    channelToCall.set(channelId, session.callId);
  };

  // Records the bridge once both sides are on it. A recording failure never ends the call.
  const startRecording = async (session) => {
    if (session.recordingStarted || !session.bridgeId) return;
    session.recordingStarted = true;
    try {
      await ari.recordBridge(session.bridgeId, recordingName(session.callId));
      await repo.updateCall(session.callId, { recording_url: fileNameFor(session.callId) });
    } catch (error) {
      logger.warn("[callcenter] recording not started:", error.message);
    }
  };

  // "This call may be recorded" line for the customer. Skipped when the setting is off or the clip is not made yet.
  const playNotice = async (channelId) => {
    try {
      const settings = await repo.getSettings();
      if (!settings.analysis.notice) return;
      if (!fs.existsSync(path.join(audioDir, "autocall", "notice.wav"))) return;
      await ari.play(channelId, audio.soundUri("notice", audioDir));
    } catch (error) {
      logger.warn("[callcenter] notice not played:", error.message);
    }
  };

  // ---- inbound: caller comes in on the trunk ----

  const onInboundCustomer = async (channel) => {
    const raw = String(channel.caller?.number || "");
    const phone = normalizeBdPhone(raw);
    const settings = await repo.getSettings();
    const customer = phone ? await repo.findCustomerByPhone(phone) : null;
    const order = phone ? await repo.findLatestOrderByPhone(phone) : null;

    const call = await repo.createCall({
      direction: "inbound",
      status: "ringing",
      order_id: order?.Id || null,
      customer_id: customer?.Id || null,
      customer_phone: phone || raw || "unknown",
      business_number: settings.businessNumber || null,
      provider_call_id: channel.id,
      started_at: now(),
    });
    if (order) await repo.bumpOrderCallSummary(order.Id, now());

    const session = newSession({
      callId: call.Id,
      direction: "inbound",
      phone: call.customer_phone,
      businessNumber: settings.businessNumber,
      orderId: order?.Id || null,
      customerName: customer?.name || order?.customerName || null,
    });
    sessions.set(call.Id, session);
    track(session, channel.id);

    // The caller waits in a bridge until an agent answers.
    await ari.answer(channel.id);
    session.bridgeId = await ari.createBridge();
    await ari.addToBridge(session.bridgeId, channel.id);
    session.customerChannelId = channel.id;
    await playNotice(channel.id);

    // Online agents only. The agent on the order (Assign To) rings first; the others ring after the timeout.
    const online = (await repo.findEnabledAgents()).filter((agent) => presence.isOnline(agent.user_id));
    const assignedId = order?.assignedEmployeeId ? Number(order.assignedEmployeeId) : null;
    const phases = [
      online.filter((agent) => agent.user_id === assignedId),
      online.filter((agent) => agent.user_id !== assignedId),
    ].filter((group) => group.length);

    if (!phases.length) {
      logger.warn(`[callcenter] incoming call ${call.Id}: no online agent`);
      await end(session, "missed");
      return;
    }

    const profile = await buildCallerProfile(phone, customer, order);
    session.order = orderSummary(order);
    session.phases = phases;
    session.incomingPayload = {
      callId: call.Id,
      phone: session.phone,
      customerName: profile.name || session.customerName,
      isNewCustomer: profile.isNew,
      orderId: order?.Id || null,
      invoiceId: order?.orderId || null,
      orderStatus: order?.status || null,
      startedAt: call.started_at,
      profile: profile.stats,
      notes: profile.notes,
      order: session.order,
    };
    await ringPhase(session, 0);
  };

  // Caller history for the popup: counts, active orders, and the last notes.
  const buildCallerProfile = async (phone, customer, latestOrder) => {
    const orders = phone ? await repo.findOrdersByPhone(phone) : [];
    const callNotes = await repo.recentCallNotes(orders.map((row) => row.Id), 3);
    const orderNotes = latestOrder ? adminNoteTexts(parseMeta(latestOrder.note)) : [];
    const notes = [...callNotes, ...orderNotes]
      .sort((a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0))
      .slice(0, 3)
      .map((note) => ({ text: note.text, createdAt: note.createdAt || null }));
    return {
      name: customer?.name || latestOrder?.customerName || orders[0]?.customerName || null,
      isNew: !customer && orders.length === 0,
      stats: callerStats(orders),
      notes,
    };
  };

  // Rings one group of agents. If nobody answers in time, the next group is rung; after the last, the call is missed.
  const ringPhase = async (session, index) => {
    session.phaseLegs = [];
    for (const agent of session.phases[index]) {
      emit(agent.user_id, "incoming_call", session.incomingPayload);
      const legId = await ari.originate({
        endpoint: agentDialTemplate.replace("{extension}", agent.extension),
        appArgs: ["inbound-agent", String(session.callId), String(agent.user_id)],
        callerId: session.phone,
        timeoutSec: Math.ceil(agentTimeoutMs / 1000),
      });
      session.ringing.add(legId);
      session.phaseLegs.push(legId);
      track(session, legId);
    }
    session.timer = setTimeout(() => {
      if (session.agentAnswered || session.finalized) return;
      onPhaseTimeout(session, index).catch((error) => logger.error("[callcenter] phase timeout failed:", error.message));
    }, agentTimeoutMs);
  };

  const onPhaseTimeout = async (session, index) => {
    // Stop this group's phones first; their hang-ups must not end the call.
    for (const legId of session.phaseLegs) {
      session.ringing.delete(legId);
      channelToCall.delete(legId);
      await safeHangup(legId);
    }
    if (index + 1 < session.phases.length) return ringPhase(session, index + 1);
    return end(session, "missed");
  };

  // ---- an agent leg answered (inbound: agent joins the caller; outbound: agent is connected, then we dial the customer) ----

  const onAgentAnswered = async (session, channel, userId) => {
    session.ringing.delete(channel.id);
    if (session.agentAnswered) {
      // Another agent already took this call.
      await safeHangup(channel.id);
      return;
    }
    session.agentAnswered = true;
    session.agentUserId = userId;
    session.agentChannelIds.add(channel.id);
    track(session, channel.id);
    if (session.timer) clearTimeout(session.timer);

    if (session.direction === "inbound") {
      await ari.addToBridge(session.bridgeId, channel.id);
      await startRecording(session);
      session.answeredAt = now();
      await repo.updateCall(session.callId, {
        status: "answered",
        agent_user_id: userId,
        answered_at: session.answeredAt,
      });
      // Stop the other agents' phones.
      for (const legId of [...session.ringing]) {
        session.ringing.delete(legId);
        channelToCall.delete(legId);
        await safeHangup(legId);
      }
      emit(userId, "call_answered", { callId: session.callId, phone: session.phone, direction: "inbound", order: session.order || null });
      return;
    }

    // Outbound: the agent is on the line; bridge it and dial the customer.
    session.bridgeId = await ari.createBridge();
    await ari.addToBridge(session.bridgeId, channel.id);
    const legId = await ari.originate({
      endpoint: customerDialTemplate.replace("{phone}", session.phone),
      appArgs: ["outbound-customer", String(session.callId)],
      callerId: session.businessNumber,
      timeoutSec: Math.ceil(agentTimeoutMs / 1000),
    });
    session.ringing.add(legId);
    track(session, legId);
  };

  const onCustomerAnswered = async (session, channel) => {
    session.ringing.delete(channel.id);
    session.customerAnswered = true;
    session.customerChannelId = channel.id;
    track(session, channel.id);
    await ari.addToBridge(session.bridgeId, channel.id);
    session.answeredAt = now();
    await repo.updateCall(session.callId, { status: "answered", answered_at: session.answeredAt });
    await startRecording(session);
    await playNotice(channel.id);
    emit(session.agentUserId, "call_answered", { callId: session.callId, phone: session.phone, direction: "outbound", order: session.order || null });
  };

  // ---- ending a call ----

  const end = async (session, reason) => {
    if (session.finalized) return;
    session.finalized = true;
    if (session.timer) clearTimeout(session.timer);

    // Forget the channels first, so their ChannelDestroyed events are ignored.
    const legs = [session.customerChannelId, ...session.agentChannelIds, ...session.ringing].filter(Boolean);
    legs.forEach((id) => channelToCall.delete(id));
    sessions.delete(session.callId);

    for (const id of legs) await safeHangup(id);
    if (session.bridgeId) {
      try {
        await ari.destroyBridge(session.bridgeId);
      } catch (error) {
        logger.warn("[callcenter] destroy bridge failed:", error.message);
      }
    }

    const endedAt = now();
    const answered = Boolean(session.answeredAt);
    // completed: someone talked. Otherwise why it ended: missed (inbound), no_answer (outbound), or failed.
    const status = answered
      ? "completed"
      : reason === "missed"
        ? "missed"
        : reason === "no_answer"
          ? "no_answer"
          : "failed";
    const durationSec = answered ? Math.max(0, Math.round((endedAt - session.answeredAt) / 1000)) : 0;
    await repo.updateCall(session.callId, { status, ended_at: endedAt, duration_sec: durationSec });
    if (session.direction === "auto" && !session.decided) {
      await onAttemptFailed(session.autoJobId, answered ? "no_response" : status);
    }
    if (answered && session.agentUserId && durationSec >= 10 && analysis) analysis.schedule(session.callId);

    if (!answered && session.direction === "inbound") {
      await repo.addCallback({
        call_id: session.callId,
        order_id: session.orderId,
        customer_phone: session.phone,
        reason: "missed",
        status: "open",
      });
      const enabled = await repo.findEnabledAgents();
      enabled.forEach((agent) => emit(agent.user_id, "call_ended", { callId: session.callId, status, durationSec: 0 }));
    } else if (session.agentUserId) {
      emit(session.agentUserId, "call_ended", { callId: session.callId, status, durationSec });
    }
    return status;
  };

  // ---- ARI events ----

  const handleStasisStart = async (event, channel) => {
    const [kind, rawCallId, rawUserId] = event?.args || [];
    if (kind === "inbound-customer") return onInboundCustomer(channel);

    const callId = Number(rawCallId);
    const session = sessions.get(callId);
    if (!session) {
      // A leg for a call we no longer track; do not leave it hanging.
      await safeHangup(channel.id);
      return undefined;
    }
    if (kind === "inbound-agent" || kind === "outbound-agent") {
      return onAgentAnswered(session, channel, Number(rawUserId));
    }
    if (kind === "outbound-customer") {
      return onCustomerAnswered(session, channel);
    }
    if (kind === "autocall" && session.direction === "auto") {
      return onAutoAnswered(session, channel);
    }
    return undefined;
  };

  // A channel went away (hung up, rejected, or timed out).
  const handleChannelGone = async (channel) => {
    const callId = channelToCall.get(channel?.id);
    if (callId === undefined) return;
    channelToCall.delete(channel.id);
    const session = sessions.get(callId);
    if (!session || session.finalized) return;

    if (session.direction === "auto") {
      session.ringing.delete(channel.id);
      return end(session, session.customerAnswered ? "ended" : "no_answer");
    }

    session.ringing.delete(channel.id);
    session.agentChannelIds.delete(channel.id);
    const isCustomerLeg = channel.id === session.customerChannelId;

    if (session.direction === "inbound") {
      if (isCustomerLeg) return end(session, session.agentAnswered ? "ended" : "missed");
      if (session.agentAnswered && session.agentChannelIds.size === 0) return end(session, "ended");
      if (!session.agentAnswered && session.ringing.size === 0) return end(session, "missed");
      return undefined;
    }

    // Outbound
    if (session.customerAnswered && isCustomerLeg) return end(session, "ended");
    if (session.agentAnswered && session.agentChannelIds.size === 0) return end(session, "ended");
    if (!session.agentAnswered && session.ringing.size === 0) return end(session, "no_answer");
    if (session.agentAnswered && !session.customerAnswered && session.ringing.size === 0) return end(session, "no_answer");
    return undefined;
  };

  // ---- panel actions ----

  // Shared start of a click-to-call: checks, the call row, and the agent leg (the customer is dialled after the agent answers).
  const startOutbound = async ({ phone, order, customerName, agentUserId }) => {
    const settings = await repo.getSettings();
    if (!settings.businessNumber) {
      throw new ApiError(400, "ব্যবসায়িক নম্বর এখনও সেট করা হয়নি। Settings > কল সেন্টার-এ দিন।");
    }
    const agent = await repo.getAgentByUser(agentUserId);
    if (!agent || !agent.enabled || !agent.extension) {
      throw new ApiError(403, "আপনি কল এজেন্ট হিসেবে চালু নেই। Users পাতা থেকে চালু করান।");
    }
    if (!presence.isOnline(agentUserId)) {
      throw new ApiError(403, "আপনার ফোন online নেই। Softphone চালু করে আবার চেষ্টা করুন।");
    }
    const customer = await repo.findCustomerByPhone(phone);
    const at = now();
    const call = await repo.createCall({
      direction: "outbound",
      status: "ringing",
      order_id: order?.Id || null,
      customer_id: customer?.Id || null,
      agent_user_id: agentUserId,
      customer_phone: phone,
      business_number: settings.businessNumber,
      started_at: at,
    });
    if (order) await repo.bumpOrderCallSummary(order.Id, at);

    const session = newSession({
      callId: call.Id,
      direction: "outbound",
      phone,
      businessNumber: settings.businessNumber,
      orderId: order?.Id || null,
      customerName: customerName || order?.customerName || customer?.name || null,
      agentUserId,
    });
    session.order = orderSummary(order);
    sessions.set(call.Id, session);

    // Ring the agent first; the customer is dialled once the agent answers.
    const legId = await ari.originate({
      endpoint: agentDialTemplate.replace("{extension}", agent.extension),
      appArgs: ["outbound-agent", String(call.Id), String(agentUserId)],
      callerId: settings.businessNumber,
      timeoutSec: Math.ceil(agentTimeoutMs / 1000),
    });
    session.ringing.add(legId);
    track(session, legId);
    return { callId: call.Id, status: "ringing", phone, order: session.order };
  };

  const originateForOrder = async ({ orderId, agentUserId }) => {
    const order = await repo.findOrder(orderId);
    if (!order) throw new ApiError(404, "Order not found");
    const phone = normalizeBdPhone(order.customerPhone);
    if (!phone) throw new ApiError(400, "অর্ডারের ফোন নম্বর সঠিক মোবাইল নম্বর নয়");
    return startOutbound({ phone, order, customerName: order.customerName, agentUserId });
  };

  const originateForPhone = async ({ phone, agentUserId }) => {
    const normalized = normalizeBdPhone(phone);
    if (!normalized) throw new ApiError(400, "নম্বর সঠিক মোবাইল নম্বর নয়");
    const order = await repo.findLatestOrderByPhone(normalized);
    return startOutbound({ phone: normalized, order, agentUserId });
  };

  // One click on a callback: call the customer (their order when there is one).
  const originateCallback = async ({ callbackId, agentUserId, manager = false }) => {
    const callback = await repo.findCallback(callbackId);
    if (!callback || callback.status !== "open") throw new ApiError(404, "কলব্যাক পাওয়া যায়নি");
    if (!manager && callback.assigned_agent_user_id && Number(callback.assigned_agent_user_id) !== Number(agentUserId)) {
      throw new ApiError(403, "এই কলব্যাক অন্য এজেন্টের নামে আছে");
    }
    const result = callback.order_id
      ? await originateForOrder({ orderId: callback.order_id, agentUserId })
      : await originateForPhone({ phone: callback.customer_phone, agentUserId });
    await repo.updateCallback(callbackId, { assigned_agent_user_id: agentUserId });
    return result;
  };

  // Callbacks for one tab, with the customer's name, last order, call count and the agent in charge.
  const scopedCallbackRows = (rows, agentUserId) =>
    agentUserId ? rows.filter((row) => !row.assigned_agent_user_id || Number(row.assigned_agent_user_id) === Number(agentUserId)) : rows;

  const scopedPending = async (agentUserId) =>
    scopedCallbackRows(await repo.listCallbackRows({ tab: "pending", limit: 5000 }), agentUserId).length;

  const listCallbacks = async ({ tab, from, to, agentUserId = null } = {}) => {
    const rows = scopedCallbackRows(await repo.listCallbackRows({ tab, from, to }), agentUserId);
    const out = [];
    for (const row of rows) {
      const phone = normalizeBdPhone(row.customer_phone) || row.customer_phone;
      const customer = await repo.findCustomerByPhone(phone);
      const lastOrder = await repo.findLatestOrderByPhone(phone);
      out.push({
        id: row.Id,
        customerPhone: row.customer_phone,
        reason: row.reason,
        status: row.status,
        dueAt: row.due_at,
        createdAt: row.createdAt,
        customerName: customer?.name || lastOrder?.customerName || null,
        lastOrder: lastOrder ? { id: lastOrder.Id, invoiceId: lastOrder.orderId || null } : null,
        callCount: await repo.countCallsForPhone(phone),
        agentUserId: row.assigned_agent_user_id || (lastOrder?.assignedEmployeeId ? Number(lastOrder.assignedEmployeeId) : null),
      });
    }
    const names = await repo.userNames(out.map((row) => row.agentUserId));
    return out.map((row) => ({ ...row, agentName: names.get(Number(row.agentUserId)) || null }));
  };

  // Totals for the report: counts, picked-up rate, talk time, scores, per-agent numbers, and the
  // calls to look at (score below 60) and the missed opportunities. agentUserId limits it to one agent.
  const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
  const avgOf = (values) => (values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null);

  const buildReport = async ({ from, to, agentUserId = null } = {}) => {
    const all = await repo.callsInRange({ from, to });
    const rows = agentUserId ? all.filter((row) => Number(row.agent_user_id) === Number(agentUserId)) : all;
    const analyses = await repo.analysesForCallIds(rows.map((row) => row.Id));
    const byCall = new Map(analyses.map((row) => [row.call_id, row]));
    const names = await repo.userNames([...new Set(rows.map((row) => row.agent_user_id).filter(Boolean))]);
    const nameOf = (id) => names.get(Number(id)) || (id ? `User #${id}` : null);

    const answered = rows.filter((row) => row.answered_at);
    const talkTotal = answered.reduce((sum, row) => sum + (row.duration_sec || 0), 0);
    const byResult = {};
    const byDirection = { inbound: 0, outbound: 0 };
    const perAgent = new Map();
    for (const row of rows) {
      if (row.result) byResult[row.result] = (byResult[row.result] || 0) + 1;
      byDirection[row.direction] = (byDirection[row.direction] || 0) + 1;
      if (!row.agent_user_id) continue;
      const a = perAgent.get(row.agent_user_id) || { userId: row.agent_user_id, calls: 0, answered: 0, talkSec: 0, noAnswer: 0, confirmed: 0, scores: [] };
      a.calls += 1;
      if (row.answered_at) {
        a.answered += 1;
        a.talkSec += row.duration_sec || 0;
      }
      if (row.result === "no_answer") a.noAnswer += 1;
      if (row.result === "customer_confirmed") a.confirmed += 1;
      const analysis = byCall.get(row.Id);
      if (analysis && analysis.score !== null && analysis.score !== undefined) a.scores.push(Number(analysis.score));
      perAgent.set(row.agent_user_id, a);
    }
    const agents = [...perAgent.values()].map((a) => ({
      userId: a.userId,
      name: nameOf(a.userId),
      calls: a.calls,
      answered: a.answered,
      pickedPct: pct(a.answered, a.calls),
      talkSec: a.talkSec,
      avgTalkSec: a.answered ? Math.round(a.talkSec / a.answered) : 0,
      avgScore: avgOf(a.scores),
      confirmed: a.confirmed,
      noAnswer: a.noAnswer,
    }));

    const scored = rows
      .filter((row) => byCall.has(row.Id))
      .map((row) => ({ row, analysis: byCall.get(row.Id), score: Number(byCall.get(row.Id).score) || 0 }));
    const card = (item) => ({
      callId: item.row.Id,
      startedAt: item.row.started_at,
      direction: item.row.direction,
      agentName: nameOf(item.row.agent_user_id),
      phone: item.row.customer_phone,
      score: item.score,
      summary: item.analysis.summary || "",
      problem: item.analysis.raw?.problem || "",
      blame: item.analysis.raw?.blame || "none",
    });
    const attention = scored
      .filter((item) => item.score < 60)
      .sort((a, b) => a.score - b.score)
      .slice(0, 50)
      .map(card);
    const missedOpportunities = scored
      .filter((item) => item.analysis.raw?.missed_opportunity)
      .slice(0, 50)
      .map((item) => ({ ...card(item), opportunity: item.analysis.raw.missed_opportunity }));

    const externalWaivers = scored.reduce((count, item) => count + (item.analysis.raw?.ruleScores || []).filter((rule) => rule.external).length, 0);
    return {
      externalWaivers,
      total: rows.length,
      answered: answered.length,
      pickedPct: pct(answered.length, rows.length),
      missed: rows.filter((row) => row.status === "missed").length,
      avgTalkSec: answered.length ? Math.round(talkTotal / answered.length) : 0,
      avgScore: avgOf(scored.map((item) => item.score)),
      scoredCount: scored.length,
      confirmed: byResult.customer_confirmed || 0,
      byDirection,
      byResult,
      agents,
      attention,
      missedOpportunities,
    };
  };

  const recordOutcome = async ({ callId, result, note, dueAt, actorUserId }) => {
    if (!RESULT_CODE_VALUES.includes(result)) throw new ApiError(400, "কলের ফলাফল সঠিক নয়");
    const call = await repo.getCall(callId);
    if (!call) throw new ApiError(404, "Call not found");

    await repo.updateCall(callId, { result });
    // Any older open callback for this customer is handled by this call.
    await repo.closeOpenCallbacks(call.customer_phone);
    if (note && String(note).trim()) {
      await repo.addNote({ callId, userId: actorUserId, note: String(note).trim().slice(0, 2000) });
    }

    const at = now();
    let statusChanged = false;
    let warning = null;
    if (call.order_id) {
      await repo.setOrderLastResult(call.order_id, result, at);
      // The note also goes to the order's NOTES, next to the notes written on the order page.
      if (note && String(note).trim()) {
        await repo.appendOrderAdminNote(call.order_id, `কল (${result}): ${String(note).trim()}`.slice(0, 1000), at);
      }
      const settings = await repo.getSettings();
      const statusKey = settings.resultStatusMap[result];
      if (statusKey) {
        if (await repo.orderStatusKeyExists(statusKey)) {
          await orderStatus.updateOrderStatusInDB(call.order_id, statusKey, actorUserId);
          statusChanged = true;
        } else {
          warning = `"${statusKey}" স্ট্যাটাস পাওয়া যায়নি; অর্ডারের স্ট্যাটাস বদলানো হয়নি। Settings > কল সেন্টার-এ মিল ঠিক করুন।`;
        }
      }
    }

    if (result === "callback_later") {
      await repo.addCallback({
        call_id: callId,
        order_id: call.order_id,
        customer_phone: call.customer_phone,
        reason: "later",
        status: "open",
        assigned_agent_user_id: actorUserId || null,
        due_at: dueAt ? new Date(dueAt) : null,
      });
    }

    return { callId, result, statusChanged, warning };
  };

  const saveAgent = async ({ userId, extension, enabled }) => {
    const ext = String(extension || "").trim();
    if (enabled && !EXTENSION_PATTERN.test(ext)) {
      throw new ApiError(400, "চালু করতে হলে extension (৩–৬ সংখ্যা) দিতে হবে");
    }
    if (ext && !EXTENSION_PATTERN.test(ext)) {
      throw new ApiError(400, "Extension শুধু ৩–৬ সংখ্যা হতে হবে");
    }
    try {
      return await repo.upsertAgent({ userId, extension: ext, enabled: Boolean(enabled) });
    } catch (error) {
      if (error?.name === "SequelizeUniqueConstraintError") {
        throw new ApiError(409, "এই extension অন্য একজন user-এর জন্য আগে থেকেই আছে");
      }
      throw error;
    }
  };

  // ---- Auto Call: the robot rings queued orders, reads the total in Bangla, and takes the key press ----

  const activeSessionForOrder = (orderId) =>
    [...sessions.values()].some((session) => session.orderId === orderId && !session.finalized);

  const queueAutoCall = async ({ orderIds = [] } = {}) => {
    const settings = await repo.getSettings();
    if (!settings.autoCall.enabled) {
      throw new ApiError(400, "Auto Call এখনও চালু নেই। Settings > কল সেন্টার-এ চালু করুন।");
    }
    if (!settings.businessNumber) {
      throw new ApiError(400, "ব্যবসায়িক নম্বর এখনও সেট করা হয়নি। Settings > কল সেন্টার-এ দিন।");
    }
    const at = now();
    const ids = [...new Set(orderIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    const byId = new Map((await repo.ordersByIds(ids)).map((row) => [row.Id, row]));
    const result = { queued: 0, skipped: [] };
    for (const id of ids) {
      const order = byId.get(id);
      const problem = rules.eligibilityProblem({ order, settings, activeCall: activeSessionForOrder(id) });
      if (problem) {
        result.skipped.push({ orderId: id, invoiceId: order?.orderId || null, reason: problem });
        continue;
      }
      const existing = await repo.findAutoJobByOrder(id);
      if (existing && (existing.state === "pending" || existing.state === "calling")) {
        result.skipped.push({ orderId: id, invoiceId: order.orderId || null, reason: "এই অর্ডার আগে থেকেই Auto Call সারিতে আছে" });
        continue;
      }
      const fields = {
        state: "pending",
        attempts: 0,
        next_attempt_at: rules.firstAttemptAt(at, settings.autoCall),
        queued_at: at,
        last_result: null,
        digit: null,
        last_call_id: null,
      };
      if (existing) await repo.updateAutoJob(existing.Id, fields);
      else await repo.createAutoJob({ order_id: id, ...fields });
      result.queued += 1;
    }
    return result;
  };

  // One pass of the dialer (the runtime calls it every few seconds). Returns how many calls were started.
  const autoCallTick = async () => {
    if (typeof ari.isConnected === "function" && !ari.isConnected()) return 0;
    const settings = await repo.getSettings();
    const cfg = settings.autoCall;
    if (!cfg.enabled || !settings.businessNumber) return 0;
    const at = now();
    if (!rules.inCallWindow(at, cfg)) return 0;
    const running = [...sessions.values()].filter((session) => session.direction === "auto" && !session.finalized).length;
    const free = cfg.maxConcurrent - running;
    if (free <= 0) return 0;
    let started = 0;
    for (const job of await repo.dueAutoJobs(at, free * 3)) {
      if (started >= free) break;
      if (await dialAutoJob(job, settings, at)) started += 1;
    }
    return started;
  };

  const dialAutoJob = async (job, settings, at) => {
    const order = await repo.findOrder(job.order_id);
    const agentCalled = order ? (await repo.countAgentCallsSince(order.Id, job.queued_at || at)) > 0 : false;
    const problem = rules.eligibilityProblem({
      order,
      settings,
      agentCallSince: agentCalled,
      activeCall: activeSessionForOrder(job.order_id),
    });
    if (problem) {
      await repo.updateAutoJob(job.Id, { state: "skipped", last_result: agentCalled ? "agent_called" : "not_eligible", next_attempt_at: null });
      return false;
    }

    const phone = normalizeBdPhone(order.customerPhone);
    const call = await repo.createCall({
      direction: "outbound",
      status: "ringing",
      order_id: order.Id,
      customer_phone: phone,
      business_number: settings.businessNumber,
      started_at: at,
    });
    await repo.bumpOrderCallSummary(order.Id, at);
    const session = newSession({
      callId: call.Id,
      direction: "auto",
      phone,
      businessNumber: settings.businessNumber,
      orderId: order.Id,
      customerName: order.customerName || null,
    });
    session.autoJobId = job.Id;
    session.invoiceId = order.orderId || null;
    session.total = Number(order.totalBill || 0);
    sessions.set(call.Id, session);
    await repo.updateAutoJob(job.Id, { state: "calling", attempts: (job.attempts || 0) + 1, last_call_id: call.Id, next_attempt_at: null });

    try {
      const legId = await ari.originate({
        endpoint: customerDialTemplate.replace("{phone}", phone),
        appArgs: ["autocall", String(call.Id), String(job.Id)],
        callerId: settings.businessNumber,
        timeoutSec: 30,
      });
      session.ringing.add(legId);
      track(session, legId);
    } catch (error) {
      logger.warn("[callcenter] auto call not placed:", error.message);
      session.finalized = true;
      sessions.delete(call.Id);
      await repo.updateCall(call.Id, { status: "failed", ended_at: now() });
      await onAttemptFailed(job.Id, "failed");
    }
    return true;
  };

  // The customer picked up: play the prompt, then wait for a key; two rounds at most.
  const onAutoAnswered = async (session, channel) => {
    session.ringing.delete(channel.id);
    session.customerAnswered = true;
    session.customerChannelId = channel.id;
    track(session, channel.id);
    session.answeredAt = now();
    await repo.updateCall(session.callId, { status: "answered", answered_at: session.answeredAt });

    const keys = audio.buildPromptKeys({ invoiceId: session.invoiceId, total: session.total });
    for (let round = 0; round < 2 && !session.decided && !session.finalized; round += 1) {
      for (const key of keys) {
        if (session.decided || session.finalized) break;
        await ari.play(channel.id, audio.soundUri(key, audioDir));
      }
      if (!session.decided && !session.finalized) await waitForKey(session, keyWaitMs);
    }
    if (!session.decided && !session.finalized) await end(session, "no_answer");
  };

  const waitForKey = (session, ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        session.keyWaiter = null;
        resolve();
      }, ms);
      session.keyWaiter = () => {
        clearTimeout(timer);
        session.keyWaiter = null;
        resolve();
      };
    });

  // A key press on the customer's line. Only 1, 2 and 3 mean something; other keys are ignored.
  const handleDtmf = async (event, channel) => {
    const session = sessions.get(channelToCall.get(channel?.id));
    if (!session || session.direction !== "auto" || session.decided || session.finalized) return;
    if (channel.id !== session.customerChannelId) return;
    const action = rules.digitAction(event?.digit);
    if (!action) return;
    if (session.keyWaiter) session.keyWaiter();
    await decideAuto(session, action);
  };

  const decideAuto = async (session, action) => {
    session.decided = true; // set first, so the prompt loop and the attempt end both leave it alone
    const digit = { confirm: "1", cancel: "2", agent: "3" }[action];
    await repo.updateAutoJob(session.autoJobId, { digit });
    if (action === "agent") return transferAutoToAgent(session);

    const code = action === "confirm" ? "customer_confirmed" : "customer_cancelled";
    const note = action === "confirm" ? "Auto Call-এ কনফার্ম" : "Auto Call-এ বাতিল";
    await applyAutoResult(session, code, note);
    await repo.updateAutoJob(session.autoJobId, { state: "done", last_result: code });
    await end(session, "ended");
    return undefined;
  };

  // 1 or 2: the call result, the order note and the order status through the same status code as Change Status.
  const applyAutoResult = async (session, code, note) => {
    const settings = await repo.getSettings();
    const at = now();
    await repo.updateCall(session.callId, { result: code });
    await repo.setOrderLastResult(session.orderId, code, at);
    await repo.appendOrderAdminNote(session.orderId, note, at);
    const statusKey = settings.resultStatusMap[code];
    if (statusKey && (await repo.orderStatusKeyExists(statusKey))) {
      await orderStatus.updateOrderStatusInDB(session.orderId, statusKey, null);
    } else if (statusKey) {
      logger.warn('[callcenter] auto call: status "' + statusKey + '" not found; order status not changed');
    }
  };

  // 3: the customer stays in a bridge and the free agents ring, like an incoming call with the popup.
  const transferAutoToAgent = async (session) => {
    const enabled = await repo.findEnabledAgents();
    const busy = new Set(
      [...sessions.values()].filter((other) => other !== session && other.agentUserId && !other.finalized).map((other) => Number(other.agentUserId)),
    );
    const free = enabled.filter((agent) => presence.isOnline(agent.user_id) && !busy.has(Number(agent.user_id)));
    const order = session.orderId ? await repo.findOrder(session.orderId) : null;

    if (!free.length) {
      await repo.updateAutoJob(session.autoJobId, { state: "no_agent", last_result: "no_agent" });
      await repo.addCallback({
        call_id: session.callId,
        order_id: session.orderId,
        customer_phone: session.phone,
        reason: "missed",
        status: "open",
      });
      await end(session, "no_answer");
      return undefined;
    }

    await repo.updateAutoJob(session.autoJobId, { state: "handed_to_agent", last_result: "agent" });
    session.direction = "inbound"; // from here on the call runs like an incoming call
    session.order = orderSummary(order);
    session.phases = [free];
    session.bridgeId = await ari.createBridge();
    await ari.addToBridge(session.bridgeId, session.customerChannelId);
    const customer = await repo.findCustomerByPhone(session.phone);
    const profile = await buildCallerProfile(session.phone, customer, order);
    session.incomingPayload = {
      callId: session.callId,
      phone: session.phone,
      customerName: profile.name || session.customerName,
      isNewCustomer: profile.isNew,
      orderId: order?.Id || null,
      invoiceId: order?.orderId || null,
      orderStatus: order?.status || null,
      startedAt: session.answeredAt || now(),
      profile: profile.stats,
      notes: profile.notes,
      order: session.order,
      autoCall: true,
    };
    await ringPhase(session, 0);
    return undefined;
  };

  // An attempt ended without a key press. Try again later; after the last attempt, mark the order and add a callback.
  const onAttemptFailed = async (jobId, reason) => {
    const job = await repo.getAutoJob(jobId);
    if (!job || job.state !== "calling") return;
    const settings = await repo.getSettings();
    const cfg = settings.autoCall;
    const at = now();
    if ((job.attempts || 0) < cfg.maxAttempts) {
      await repo.updateAutoJob(jobId, { state: "pending", next_attempt_at: rules.nextAttemptAt(at, cfg), last_result: reason.slice(0, 40) });
      return;
    }
    await repo.updateAutoJob(jobId, { state: "no_answer", last_result: reason.slice(0, 40), next_attempt_at: null });
    const order = await repo.findOrder(job.order_id);
    const statusKey = settings.resultStatusMap.no_answer;
    if (statusKey && (await repo.orderStatusKeyExists(statusKey))) {
      await orderStatus.updateOrderStatusInDB(job.order_id, statusKey, null);
    }
    await repo.appendOrderAdminNote(job.order_id, "Auto Call: " + cfg.maxAttempts + " বার চেষ্টা করেও ধরেননি", at);
    await repo.addCallback({
      call_id: job.last_call_id,
      order_id: job.order_id,
      customer_phone: normalizeBdPhone(order?.customerPhone) || order?.customerPhone || "unknown",
      reason: "missed",
      status: "open",
    });
  };

  const retryAutoNoAnswer = async () => ({ requeued: await repo.resetNoAnswerJobs(now()) });

  // The auto call queue with the card totals. Rows carry the order number, name, status and attempts.
  const autoCallReport = async ({ state, from, to } = {}) => {
    const jobs = await repo.listAutoJobs({ state, from, to });
    const orders = await repo.ordersByIds([...new Set(jobs.map((job) => job.order_id))]);
    const byId = new Map(orders.map((row) => [row.Id, row]));
    const rows = jobs.map((job) => {
      const order = byId.get(job.order_id);
      return {
        jobId: job.Id,
        orderId: job.order_id,
        invoiceId: order?.orderId || null,
        customerName: order?.customerName || null,
        customerPhone: order?.customerPhone || null,
        orderStatus: rules.statusKeyOf(order?.status),
        state: job.state,
        attempts: job.attempts || 0,
        lastResult: job.last_result || null,
        digit: job.digit || null,
        queuedAt: job.queued_at || null,
        nextAttemptAt: job.next_attempt_at || null,
        lastCallId: job.last_call_id || null,
        updatedAt: job.updatedAt || null,
      };
    });
    const count = (test) => rows.filter(test).length;
    return {
      summary: {
        total: rows.length,
        confirmed: count((row) => row.lastResult === "customer_confirmed"),
        cancelled: count((row) => row.lastResult === "customer_cancelled"),
        handedToAgent: count((row) => row.state === "handed_to_agent"),
        noAnswer: count((row) => row.state === "no_answer"),
        running: count((row) => row.state === "pending" || row.state === "calling"),
      },
      rows,
    };
  };

  // ---- call analysis, scoring rules, dashboard ----

  const listCalls = async (filter) => {
    const data = await repo.listCallRows(filter);
    const analyses = await repo.analysesForCallIds(data.rows.map((row) => row.Id));
    const byCall = new Map(analyses.map((row) => [row.call_id, row]));
    return {
      ...data,
      rows: data.rows.map((row) => ({ ...row, analysis: byCall.has(row.Id) ? analysisView(byCall.get(row.Id)) : null })),
    };
  };

  // A manager's score and comment. The score column shows it from now on; the AI score stays in raw.
  const setManagerAnalysis = async ({ callId, score, comment, actorUserId }) => {
    const value = Number(score);
    if (!Number.isInteger(value) || value < 0 || value > 100) throw new ApiError(400, "স্কোর ০–১০০ পূর্ণ সংখ্যা হতে হবে");
    const row = await repo.getAnalysis(callId);
    if (!row) throw new ApiError(404, "এই কলের বিশ্লেষণ পাওয়া যায়নি");
    const manager = { score: value, comment: String(comment || "").trim().slice(0, 1000), by: actorUserId || null, at: now().toISOString() };
    const raw = { ...(row.raw || {}), manager };
    await repo.saveAnalysis(callId, { score: value, raw });
    return analysisView({ ...row, score: value, raw });
  };

  const runAnalysis = async (callId) => {
    if (!analysis) throw new ApiError(503, "কল বিশ্লেষণ চালু নেই");
    return analysis.run(callId, { manual: true });
  };

  const getScoringRules = () => repo.listScoringRules();

  const saveScoringRules = async (input) => {
    const { errors, rules } = validateScoringRules(input);
    if (errors) throw new ApiError(400, errors.join("; "));
    return repo.replaceScoringRules(rules);
  };

  // Dashboard cards. agentUserId limits calls and missed calls to one agent; the Auto Call number is for managers only.
  const todaySummary = async ({ agentUserId = null, today } = {}) => {
    const calls = await repo.callsInRange({ from: today, to: today });
    const scoped = agentUserId ? calls.filter((row) => Number(row.agent_user_id) === Number(agentUserId)) : calls;
    return {
      calls: scoped.length,
      missed: scoped.filter((row) => row.status === "missed").length,
      pendingCallbacks: agentUserId ? await scopedPending(agentUserId) : await repo.countOpenMissed(),
      autoConfirmed: agentUserId ? null : await repo.countAutoConfirmedSince(new Date(`${today}T00:00:00+06:00`)),
    };
  };

  // Wires the ARI events into the handlers above.
  const attach = () => {
    ari.on("StasisStart", (event, channel) => {
      handleStasisStart(event, channel).catch((error) => logger.error("[callcenter] StasisStart failed:", error.message));
    });
    const gone = (event, channel) => {
      handleChannelGone(channel).catch((error) => logger.error("[callcenter] channel end failed:", error.message));
    };
    ari.on("StasisEnd", gone);
    ari.on("ChannelDestroyed", gone);
    ari.on("ChannelDtmfReceived", (event, channel) => {
      handleDtmf(event, channel).catch((error) => logger.error("[callcenter] key press failed:", error.message));
    });
  };

  return {
    attach,
    // exposed for tests and the local fake-event runner
    handleStasisStart,
    handleChannelGone,
    originateForOrder,
    recordOutcome,
    saveAgent,
    listAgents: () => repo.listAgents(),
    getSettings: () => repo.getSettings(),
    getAgent: (userId) => repo.getAgentByUser(userId),
    saveSettings: (settings) => repo.saveSettings(settings),
    getCall: (id) => repo.getCall(id),
    originateForPhone,
    originateCallback,
    listCallbacks,
    callbackSummary: async ({ agentUserId = null } = {}) => ({
      pending: agentUserId ? await scopedPending(agentUserId) : await repo.countOpenMissed(),
    }),
    report: buildReport,
    listCalls,
    setManagerAnalysis,
    runAnalysis,
    getScoringRules,
    saveScoringRules,
    todaySummary,
    autoCallJobs: () => repo.listAutoCallJobs(),
    autoCallReport,
    queueAutoCall,
    autoCallTick,
    retryAutoNoAnswer,
    handleDtmf,
    addNote: (fields) => repo.addNote(fields),
    status: () => ({ ...(ari.status ? ari.status() : {}), activeCalls: sessions.size }),
    _sessions: sessions,
  };
};

module.exports = { createCallCenterService, EXTENSION_PATTERN };
