/** Milliseconds in one second. */
export const SECOND_MS = 1_000;
/** Seconds in one minute. */
export const MINUTE_SECONDS = 60;
/** Seconds in one hour. */
export const HOUR_SECONDS = 60 * MINUTE_SECONDS;
/** Seconds in one 24-hour day. */
export const DAY_SECONDS = 24 * HOUR_SECONDS;
/** Seconds in one fixed 365-day year. */
export const YEAR_SECONDS = 365 * DAY_SECONDS;

/** Milliseconds in one minute. */
export const MINUTE_MS = MINUTE_SECONDS * SECOND_MS;
/** Milliseconds in one hour. */
export const HOUR_MS = HOUR_SECONDS * SECOND_MS;
/** Milliseconds in one 24-hour day. */
export const DAY_MS = DAY_SECONDS * SECOND_MS;
/** Milliseconds in one fixed 365-day year. */
export const YEAR_MS = YEAR_SECONDS * SECOND_MS;
