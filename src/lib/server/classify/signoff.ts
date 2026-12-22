/**
 * Whether their newest messages only close the conversation: "ok", "sounds good", "thanks".
 * These are what often go unanswered. Pure, and a
 * starting list: add wording here, with a made-up example in signoff.spec.ts.
 */
import type { ModelState } from './state.ts';

const PHRASE = [
	'o?k(ay)?',
	'kk',
	'(sounds|looks) (good|great|fun|nice)',
	'(that )?works( for me)?',
	'thanks?( you)?( so much| a lot| again)?',
	'thx|ty',
	'perfect|great|cool|nice|awesome|sweet|good',
	'got it|gotcha|will do|for sure|no problem|np|no worries',
	"(you're |youre )?welcome",
	'you too',
	'see (you|ya)( soon| then| there| tomorrow| later)?',
	'(good ?)?night|bye|ttyl',
	'ha(ha)+|lol'
].join('|');

const ONLY_PHRASES = new RegExp(`^((${PHRASE})( |$))+$`);

export function closes(text: string) {
	if (text.includes('?')) return false;
	// Punctuation and emoji say nothing about it either way.
	const words = text
		.toLowerCase()
		.replaceAll('’', "'")
		.replace(/[^\p{L}\p{N}' ]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return words ? ONLY_PHRASES.test(words) : !!text.trim();
}

export const signOff = ({ message }: ModelState) =>
	!message.attachments.length && message.texts.length > 0 && message.texts.every(closes);
