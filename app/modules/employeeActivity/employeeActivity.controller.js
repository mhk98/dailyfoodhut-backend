const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Service = require("./employeeActivity.service");

const getEmployeeActivity = catchAsync(async (req, res) => {
  const result = await Service.getEmployeeActivity(req.query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Employee activity fetched!",
    meta: result.meta,
    data: result.data,
  });
});

module.exports = { getEmployeeActivity };
