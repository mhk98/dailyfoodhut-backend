const catchAsync   = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Service      = require("./smsMarketing.service");

const sendSmsMarketing = catchAsync(async (req, res) => {
  const result = await Service.sendSmsMarketing(req.body);
  sendResponse(res, { statusCode: 200, success: true, message: result.message, data: result });
});

const sendSingleSms = catchAsync(async (req, res) => {
  const result = await Service.sendSingleSms(req.body);
  sendResponse(res, { statusCode: 200, success: true, message: result.message, data: result });
});

const getRecipients = catchAsync(async (req, res) => {
  const phones = await Service.getFilterPhones(req.query.customers);
  sendResponse(res, { statusCode: 200, success: true, message: "Recipients fetched!", data: { phones, count: phones.length } });
});

const getGroups = catchAsync(async (req, res) => {
  const groups = await Service.getGroups();
  sendResponse(res, { statusCode: 200, success: true, message: "Groups fetched!", data: groups });
});

const saveGroups = catchAsync(async (req, res) => {
  const groups = await Service.saveGroups(req.body?.groups);
  sendResponse(res, { statusCode: 200, success: true, message: "Groups saved!", data: groups });
});

const sendGroups = catchAsync(async (req, res) => {
  const result = await Service.sendSmsToGroups(req.body?.groupIds, req.body?.smsText);
  sendResponse(res, { statusCode: 200, success: true, message: result.message, data: result });
});

module.exports = { sendSmsMarketing, sendSingleSms, getRecipients, getGroups, saveGroups, sendGroups };
