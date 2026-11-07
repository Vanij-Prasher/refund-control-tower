const { MODEL } = require('./_lib/gemini');
module.exports = (req, res) => res.status(200).json({ gemini: !!process.env.GEMINI_API_KEY, model: MODEL });
