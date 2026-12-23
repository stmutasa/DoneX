/**
 * Shared between the Gmail scanner and the settings UI, so it lives outside the
 * server-only module. Marketing and social mail is left out here because triage
 * always dismisses it, and each email it reads is paid for. Not restricted to
 * category:primary, though — the mail worth turning into a task (appointment
 * confirmations, deliveries, bills) is usually filed under Updates, and
 * accounts with the category tabs switched off match nothing at all for that.
 */
export const DEFAULT_GMAIL_QUERY = "in:inbox is:unread newer_than:7d -category:promotions -category:social";
