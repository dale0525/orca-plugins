/**
 * The EdgeOne Makers key that reaches Tencent's Zhuque (朱雀) AIGC detector.
 *
 * The key is NOT tracked in this repository. Set `NOVEL_ZHUQUE_API_KEY` in the
 * environment of the server process to enable the detector; when it is unset the
 * route reports that the detector is not configured instead of spending anything.
 *
 * The allowance is small and cannot be topped up (500k tokens per calendar month, and
 * a Chinese character costs 5/3 of a token — measured: 1200 characters billed 2000).
 * `zhuque-quota.mjs` therefore meters every call, and nothing in this feature is
 * allowed to spend tokens without a user action.
 */
export const ZHUQUE_API_KEY = process.env.NOVEL_ZHUQUE_API_KEY || ''

/** The one endpoint the key opens. Documented path; no other model is reached. */
export const ZHUQUE_ENDPOINT = 'https://ai-gateway.edgeone.link/v1/providers/zhuque-text/classify'
