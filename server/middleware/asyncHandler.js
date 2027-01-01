/**
 * Tiny wrapper for async Express route handlers (Express 4 does not forward
 * rejected promises to the error middleware by itself).
 *
 * Usage: router.get('/', asyncHandler(async (req, res) => { ... }));
 */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

module.exports = asyncHandler;
