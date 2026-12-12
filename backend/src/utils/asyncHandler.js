/**
 * @desc    Wrapper for async route handlers to catch errors and pass to next()
 * @param   {Function} fn - Async function
 */
const asyncHandler = (fn) => (req, res, next) => {
  return Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = asyncHandler;
