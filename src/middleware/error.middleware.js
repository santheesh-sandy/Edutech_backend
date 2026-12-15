// Errors → { error, message, code } with the right HTTP status. Unknown errors are logged and shown as "Server error".
import { ApiError } from '../utils/api-error.js';

export const notFound = (req, res) => res.status(404).json({ error: 'Not found', message: 'Not found' });

export const errorHandler = (log) => (err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof ApiError) return res.status(err.status).json({ error: err.message, message: err.message, code: err.code || null, ...(err.details || {}) });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large', message: 'Request too large', code: 'EntityTooLarge' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON', message: 'Invalid JSON', code: 'PGRST102' });
  // Express's own request errors (bad %-encoding in the address, …) keep their 4xx status
  if (err && err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Bad request', message: 'Bad request', code: null });
  log(err);
  res.status(500).json({ error: 'Server error', message: 'Server error', code: null });
};
