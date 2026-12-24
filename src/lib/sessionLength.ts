/**
 * How long a sign-in lasts without being used. Every use restarts the clock, so
 * someone who opens Canopy at all is never signed out.
 */
export const SESSION_DURATION_MS = 365 * 24 * 60 * 60 * 1000;

/** A time as the sessions table stores it. */
export const sessionExpiry = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ');
