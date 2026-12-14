// An error with an HTTP status, turned into { error, message, code } by middleware/error.middleware.js
export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// wrap an async Express handler so a thrown error reaches the error handler
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
