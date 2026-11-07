const { MODEL, getKey } = require('./_lib/gemini');
module.exports = (req, res) => res.status(200).json({ gemini: !!getKey(), model: MODEL });
