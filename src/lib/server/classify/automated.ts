/**
 * Whether a sender looks automated: a business or a machine that never expects a reply. By
 * rules, shared by the app and `classify:senders`, which measures them. It is better to let one
 * through than to hide a real person, so wording a person might use is left out. The caller
 * never applies this to a saved contact or a chat you have written in.
 */

export const shortCode = (sender: string) =>
	/^\+?[\d\s().-]+$/.test(sender) && /^\d{3,8}$/.test(sender.replace(/\D/g, ''));

export const OPT_OUT =
	/\b(reply|text|txt|send) ['"]?(stop|end|quit|unsubscribe)\b|\bstop ?(to|2) ?(opt.?out|unsubscribe|cancel|end|quit)\b|\btxt stop\b|\bstop=\w+|\bmsg ?(&|and) ?data rates\b/i;

export const CODE =
	/\b(verification|validation|security|one.?time|login|log.?in|sign.?in|authentication) (code|passcode|password|pin)\b|\b(do not|don't|never) share (this|your) (verification )?code\b|\bshare this verification code\b/i;

export const NO_REPLY =
	/\bdo not reply\b|\(no.?reply\)|\bunmonitored\b|\bthis (number|line) (is not|isn't) monitored\b/i;

/** Wording a business uses about something of yours, and a person writing to you would not. */
export const SERVICE =
	/\b(now boarding|(is|are) on file for your|your order will be ready|ready to serve you|we received your (payment|order)|thank(s| you) for (your )?order|thank(s| you) for (visiting us|joining us|choosing) |your \S+( \S+){0,3} reservation is|we have (cancell?ed|confirmed) your reservation|your reservation (at .{0,60} )?(is|has been)|your (appt|appointment) with .{0,60} is on|your flight .{0,80}(is delayed|has been|departs in|is now departing)|your delayed (checked )?(items|bags?|baggage)|(removed from|added to) the .{0,40}waitlist|loyalty (program|account)|you have a session with)\b/i;

/** A line an app writes by itself, not anything they said. */
export const SYSTEM = /^disappearing messages (were )?turned (on|off)\.?$/i;

/** `sender` is their handle or name; `theirs` the words of their messages. */
export function looksAutomated(sender: string, theirs: string[]) {
	if (!theirs.length) return false;
	return (
		shortCode(sender) ||
		theirs.every((text) => SYSTEM.test(text.trim())) ||
		theirs.some((text) => [OPT_OUT, CODE, NO_REPLY, SERVICE].some((p) => p.test(text)))
	);
}
