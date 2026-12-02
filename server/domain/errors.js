'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details || null;
  }
}

const notFound = (what) => new AppError(404, 'not_found', `${what} not found`);
const badRequest = (code, message, details) => new AppError(400, code, message, details);
const conflict = (code, message, details) => new AppError(409, code, message, details);
const forbidden = (message) => new AppError(403, 'forbidden', message || 'Not allowed');

module.exports = { AppError, notFound, badRequest, conflict, forbidden };
