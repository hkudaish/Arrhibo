'use strict';
// Typed failures shared by the workflow infrastructure. `status` is the HTTP code a route should answer with.
class WorkflowError extends Error {
  constructor(code, message, status = 409, detail) { super(message); this.name = 'WorkflowError'; this.code = code; this.status = status; this.detail = detail; }
}
module.exports = { WorkflowError };
